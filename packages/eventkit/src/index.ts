import { Effect, Layer, Schema, Semaphore, Option } from "effect"
import { CalendarReader, CalendarResult, ReadError } from "@whenkit/core"
import { Bridge } from "./reader.js"
export { launch } from "./companion.js"

const Key = Schema.Struct({ source: Schema.NonEmptyString, calendar: Schema.NonEmptyString })
const CalendarItem = Schema.Struct({ key: Key, name: Schema.String, account: Schema.String })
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

export const eventKit = (app: string) =>
  Layer.effect(
    CalendarReader,
    Effect.gen(function* () {
      const bridge = yield* Effect.acquireRelease(
        Effect.sync(() => new Bridge(app)),
        (reader) => Effect.sync(() => reader.close()),
      )

      const capacity = yield* Semaphore.make(32)
      const serial = yield* Semaphore.make(1)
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
        if (reply.status !== "ok") return yield* incomplete()
        return reply
      })

      return CalendarReader.of({
        inventory: Effect.gen(function* () {
          const { calendars } = yield* request({ op: "inventory" })
          if (!calendars) return yield* incomplete()
          return calendars.map(({ key, name, account }) => ({
            ref: JSON.stringify({ source: key.source, calendar: key.calendar }),
            name,
            account,
          }))
        }),
        query: (window, selections) =>
          Effect.gen(function* () {
            const keys = yield* Effect.forEach(selections, ({ ref }) =>
              decodeKey(ref, { onExcessProperty: "error" }).pipe(Effect.mapError(incomplete)),
            )
            const { results } = yield* request({
              op: "query",
              from: window.from,
              to: window.to,
              selections: selections.map(({ id, agenda, locations, details }, index) => ({
                id,
                agenda,
                locations,
                ...(agenda && locations && details ? { details: true } : {}),
                key: keys[index],
              })),
            })
            if (!results) return yield* incomplete()
            for (const { calendarId, occurrences } of results) {
              const grant = selections.find((s) => s.id === calendarId)
              if (
                !grant ||
                occurrences.some(
                  (event) =>
                    (event.details !== undefined &&
                      !(grant.agenda && grant.locations && grant.details)) ||
                    (!grant.agenda && event.title !== undefined) ||
                    (!grant.locations && (event.location !== undefined || event.coordinates)),
                )
              ) {
                return yield* incomplete()
              }
            }
            return results
          }),
      })
    }),
  )
