import { Effect, Layer, Schema, Semaphore, Option } from "effect"
import { CalendarReader, CalendarResult, ReadError } from "@whenkit/core"
import { Bridge, Unsent } from "./reader.js"
export { launch } from "./companion.js"

const Key = Schema.Struct({ source: Schema.NonEmptyString, calendar: Schema.NonEmptyString })
const CalendarItem = Schema.Struct({
  key: Key,
  name: Schema.String,
  account: Schema.String,
  writable: Schema.optionalKey(Schema.Boolean),
  color: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^#[0-9a-f]{6}$/))),
})
const Reply = Schema.Struct({
  v: Schema.Literal(1),
  id: Schema.String,
  status: Schema.Literals(["ok", "too_large", "denied", "incomplete"]),
  calendars: Schema.optionalKey(Schema.Array(CalendarItem)),
  results: Schema.optionalKey(Schema.Array(CalendarResult)),
})
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Reply))
const decodeKey = Schema.decodeUnknownEffect(Schema.fromJsonString(Key))
const incomplete = () => new ReadError({ code: "coverage_incomplete" })

function reader(bridge: Bridge) {
  const capacity = Semaphore.makeUnsafe(32)
  const serial = Semaphore.makeUnsafe(1)
  const request = Effect.fn("EventKit.request")(function* (input: object) {
    const response = yield* Effect.tryPromise({
      try: (signal) => bridge.request(input, signal),
      catch: incomplete,
    }).pipe(serial.withPermits(1), capacity.withPermitsIfAvailable(1))
    if (Option.isNone(response)) return yield* incomplete()
    const { id, frame } = response.value
    const reply = yield* decode(frame, { onExcessProperty: "error" }).pipe(
      Effect.mapError(incomplete),
    )
    if (reply.id !== id) return yield* incomplete()
    if (reply.status === "too_large") return yield* new ReadError({ code: "too_large" })
    if (reply.status !== "ok" || (reply.calendars && reply.results)) return yield* incomplete()
    return reply
  })

  const calendars = CalendarReader.of({
    inventory: Effect.gen(function* () {
      const { calendars } = yield* request({ op: "inventory" })
      if (!calendars) return yield* incomplete()
      return calendars.map(({ key, name, account, color, writable }) => ({
        ref: JSON.stringify({ source: key.source, calendar: key.calendar }),
        name,
        account,
        ...(color ? { color } : {}),
        ...(writable ? { writable } : {}),
      }))
    }),
    query: Effect.fn("EventKit.query")(function* (window, selections) {
      const byId = new Map(selections.map((s) => [s.id, s]))
      if (byId.size !== selections.length) return yield* incomplete()
      const items = []
      for (const { id, ref, agenda, locations, details } of selections) {
        const key = yield* decodeKey(ref, { onExcessProperty: "error" }).pipe(
          Effect.mapError(incomplete),
        )
        items.push({
          id,
          key,
          agenda,
          locations,
          ...(agenda && locations && details ? { details: true } : {}),
          ...(agenda ? { keys: true } : {}),
        })
      }
      const { results } = yield* request({
        op: "query",
        from: window.from,
        to: window.to,
        ...(window.search ? { search: window.search } : {}),
        selections: items,
      })
      if (!results || results.length !== byId.size) return yield* incomplete()
      for (const { calendarId, occurrences } of results) {
        const grant = byId.get(calendarId)
        byId.delete(calendarId)
        if (
          !grant ||
          occurrences.some(
            (event) =>
              (event.details !== undefined &&
                !(grant.agenda && grant.locations && grant.details)) ||
              (!grant.agenda &&
                (event.title !== undefined ||
                  event.key !== undefined ||
                  event.startDate !== undefined ||
                  event.endDate !== undefined)) ||
              (!grant.locations && (event.location !== undefined || event.coordinates)),
          )
        ) {
          return yield* incomplete()
        }
      }
      return results
    }),
  })

  // For changes that need no window. The app answers "ask" when one does.
  const change = (op: "add" | "change", request: object, signal?: AbortSignal) =>
    Effect.runPromise(
      Effect.tryPromise({
        try: (signal) => bridge.request({ op, [op]: request }, signal, true),
        catch: (error) => error,
      }).pipe(serial.withPermits(1)),
      { signal },
    ).then(
      ({ id, frame }) => {
        const response = JSON.parse(frame)
        if (response.v !== 1 || response.id !== id || response.status !== "ok" || !response.reply)
          throw Error("Invalid companion reply")
        return JSON.stringify(response.reply)
      },
      (error) => {
        // Nothing reached the calendar, so the caller can still try with a process of its own.
        if (error instanceof Unsent) return JSON.stringify({ v: 1, status: "ask" })
        throw error
      },
    )
  return { calendars, change }
}

export const eventKit = (app: string) =>
  Layer.effect(
    CalendarReader,
    Effect.acquireRelease(
      Effect.sync(() => new Bridge(app)),
      (bridge) => Effect.sync(() => bridge.close()),
    ).pipe(Effect.map((bridge) => reader(bridge).calendars)),
  )

// For a session with several reads. Starting the app takes most of the time of a read. It still
// asks EventKit again on every request, so nothing here can be out of date.
export function keepEventKit(app: string, idle = 300_000) {
  const { calendars, change } = reader(new Bridge(app, idle))
  return { layer: Layer.succeed(CalendarReader, calendars), change }
}
