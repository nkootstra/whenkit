import { property, gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/node"
import { test } from "node:test"
import assert from "node:assert/strict"
import { CalendarReader, combine, read, ReadError } from "../dist/index.js"
import { Effect, Layer } from "effect"

const source = (id, query) => ({
  id,
  provider: "sample",
  name: id,
  layer: Layer.succeed(
    CalendarReader,
    CalendarReader.of({ inventory: Effect.succeed([{ ref: "same", name: "Shared" }]), query }),
  ),
})
const request = { route: "busy", from: 0, to: 10000, tz: "UTC" }
const grantsFor = (sources) =>
  Effect.runPromise(
    CalendarReader.use((r) => r.inventory).pipe(Effect.provide(combine(sources))),
  ).then((items) =>
    items.map(({ ref }, i) => ({
      id: String(i),
      ref,
      alias: "calendar" + i,
      access: "agenda",
      locations: true,
    })),
  )
test("identical names and local references stay separate, even on the same provider", async () => {
  const seen = []
  const sources = ["a", "b"].map((id) =>
    source(id, (_, group) => {
      seen.push([id, group])
      return Effect.succeed([{ calendarId: group[0].id, occurrences: [] }])
    }),
  )
  const grants = await grantsFor(sources)
  assert.notEqual(grants[0].ref, grants[1].ref)
  await Effect.runPromise(read(grants, request).pipe(Effect.provide(combine(sources.toReversed()))))
  assert.deepEqual(
    seen.sort(),
    ["a", "b"].map((id, i) => [
      id,
      [{ id: String(i), ref: "same", agenda: false, locations: false }],
    ]),
  )
})
test("selected outage, removed connection, wrong provider and swapped results fail closed", async () => {
  const ok = source("a", () => Effect.succeed([{ calendarId: "0", occurrences: [] }]))
  const offline = source("b", () => Effect.fail(new ReadError({ code: "coverage_incomplete" })))
  const sources = [ok, offline]
  const grants = await grantsFor(sources)
  await Effect.runPromise(
    read(grants, { ...request, calendars: ["0"] }).pipe(Effect.provide(combine(sources))),
  )
  for (const group of [
    sources,
    [ok],
    [ok, { ...offline, provider: "other" }],
    [source("a", () => Effect.succeed([{ calendarId: "1", occurrences: [] }])), { ...ok, id: "b" }],
  ]) {
    const error = await Effect.runPromise(
      read(grants, request).pipe(Effect.provide(combine(group)), Effect.flip),
    )
    assert.equal(error.code, "coverage_incomplete")
  }
})

test("malformed provider batches stay in the typed error channel", async () => {
  for (const data of [null, [null]]) {
    const sources = [source("a", () => Effect.succeed(data))]
    const grants = await grantsFor(sources)
    const failure = await Effect.runPromise(
      read(grants, request).pipe(Effect.provide(combine(sources)), Effect.flip),
    )
    assert.equal(failure.code, "coverage_incomplete")
  }
})

propTest(
  "only a failure in a selected connection can prevent a complete free-time result",
  property(
    gen.int(2, 7),
    gen.int(0, 127),
    gen.int(0, 127),
    gen.bool(),
    async (count, failures, selection, reverse) => {
      const queried = []
      const sources = Array.from({ length: count }, (_, i) => ({
        ...source("connection" + i, (_, group) => {
          queried.push(i)
          if (failures & (1 << i))
            return Effect.fail(new ReadError({ code: "coverage_incomplete" }))
          return Effect.succeed([{ calendarId: group[0].id, occurrences: [] }])
        }),
        provider: i % 2 ? "one" : "two",
      }))
      const grants = await grantsFor(sources)
      const indices = sources.map((_, i) => i).filter((i) => selection & (1 << i))
      if (!indices.length) indices.push(0)
      const query = {
        ...request,
        route: "free",
        to: 60000,
        durationMinutes: 1,
        calendars: indices.map(String),
      }
      const operation = read(grants, query).pipe(
        Effect.provide(combine(reverse ? sources.toReversed() : sources)),
      )
      if (indices.some((i) => failures & (1 << i))) {
        const error = await Effect.runPromise(Effect.flip(operation))
        assert.equal(error.code, "coverage_incomplete")
      } else {
        const result = await Effect.runPromise(operation)
        assert.deepEqual(result.free, [
          { start: "1970-01-01T00:00:00+00:00", end: "1970-01-01T00:01:00+00:00" },
        ])
        assert.deepEqual(
          queried.toSorted((a, b) => a - b),
          indices,
        )
      }
      assert.ok(queried.every((i) => indices.includes(i)))
    },
  ).withOptions({ seed: 43, maxRuns: 200 }),
)
