import assert from "node:assert/strict"
import { property, gen } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/node"
import { Effect } from "effect"
import { CalendarReader, read } from "@whenkit/core"

const minute = 60_000
const window = { from: 0, to: 60 * minute, tz: "UTC" }
const grants = ["a", "b"].map((id) => ({
  id,
  ref: id,
  alias: id,
  access: "agenda",
  locations: true,
}))
const event = gen.record({
  start: gen.int(-30, 80),
  duration: gen.int(0, 65),
  second: gen.bool(),
  blocksTime: gen.bool(),
})
const minutes = Array.from({ length: 60 }, (_, i) => i)
const bounds = ({ start, end }) => [Date.parse(start) / minute, Date.parse(end) / minute]
const options = { maxRuns: 200, seed: 42 }

propTest(
  "busy and free agree with a minute-by-minute calendar",
  property(gen.array(event, { maxLength: 16 }), gen.int(1, 60), async (items, durationMinutes) => {
    const occurrences = items.map((e) => ({
      start: e.start * minute,
      end: (e.start + e.duration) * minute,
      blocksTime: e.blocksTime,
    }))
    const reader = CalendarReader.of({
      inventory: Effect.succeed([]),
      query: () =>
        Effect.succeed(
          grants.map(({ id }, index) => ({
            calendarId: id,
            occurrences: occurrences.filter((_, i) => Number(items[i].second) === index),
          })),
        ),
    })
    const run = (query) =>
      Effect.runPromise(
        read(grants, { ...window, ...query }).pipe(Effect.provideService(CalendarReader, reader)),
      )
    const busy = minutes.map((i) =>
      items.some((e) => e.blocksTime && e.start <= i && i < e.start + e.duration),
    )
    // Count consecutive minutes independently of the production interval merge.
    function ranges(blocked, minimum) {
      const result = []
      for (let i = 0; i < 60;) {
        if (busy[i] !== blocked) {
          i++
          continue
        }
        const start = i
        while (i < 60 && busy[i] === blocked) i++
        if (i - start >= minimum) result.push([start, i])
      }
      return result
    }
    assert.deepEqual((await run({ route: "busy" })).busy.map(bounds), ranges(true, 1))
    assert.deepEqual(
      (await run({ route: "free", durationMinutes })).free.map(bounds),
      ranges(false, durationMinutes),
    )
  }).withOptions(options),
)

propTest(
  "each calendar discloses only its own granted fields",
  property(
    gen.int(0, 3),
    gen.int(0, 3),
    gen.bool(),
    gen.bool(),
    async (a, b, onlyFirst, reverse) => {
      const modes = [a, b]
      const permissions = grants.map((g, i) => ({
        ...g,
        access: modes[i] === 0 ? "busy" : "agenda",
        locations: modes[i] >= 2,
        details: modes[i] === 3,
      }))
      const reader = CalendarReader.of({
        inventory: Effect.succeed([]),
        query: (_, selections) => {
          const rows = selections.map(({ id }) => ({
            calendarId: id,
            occurrences: [
              {
                start: 0,
                end: minute,
                blocksTime: true,
                title: "title-" + id,
                details: { notes: "notes-" + id },
                location: "location-" + id,
                coordinates: { latitude: id === "a" ? 11 : 22, longitude: 1 },
              },
            ],
          }))
          return Effect.succeed(reverse ? rows.reverse() : rows)
        },
      })
      const { events } = await Effect.runPromise(
        read(permissions, {
          ...window,
          route: "events",
          calendars: onlyFirst ? ["a"] : ["a", "b"],
        }).pipe(Effect.provideService(CalendarReader, reader)),
      )
      const expected = permissions.filter(
        (g, i) => (!onlyFirst || i === 0) && g.access === "agenda",
      )
      assert.deepEqual(
        events.map((e) => e.calendarId),
        expected.map((g) => g.id),
      )
      for (const e of events) {
        const mode = e.calendarId === "a" ? a : b
        const travel = mode >= 2
        assert.equal(e.details?.notes, mode === 3 ? "notes-" + e.calendarId : undefined)
        assert.equal(e.title, "title-" + e.calendarId)
        assert.equal(e.location, travel ? "location-" + e.calendarId : undefined)
        assert.deepEqual(
          e.coordinates,
          travel ? { latitude: e.calendarId === "a" ? 11 : 22, longitude: 1 } : undefined,
        )
      }
    },
  ).withOptions(options),
)
