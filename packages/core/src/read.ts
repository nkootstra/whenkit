import { EventDetails } from "./details.js"
import { Clock, Context, Effect, Schema } from "effect"
import { Temporal } from "@js-temporal/polyfill"
import { project } from "./schedule.js"

export const Grant = Schema.Struct({
  id: Schema.NonEmptyString,
  ref: Schema.NonEmptyString,
  alias: Schema.NonEmptyString,
  access: Schema.Literals(["busy", "agenda"]),
  locations: Schema.Boolean,
  details: Schema.optionalKey(Schema.Boolean),
  // The agent may suggest events for this calendar. The owner approves each one.
  write: Schema.optionalKey(Schema.Boolean),
  // Without asking each time. The Mac app checks its own record of the approval as well.
  silent: Schema.optionalKey(Schema.Boolean),
  // The agent may change the owner's own events here without asking. The Mac app checks this too.
  edits: Schema.optionalKey(Schema.Boolean),
})
export interface Grant extends Schema.Schema.Type<typeof Grant> {}

export interface Calendar {
  readonly ref: string
  readonly account?: string
  readonly name: string
  // Only for showing the calendar to its owner.
  readonly color?: string
  readonly writable?: boolean
}

export interface Selection {
  readonly id: string
  readonly ref: string
  readonly agenda: boolean
  readonly locations: boolean
  readonly details?: boolean
}

export interface Window {
  readonly from: number
  readonly to: number
  readonly tz: string
  // Only events that contain every word. Selections then all allow titles.
  readonly search?: string
}

const Coordinates = Schema.Struct({
  latitude: Schema.Number.check(Schema.isBetween({ minimum: -90, maximum: 90 })),
  longitude: Schema.Number.check(Schema.isBetween({ minimum: -180, maximum: 180 })),
})
export const Occurrence = Schema.Struct({
  start: Schema.Int,
  end: Schema.Int,
  blocksTime: Schema.Boolean,
  // An all-day birthday or holiday that would otherwise block time.
  ignored: Schema.optionalKey(Schema.Boolean),
  title: Schema.optional(Schema.String),
  location: Schema.optional(Schema.String),
  coordinates: Schema.optional(Coordinates),
  details: Schema.optionalKey(EventDetails),
  startDate: Schema.optional(Schema.String),
  endDate: Schema.optional(Schema.String),
  // Points the provider to this event if an agent changes it. It never leaves this computer.
  key: Schema.optionalKey(Schema.String),
})
export interface Occurrence extends Schema.Schema.Type<typeof Occurrence> {}

export const CalendarResult = Schema.Struct({
  calendarId: Schema.NonEmptyString,
  occurrences: Schema.Array(Occurrence),
})
export interface CalendarResult extends Schema.Schema.Type<typeof CalendarResult> {}

const completeResults = Schema.is(Schema.Array(CalendarResult))
export function hasCoverage(
  results: unknown,
  selections: readonly Selection[],
): results is readonly CalendarResult[] {
  if (!completeResults(results) || results.length !== selections.length) return false
  const expected = new Set(selections.map((s) => s.id))
  return results.every((r) => expected.delete(r.calendarId))
}
const validGrants = Schema.is(Schema.Array(Grant))

export class ReadError extends Schema.TaggedError<ReadError>()("ReadError", {
  code: Schema.Literals(["invalid_request", "forbidden", "coverage_incomplete", "too_large"]),
  // The connection that could not be read, when known.
  connection: Schema.optionalKey(Schema.String),
}) {}

export class CalendarReader extends Context.Service<
  CalendarReader,
  {
    readonly inventory: Effect.Effect<readonly Calendar[], ReadError>
    readonly query: (
      window: Window,
      selections: readonly Selection[],
    ) => Effect.Effect<readonly CalendarResult[], ReadError>
  }
>()("@whenkit/core/CalendarReader") {}

const Route = Schema.Literals(["events", "busy", "free"])
export type Route = Schema.Schema.Type<typeof Route>
export const weekdays = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const
const count = Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })))
const Query = Schema.Struct({
  route: Route,
  from: Schema.Int,
  to: Schema.Int,
  tz: Schema.NonEmptyString,
  calendars: Schema.optional(Schema.Array(Schema.NonEmptyString)),
  search: Schema.optional(Schema.NonEmptyString),
  durationMinutes: Schema.optional(Schema.Int.check(Schema.isGreaterThan(0))),
  // Local hours, such as 09:00-17:00.
  between: Schema.optional(
    Schema.String.check(
      Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d-(([01]\d|2[0-3]):[0-5]\d|24:00)$/),
    ),
  ),
  weekdays: Schema.optional(Schema.Array(Schema.Literals(weekdays))),
  bufferMinutes: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1440 }))),
  limit: count,
})
export interface Query extends Schema.Schema.Type<typeof Query> {}
const validQuery = Schema.is(Query)

// A 31-day window can include an extra hour when daylight saving time ends.
const maxWindowMs = (31 * 24 + 1) * 3600000
// Searching returns only what matches, so it can cover a year and more.
export const maxSearchMs = 400 * 24 * 3600000

export function inCalendarZone(instant: Temporal.Instant, tz: string) {
  if (/^[+-]/.test(tz)) throw new RangeError("Expected a named time zone")
  return instant.toZonedDateTimeISO(tz)
}

export const read = Effect.fn("Whenkit.read")(function* (grants: readonly Grant[], query: Query) {
  const invalid = new ReadError({ code: "invalid_request" })
  if (!validQuery(query)) return yield* invalid
  const { from, to, tz, calendars, durationMinutes, route, search } = query
  const { between, weekdays, bufferMinutes } = query
  const free = route === "free"
  const requested = calendars && new Set(calendars)
  if (
    to <= from ||
    to - from > (search === undefined ? maxWindowMs : maxSearchMs) ||
    free !== (durationMinutes !== undefined) ||
    (!free && (between ?? weekdays ?? bufferMinutes ?? query.limit) !== undefined) ||
    (between !== undefined && between.slice(0, 5) >= between.slice(6)) ||
    (weekdays && !weekdays.length) ||
    (search !== undefined && (route !== "events" || !search.trim() || search.length > 100)) ||
    (calendars && (!calendars.length || requested?.size !== calendars.length))
  ) {
    return yield* invalid
  }
  yield* Effect.try({
    try: () => {
      inCalendarZone(Temporal.Instant.fromEpochMilliseconds(from), tz)
      inCalendarZone(Temporal.Instant.fromEpochMilliseconds(to), tz)
    },
    catch: () => invalid,
  })
  if (!validGrants(grants) || new Set(grants.map((g) => g.id)).size !== grants.length) {
    return yield* new ReadError({ code: "coverage_incomplete" })
  }
  const allowed = requested ? grants.filter((g) => requested.has(g.id)) : grants
  if (!allowed.length || (calendars && allowed.length !== calendars.length)) {
    return yield* new ReadError({ code: "forbidden" })
  }
  // A match in a calendar shared as Busy times would reveal its titles.
  const selected = search === undefined ? allowed : allowed.filter((g) => g.access === "agenda")
  const reader = yield* CalendarReader
  const selections = selected.map(({ id, ref, access, locations, details }) => {
    const agenda = route === "events" && access === "agenda"
    return {
      id,
      ref,
      agenda,
      locations: agenda && locations,
      ...(agenda && locations && details ? { details: true } : {}),
    }
  })
  const buffer = (bufferMinutes ?? 0) * 60000
  const window = { from: from - buffer, to: to + buffer, tz, ...(search ? { search } : {}) }
  const results = selections.length ? yield* reader.query(window, selections) : []
  if (!hasCoverage(results, selections)) {
    return yield* new ReadError({ code: "coverage_incomplete" })
  }
  if (results.reduce((total, r) => total + r.occurrences.length, 0) > 1000)
    return yield* new ReadError({ code: "too_large" })
  const records = results.flatMap((r) =>
    r.occurrences.map((event) => ({ ...event, calendarId: r.calendarId })),
  )
  const now = yield* Clock.currentTimeMillis
  return yield* Effect.try({
    try: () => project(query, allowed, records, now),
    catch: () => new ReadError({ code: "coverage_incomplete" }),
  })
})
