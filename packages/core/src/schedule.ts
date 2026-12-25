import { projectDetails, hideMeetingLinks } from "./details.js"
import { Temporal } from "@js-temporal/polyfill"
import { weekdays, type Grant, type Query, type Occurrence } from "./read.js"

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
  const { from, to, tz, route, search } = window
  const buffer = (window.bufferMinutes ?? 0) * 60000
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
    if (start >= to + buffer || (start === end ? start < from : end <= from - buffer)) continue
    if (item.ignored && end > start && start < to && end > from) {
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
        ...(item.key ? { key: item.key } : {}),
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
      const left = Math.max(from, start - buffer)
      const right = Math.min(to, end + buffer)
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
  const some = <A>(items: A[], limit: number) => ({
    items: items.slice(0, limit),
    ...(items.length > limit ? { more: true as const } : {}),
  })
  if (search !== undefined) {
    const { items, ...rest } = some(events, 100)
    const hidden = grants.filter((g) => g.access === "busy").map((g) => g.id)
    return {
      ...base,
      events: items,
      busyOnly: [],
      ...rest,
      ...(hidden.length ? { notSearched: hidden } : {}),
    }
  }
  if (route === "events") return { ...base, events, busyOnly: merged.map(span) }
  if (route === "busy") return { ...base, busy: merged.map(span) }
  const free = []
  let next = 0
  for (const open of openHours(window)) {
    let cursor = open.start
    // Busy times and open hours are both in order, so one pass over each is enough.
    while (next < merged.length && merged[next].end <= open.start) next++
    for (let i = next; cursor < open.end; i++) {
      const block = merged[i]
      const end = Math.min(block?.start ?? to, open.end)
      if (end - cursor >= Number(window.durationMinutes) * 60000)
        free.push(span({ start: cursor, end }))
      if (!block) break
      cursor = Math.max(cursor, block.end)
    }
  }
  const { items, ...rest } = some(free, window.limit ?? Infinity)
  return { ...base, free: items, ...rest }
}

// The parts of the window in which the user wants to be planned.
function openHours({ from, to, tz, between, weekdays: days }: Query): Span[] {
  if (!between && !days) return [{ start: from, end: to }]
  const [opens, closes] = between?.split("-") ?? ["00:00", "24:00"]
  const zoned = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(tz)
  const at = (date: Temporal.PlainDate, time: string) =>
    (time === "24:00"
      ? date.add({ days: 1 }).toZonedDateTime(tz)
      : date.toZonedDateTime({ timeZone: tz, plainTime: time })
    ).epochMilliseconds
  const hours: Span[] = []
  const last = zoned(to - 1).toPlainDate()
  for (
    let date = zoned(from).toPlainDate();
    Temporal.PlainDate.compare(date, last) <= 0;
    date = date.add({ days: 1 })
  ) {
    if (days && !days.includes(weekdays[date.dayOfWeek - 1])) continue
    const start = Math.max(from, at(date, opens))
    const end = Math.min(to, at(date, closes))
    if (end <= start) continue
    const before = hours.at(-1)
    if (before?.end === start) before.end = end
    else hours.push({ start, end })
  }
  return hours
}
