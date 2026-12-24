import { Context, Effect, Layer, Option, Schema } from "effect"
import { CalendarReader, ReadError, hasCoverage, type Selection } from "./read.js"

export const Connection = Schema.Struct({
  id: Schema.NonEmptyString,
  provider: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
})
export interface Connection extends Schema.Schema.Type<typeof Connection> {}
export interface Source extends Connection {
  readonly layer: Layer.Layer<CalendarReader>
}

// Only the composite reader interprets the envelope. Providers own their local references.
const Reference = Schema.fromJsonString(
  Schema.Tuple([Schema.NonEmptyString, Schema.NonEmptyString, Schema.NonEmptyString]),
)
const decode = Schema.decodeUnknownOption(Reference)
export const calendarRef = (connection: Connection, ref: string) =>
  JSON.stringify([connection.provider, connection.id, ref])
const incomplete = () => new ReadError({ code: "coverage_incomplete" })

interface Entry {
  source: Source
  reader: typeof CalendarReader.Service
}

export function combine(sources: readonly Source[]) {
  return Layer.effect(
    CalendarReader,
    Effect.gen(function* () {
      const readers = new Map<string, Entry>()
      for (const source of sources) {
        if (readers.has(source.id)) return yield* incomplete()
        const context = yield* Layer.build(source.layer)
        readers.set(source.id, { source, reader: Context.get(context, CalendarReader) })
      }
      return CalendarReader.of({
        inventory: Effect.gen(function* () {
          const calendars = []
          const seen = new Set<string>()
          for (const { source, reader } of readers.values()) {
            for (const calendar of yield* reader.inventory) {
              const ref = calendarRef(source, calendar.ref)
              if (!calendar.ref || seen.has(ref)) return yield* incomplete()
              seen.add(ref)
              calendars.push({
                ref,
                name: calendar.name,
                account: [source.name, calendar.account].filter(Boolean).join(" / "),
                ...(calendar.color ? { color: calendar.color } : {}),
                ...(calendar.writable ? { writable: true } : {}),
              })
            }
          }
          return calendars
        }),
        query: Effect.fn("Whenkit.querySources")(function* (window, selections) {
          const groups = new Map<Entry, Selection[]>()
          for (const selection of selections) {
            const ref = decode(selection.ref)
            if (Option.isNone(ref)) return yield* incomplete()
            const [provider, id, local] = ref.value
            const entry = readers.get(id)
            if (!entry || entry.source.provider !== provider) return yield* incomplete()
            const group = groups.get(entry) ?? []
            group.push({ ...selection, ref: local })
            groups.set(entry, group)
          }
          const batches = yield* Effect.forEach(
            groups,
            ([{ source, reader }, group]) =>
              Effect.gen(function* () {
                const results = yield* reader.query(window, group)
                if (!hasCoverage(results, group)) return yield* incomplete()
                return results
              }).pipe(
                Effect.mapError(({ code }) => new ReadError({ code, connection: source.id })),
              ),
            { concurrency: 4 },
          )
          return batches.flat()
        }),
      })
    }),
  )
}
export function belongsTo(connection: Connection, ref: string) {
  const key = decode(ref)
  return (
    Option.isSome(key) && key.value[0] === connection.provider && key.value[1] === connection.id
  )
}
