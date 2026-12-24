import { Temporal } from "@js-temporal/polyfill"
import type { z } from "zod"
import type { responses } from "./protocol.js"
import type { Calendar } from "@whenkit/core"

export function text(value: string) {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, " ")
}

export function displayCalendar({ account, name }: Calendar) {
  // Apple calendars already carry their own account, such as iCloud or Google.
  const group = account?.replace(/^Apple Calendar \/ /, "")
  return text(group && group !== name ? group + " — " + name : name)
}

type Schedule = z.infer<typeof responses.events | typeof responses.busy | typeof responses.free>
type Row = { start: string; end: string } | z.infer<typeof responses.events>["events"][number]
type Details = NonNullable<Extract<Row, { calendarId: string }>["details"]>
function participant(person: NonNullable<Details["organizer"]>) {
  const identity =
    person.name && person.email && person.name !== person.email
      ? person.name + " <" + person.email + ">"
      : person.name || person.email || "Unnamed"
  return [identity, person.isCurrentUser ? "you" : "", person.role, person.status]
    .filter(Boolean)
    .join(" · ")
}
function showDetails(details: Details) {
  const line = (label: string, value: string) =>
    console.log("              " + label + "  " + text(value))
  if (details.organizer) line("Organizer", participant(details.organizer))
  for (const guest of details.attendees ?? []) line("Invitee", participant(guest))
  if (details.meetingUrl) line("Meeting", details.meetingUrl)
  if (details.eventUrl && details.eventUrl !== details.meetingUrl) line("Event", details.eventUrl)
  if (details.notes) line("Notes", details.notes)
}

function length(ms: number) {
  const minutes = Math.floor(ms / 60000)
  return (
    [minutes >= 60 ? Math.floor(minutes / 60) + "h" : "", minutes % 60 ? (minutes % 60) + "m" : ""]
      .filter(Boolean)
      .join(" ") || "<1m"
  )
}
export function render(
  command: string,
  query: URLSearchParams,
  data: Schedule,
  calendars: { id: string; alias: string }[],
  json: boolean,
  buffer = 0,
) {
  const { tz } = data
  const local = (iso: string) => Temporal.Instant.from(iso).toZonedDateTimeISO(tz)
  const from = local(query.get("from")!)
  const to = local(query.get("to")!)
  const date = (day: string) =>
    Temporal.PlainDate.from(day).toLocaleString("en-GB", { dateStyle: "full" })
  const day = (r: Row) => ("start" in r ? r.start.slice(0, 10) : r.startDate)
  const rows: Row[] =
    "free" in data ? data.free : "busy" in data ? data.busy : [...data.events, ...data.busyOnly]
  const time = (r: Row) =>
    "start" in r
      ? Date.parse(r.start)
      : Temporal.PlainDate.from(r.startDate).toZonedDateTime(tz).epochMilliseconds
  rows.sort((a, b) => time(a) - time(b))
  const next = command === "next"
  const first = next
    ? rows.find((r) => "start" in r && time(r) >= from.epochMilliseconds)
    : undefined
  if (json) {
    console.log(JSON.stringify({ next: first ?? null, readAt: data.readAt, tz }))
    return
  }
  const visible = next ? (first ? [first] : []) : rows
  const clock = (iso: string) => iso.slice(11, 16)
  const scope = calendars.map((c) => text(c.alias)).join(", ")
  console.log([scope, text(tz)].filter(Boolean).join("  ·  "))
  if (command === "free" || command === "busy") {
    const range =
      clock(from.toString()) +
      "–" +
      (to.hour === 0 && to.day !== from.day ? "24:00" : clock(to.toString()))
    console.log(
      [
        range,
        command === "free" ? "Minimum " + length(Number(query.get("durationMinutes")) * 60000) : "",
        buffer ? "Buffer " + length(buffer * 60000) : "",
      ]
        .filter(Boolean)
        .join("  ·  "),
    )
  }
  const footer = () => {
    if (command === "free" || command === "busy")
      for (const { start, end } of data.ignoredAllDay ?? []) {
        const last = local(end).subtract({ seconds: 1 }).toPlainDate().toString()
        const days = [...new Set([start.slice(0, 10), last])].map(date).join(" to ")
        console.log("\nNot counted as busy: all-day birthday or holiday on " + days)
      }
    for (const note of data.notes ?? []) console.error("\n" + note)
  }
  if (!visible.length) {
    console.log(date(from.toPlainDate().toString()))
    console.log(
      next
        ? "No upcoming timed entries in the next seven days."
        : command === "free"
          ? "No free time matches this request."
          : command === "busy"
            ? "No busy time in this range."
            : command === "week"
              ? "No events this week."
              : "No events on this day.",
    )
    footer()
    return
  }
  let previous = ""
  for (const row of visible) {
    const current = day(row)
    if (current !== previous) {
      console.log("\n" + date(current))
      previous = current
    }
    const event = "calendarId" in row
    const alias = event ? calendars.find((c) => c.id === row.calendarId)?.alias : undefined
    const label = event ? row.title || "Untitled event" : "free" in data ? "Free" : "Busy"
    let span = "All day"
    if ("start" in row) {
      const offset = row.start.slice(-6) !== row.end.slice(-6)
      const fmt = (s: string) => clock(s) + (offset ? " " + s.slice(-6) : "")
      span =
        fmt(row.start) +
        "–" +
        (current !== row.end.slice(0, 10) ? row.end.slice(0, 10) + " " : "") +
        fmt(row.end)
    } else {
      const last = Temporal.PlainDate.from(row.endDate).subtract({ days: 1 }).toString()
      if (last !== current) span += " through " + last
    }
    const duration =
      "free" in data && "start" in row ? length(Date.parse(row.end) - Date.parse(row.start)) : ""
    const availability = event && !row.blocksTime ? "Doesn’t block time" : ""
    console.log(
      text([span.padEnd(12), label, alias, availability, duration].filter(Boolean).join("  ")),
    )
    if (event && row.location && row.location !== row.details?.meetingUrl)
      console.log("              " + text(row.location))
    if (event && row.details) showDetails(row.details)
  }
  footer()
}
