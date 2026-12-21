import { parentPort, workerData } from "node:worker_threads"
import ICAL from "ical.js"
import { Temporal } from "@js-temporal/polyfill"
import type { Occurrence } from "@whenkit/core"
import { maxBytes } from "./transport.js"
import type { Job } from "./index.js"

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

function expand({ text, zone, window, selection }: Job) {
  const calendar = new ICAL.Component(ICAL.parse(text))
  if (
    calendar.name !== "vcalendar" ||
    calendar.getFirstPropertyValue("version") !== "2.0" ||
    !["PUBLISH", ""].includes(
      String(calendar.getFirstPropertyValue("method") ?? "").toUpperCase(),
    ) ||
    calendar.getAllSubcomponents().some((c) => !["vevent", "vtimezone"].includes(c.name))
  )
    throw Error()
  const events = calendar.getAllSubcomponents("vevent")
  if (events.length !== (text.match(/^END:VEVENT[ \t]*\r?$/gim)?.length ?? 0)) throw Error()
  if (
    events.length !== (text.match(/^BEGIN:VEVENT\s*$/gim)?.length ?? 0) ||
    !/^END:VCALENDAR\s*$/i.test(text.trim().split(/\r?\n/).at(-1) ?? "")
  )
    throw Error()
  const output: Occurrence[] = []
  const exceptions = new Set<string>()
  const masters = new Set<string>()
  function instant(t: ICAL.Time, property: ICAL.Property) {
    if (t.zone.tzid === "UTC" || t.zone.component) return t.toUnixTime() * 1000
    const tz = String(property.getFirstParameter("tzid") || zone)
    return Temporal.PlainDateTime.from(t.toString()).toZonedDateTime(tz).epochMilliseconds
  }
  for (const c of events) {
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
    const rid = c.getFirstProperty("recurrence-id")
    if (rid) {
      if (rid.getFirstParameter("range") || c.hasProperty("rrule")) throw Error()
      const key = JSON.stringify([
        uid,
        instant(new ICAL.Event(c, { exceptions: [] }).recurrenceId, rid),
      ])
      if (exceptions.has(key)) throw Error()
      exceptions.add(key)
    } else {
      if (masters.has(String(uid))) throw Error()
      masters.add(String(uid))
    }
  }
  let steps = 0
  let bytes = 0
  for (const c of events) {
    if (String(c.getFirstPropertyValue("status")).toUpperCase() === "CANCELLED") continue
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
    const details =
      selection.agenda && selection.locations && selection.details ? detailsFor(c) : undefined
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
      const travel = selection.agenda && selection.locations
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
parentPort?.postMessage(expand(workerData))
