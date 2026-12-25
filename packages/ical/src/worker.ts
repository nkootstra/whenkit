import { parentPort, workerData } from "node:worker_threads"
import ICAL from "ical.js"
import { Temporal } from "@js-temporal/polyfill"
import { matcher, type Occurrence, type Window } from "@whenkit/core/search"
import { maxBytes } from "./transport.js"
import type { Job, Question } from "./index.js"
import { zoneName } from "./zones.js"

const roles = new Map([
  ["req-participant", "required"],
  ["opt-participant", "optional"],
  ["chair", "chair"],
  ["non-participant", "nonParticipant"],
])

function participant(property: ICAL.Property) {
  const name = property.getFirstParameter("cn")
  const address = String(property.getFirstValue() ?? "")
  const email = /^mailto:([^?#\s]+@[^?#\s]+)/i.exec(address)?.[1]
  const role = roles.get(property.getFirstParameter("role")?.toLowerCase())
  const response = property.getFirstParameter("partstat")?.toLowerCase()
  const status = response === "needs-action" ? "pending" : response
  return {
    ...(name ? { name } : {}),
    ...(email ? { email } : {}),
    ...(status ? { status } : {}),
    ...(role ? { role } : {}),
  }
}

function detailsFor(c: ICAL.Component) {
  const organizer = c.getFirstProperty("organizer")
  const attendees = c.getAllProperties("attendee").map(participant)
  const notes = c.getFirstPropertyValue("description")
  const eventUrl = c.getFirstPropertyValue("url")
  const meetingUrl = [
    ...c.getAllProperties("conference"),
    ...c.getAllProperties("x-google-conference"),
  ]
    .map((p) => p.getFirstValue())
    .find((x) => typeof x === "string" && /^https:\/\//i.test(x))
  return {
    ...(organizer ? { organizer: participant(organizer) } : {}),
    ...(attendees.length ? { attendees } : {}),
    ...(typeof notes === "string" ? { notes } : {}),
    ...(typeof eventUrl === "string" ? { eventUrl } : {}),
    ...(typeof meetingUrl === "string" ? { meetingUrl } : {}),
  }
}

const day = 86400000
// Everything about a feed that does not depend on the question, so a session parses it once.
function open(text: string, zone: string) {
  const calendar = new ICAL.Component(ICAL.parse(text))
  if (
    calendar.name !== "vcalendar" ||
    calendar.getFirstPropertyValue("version") !== "2.0" ||
    !["PUBLISH", ""].includes(String(calendar.getFirstPropertyValue("method") ?? "").toUpperCase())
  )
    throw Error()
  // Tasks, journals and free/busy blocks are not events, so they are left out.
  const found = calendar.getAllSubcomponents("vevent")
  if (found.length !== (text.match(/^END:VEVENT[ \t]*\r?$/gim)?.length ?? 0)) throw Error()
  if (
    found.length !== (text.match(/^BEGIN:VEVENT\s*$/gim)?.length ?? 0) ||
    !/^END:VCALENDAR\s*$/i.test(text.trim().split(/\r?\n/).at(-1) ?? "")
  )
    throw Error()
  const exceptions = new Set<string>()
  // Some publishers repeat an event word for word. Copies that differ all stay, so none is lost.
  const copies = new Set<string>()
  const events: ICAL.Component[] = []
  const unreadable: ICAL.Component[] = []
  function instant(t: ICAL.Time, property: ICAL.Property) {
    if (t.zone.tzid === "UTC" || t.zone.component) return t.toUnixTime() * 1000
    const tz = zoneName(String(property.getFirstParameter("tzid") || zone))
    return Temporal.PlainDateTime.from(t.toString()).toZonedDateTime(tz).epochMilliseconds
  }
  // An unreadable event only matters if it could fall in the window. Two days cover any time zone.
  function outside(c: ICAL.Component, window: Window) {
    const margin = 2 * day
    const dates = (name: string) =>
      c.getAllProperties(name).flatMap((p) =>
        p
          .toJSON()
          .slice(3)
          .map((raw: unknown) => {
            const value = String(raw).replace(/Z$/, "")
            return Temporal.PlainDateTime.from(value).toZonedDateTime("UTC").epochMilliseconds
          }),
      )
    try {
      const starts = dates("dtstart")
      if (!starts.length) return false
      const repeats = ["rrule", "rdate", "recurrence-id"].some((name) => c.hasProperty(name))
      const ends = dates("dtend")
      if (repeats) return false
      if (Math.min(...starts, ...ends) > window.to + margin) return true
      return (
        ends.length > 0 &&
        !c.hasProperty("duration") &&
        Math.max(...starts, ...ends) < window.from - margin
      )
    } catch {
      return false
    }
  }
  function check(c: ICAL.Component) {
    if (
      ["uid", "dtstart", "dtend", "duration", "rrule", "recurrence-id", "status", "transp"].some(
        (key) => c.getAllProperties(key).length > 1,
      ) ||
      (c.hasProperty("dtend") && c.hasProperty("duration"))
    )
      throw Error()
    for (const prop of c.getAllProperties()) {
      if (prop.type === "date" || prop.type === "date-time")
        for (const raw of prop.toJSON().slice(3))
          Temporal.PlainDateTime.from(String(raw).replace(/Z$/, ""))
    }
    const uid = c.getFirstPropertyValue("uid")
    if (!uid) throw Error()
    const cancelled = String(c.getFirstPropertyValue("status")).toUpperCase() === "CANCELLED"
    const rid = c.getFirstProperty("recurrence-id")
    const moved = rid ? instant(new ICAL.Event(c, { exceptions: [] }).recurrenceId, rid) : undefined
    if (rid && (rid.getFirstParameter("range") || c.hasProperty("rrule"))) throw Error()
    if (!cancelled) {
      const prop = c.getFirstProperty("dtstart")
      if (
        !prop ||
        !["date", "date-time"].includes(prop.type) ||
        c.getAllProperties("rdate").some((p) => p.type === "period")
      )
        throw Error()
      const event = new ICAL.Event(c, { exceptions: [] })
      if (
        instant(event.endDate, c.getFirstProperty("dtend") ?? prop) < instant(event.startDate, prop)
      )
        throw Error()
    }
    if (moved !== undefined) exceptions.add(JSON.stringify([uid, moved]))
  }
  for (const c of found) {
    const copy = c.toString()
    if (copies.has(copy)) continue
    copies.add(copy)
    try {
      check(c)
      events.push(c)
    } catch {
      unreadable.push(c)
    }
  }
  const owner = String(calendar.getFirstPropertyValue("x-wr-calname") ?? "").toLowerCase()
  // Google names a personal calendar after its owner's address. Otherwise nobody is known.
  const declined = (c: ICAL.Component) =>
    /^\S+@\S+$/.test(owner) &&
    c.getAllProperties("attendee").some((p) => {
      const { email, status } = participant(p)
      return email?.toLowerCase() === owner && status === "declined"
    })
  return {
    exceptions,
    instant,
    events: events.filter((c) => !declined(c)),
    readable: (window: Window) => unreadable.every((c) => outside(c, window)),
  }
}

function expand(
  { exceptions, instant, events, readable }: ReturnType<typeof open>,
  { window, selection }: Pick<Job, "window" | "selection">,
) {
  if (!readable(window)) throw Error()
  const output: Occurrence[] = []
  const wanted = window.search === undefined ? undefined : matcher(window.search)
  let steps = 0
  let bytes = 0
  for (const c of events) {
    if (String(c.getFirstPropertyValue("status")).toUpperCase() === "CANCELLED") continue
    const prop = c.getFirstProperty("dtstart")!
    const event = new ICAL.Event(c, { exceptions: [] })
    const details =
      selection.agenda && selection.locations && selection.details ? detailsFor(c) : undefined
    const travel = selection.agenda && selection.locations
    if (wanted && !wanted([event.summary, travel ? event.location : undefined])) continue
    const iterator = event.isRecurring() ? event.iterator() : undefined
    for (
      let next: ICAL.Time | undefined = iterator ? iterator.next() : event.startDate;
      next;
      next = iterator?.next()
    ) {
      if (++steps > 50000) throw Error()
      const start = instant(next, prop)
      if (start >= window.to) break
      if (!event.isRecurrenceException() && exceptions.has(JSON.stringify([event.uid, start])))
        continue
      const endTime = event.isRecurring() ? event.getOccurrenceDetails(next).endDate : event.endDate
      const end = instant(endTime, c.getFirstProperty("dtend") ?? prop)
      if (end < start || next.isDate !== endTime.isDate) throw Error()
      if (end <= window.from && start < window.from) continue
      const geo = travel && c.getFirstPropertyValue("geo")
      output.push({
        start,
        end,
        blocksTime:
          end > start && String(c.getFirstPropertyValue("transp")).toUpperCase() !== "TRANSPARENT",
        ...(selection.agenda ? { title: event.summary ?? "" } : {}),
        ...(details ? { details } : {}),
        ...(travel && event.location ? { location: event.location } : {}),
        ...(Array.isArray(geo)
          ? { coordinates: { latitude: Number(geo[0]), longitude: Number(geo[1]) } }
          : {}),
        ...(next.isDate && selection.agenda
          ? { startDate: next.toString(), endDate: endTime.toString() }
          : {}),
      })
      bytes += Buffer.byteLength(JSON.stringify(output.at(-1)))
      if (output.length > 1000 || bytes > maxBytes) return "too_large"
    }
  }
  return output
}
if (workerData) parentPort?.postMessage(expand(open(workerData.text, workerData.zone), workerData))
else {
  let feed: ReturnType<typeof open>
  parentPort?.on("message", ({ text, zone, window, selection }: Question) => {
    if (text !== undefined) feed = open(text, zone)
    parentPort?.postMessage(expand(feed, { window, selection }))
  })
}
