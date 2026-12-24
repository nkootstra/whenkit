import { projectDetails, hideMeetingLinks } from "./details.js"
import { Temporal } from "@js-temporal/polyfill"
import type { Grant, Query, Occurrence } from "./read.js"

interface Span {
  start: number
  end: number
}

export function project(
  window: Query,
  grants: readonly Grant[],
  records: readonly (Occurrence & { calendarId: string })[],
  now: number,
) {
  const { from, to, tz, route } = window
  const format = (ms: number) =>
    Temporal.Instant.fromEpochMilliseconds(ms)
      .toZonedDateTimeISO(tz)
      .toString({ timeZoneName: "never" })
  const span = ({ start, end }: Span) => ({ start: format(start), end: format(end) })
  const byId = new Map(grants.map((g) => [g.id, g]))
  const merged: Span[] = []
  const ignored: Span[] = []
  const events = []
  for (const item of records.toSorted(
    (a, b) => a.start - b.start || a.end - b.end || a.calendarId.localeCompare(b.calendarId),
  )) {
    const grant = byId.get(item.calendarId)
    if (!grant || item.end < item.start) throw Error("Invalid occurrence")
    if (item.startDate !== undefined || item.endDate !== undefined) {
      if (
        !item.startDate ||
        !item.endDate ||
        Temporal.PlainDate.compare(item.startDate, item.endDate) >= 0
      ) {
        throw Error("Invalid all-day dates")
      }
    }
    const { start, end } = item
    if (start >= to || (start === end ? start < from : end <= from)) continue
    if (item.ignored && end > start) {
      const last = ignored.at(-1)
      if (last && last.end >= start) last.end = Math.max(last.end, end)
      else ignored.push({ start, end })
    }
    const agenda = route === "events" && grant.access === "agenda"
    if (agenda) {
      if (item.title === undefined) throw Error("Incomplete agenda")
      const dates = item.startDate
        ? { allDay: true, startDate: item.startDate, endDate: item.endDate }
        : { allDay: false, ...span(item) }
      const details = grant.details && grant.locations
      events.push({
        calendarId: grant.id,
        title: details ? item.title : hideMeetingLinks(item.title),
        ...dates,
        blocksTime: item.blocksTime && end > start,
        ...(details && item.details
          ? { details: projectDetails(item.details, item.title, item.location) }
          : {}),
        ...(grant.locations
          ? {
              location: details || !item.location ? item.location : hideMeetingLinks(item.location),
              coordinates: item.coordinates && {
                latitude: item.coordinates.latitude,
                longitude: item.coordinates.longitude,
              },
            }
          : {}),
      })
    } else if (item.blocksTime && end > start) {
      // Clipping preserves the start order of the sorted records.
      const left = Math.max(from, start)
      const right = Math.min(to, end)
      const last = merged.at(-1)
      if (last && last.end >= left) last.end = Math.max(last.end, right)
      else merged.push({ start: left, end: right })
    }
  }
  const base = {
    tz,
    readAt: new Date(now).toISOString(),
    ...(ignored.length ? { ignoredAllDay: ignored.map(span) } : {}),
  }
  if (route === "events") return { ...base, events, busyOnly: merged.map(span) }
  if (route === "busy") return { ...base, busy: merged.map(span) }
  const free = []
  let cursor = from
  for (const block of [...merged, { start: to, end: to }]) {
    if (block.start - cursor >= Number(window.durationMinutes) * 60000)
      free.push(span({ start: cursor, end: block.start }))
    cursor = block.end
  }
  return { ...base, free }
}
