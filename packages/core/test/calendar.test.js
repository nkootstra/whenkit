import test from "node:test"
import assert from "node:assert/strict"
import { Effect, Layer } from "effect"
import { CalendarReader, read, ReadError } from "@whenkit/core"
import { matcher } from "@whenkit/core/search"

const at = (time) => Date.parse("2026-12-22T" + time + ":00+01:00")
const grants = [
  { id: "a", ref: "one", alias: "A", access: "agenda", locations: true },
  { id: "b", ref: "two", alias: "B", access: "busy", locations: false },
]
const window = { from: at("09:00"), to: at("12:00"), tz: "Europe/Amsterdam" }
const events = [
  {
    calendarId: "a",
    start: at("08:50"),
    end: at("09:45"),
    title: "Meet",
    location: "Station",
    blocksTime: true,
  },
  {
    calendarId: "b",
    start: at("09:30"),
    end: at("10:15"),
    title: "Hidden",
    location: "Secret",
    blocksTime: true,
  },
  { calendarId: "a", start: at("11:00"), end: at("12:00"), title: "Optional", blocksTime: false },
]

function run(query, rows = events, allowed = grants, check = () => {}) {
  const reader = Layer.succeed(
    CalendarReader,
    CalendarReader.of({
      inventory: Effect.succeed([]),
      query: (_, selections) => {
        check(selections)
        return Array.isArray(rows)
          ? Effect.succeed(
              [...new Set([...selections.map((s) => s.id), ...rows.map((r) => r.calendarId)])].map(
                (calendarId) => ({
                  calendarId,
                  occurrences: rows.filter((r) => r.calendarId === calendarId),
                }),
              ),
            )
          : Effect.fail(rows)
      },
    }),
  )
  return Effect.runPromise(
    read(allowed, { ...window, ...query }).pipe(
      Effect.provide(reader),
      Effect.catchTag("ReadError", (error) => Effect.succeed(error.code)),
    ),
  )
}

test("agenda excludes busy metadata and location is opt-in", async () => {
  const agenda = await run({ route: "events" })
  assert.equal(agenda.events[0].location, "Station")
  assert.equal(agenda.events[1].blocksTime, false)
  assert.equal(agenda.busyOnly.length, 1)
  assert.doesNotMatch(JSON.stringify(agenda), /Hidden|Secret|one|two/)
  const hidden = await run(
    { route: "events" },
    events,
    grants.map((g) => ({ ...g, locations: false })),
  )
  assert.doesNotMatch(JSON.stringify(hidden), /Station|location/)
})

test("scheduling requests times only and merges overlapping calendars", async () => {
  const result = await run({ route: "free", durationMinutes: 30 }, events, grants, (selections) => {
    assert.ok(selections.every((s) => !s.agenda && !s.locations))
  })
  assert.deepEqual(result.free, [
    { start: "2026-12-22T10:15:00+01:00", end: "2026-12-22T12:00:00+01:00" },
  ])
  const busy = await run({ route: "busy" })
  assert.deepEqual(busy.busy, [
    { start: "2026-12-22T09:00:00+01:00", end: "2026-12-22T10:15:00+01:00" },
  ])
})

test("invalid or unauthorized selections never reach a provider", async () => {
  for (const [q, code] of [
    [{ calendars: ["a", "off"] }, "forbidden"],
    [{ calendars: [] }, "invalid_request"],
    [{ durationMinutes: 0 }, "invalid_request"],
    [{ tz: "invalid" }, "invalid_request"],
  ]) {
    assert.equal(
      await run({ route: "free", durationMinutes: 30, ...q }, [], grants, assert.fail),
      code,
    )
  }
})

test("failed and inconsistent reads never imply free time", async () => {
  const query = { route: "free", durationMinutes: 30 }
  assert.equal(
    await run(query, new ReadError({ code: "coverage_incomplete" })),
    "coverage_incomplete",
  )
  assert.equal(await run(query, [{ ...events[0], calendarId: "off" }]), "coverage_incomplete")
  assert.equal(await run(query, Array(1001).fill(events[0])), "too_large")
})

test("all-day dates stay local and a zero duration event does not block", async () => {
  const result = await run({ route: "events" }, [
    { ...events[0], startDate: "2026-12-22", endDate: "2026-12-23" },
    { ...events[0], start: at("10:00"), end: at("10:00") },
    { ...events[0], start: window.to, end: window.to },
  ])
  assert.equal(result.events.length, 2)
  assert.equal(result.events[0].allDay, true)
  assert.equal(result.events[0].endDate, "2026-12-23")
  assert.equal(result.events[1].blocksTime, false)
})

test("an omitted calendar is not an empty calendar", async () => {
  const provider = Layer.succeed(
    CalendarReader,
    CalendarReader.of({
      inventory: Effect.succeed([]),
      query: () => Effect.succeed([]),
    }),
  )
  const result = await Effect.runPromise(
    read(grants, { ...window, route: "free", durationMinutes: 30 }).pipe(
      Effect.provide(provider),
      Effect.catchTag("ReadError", (e) => Effect.succeed(e.code)),
    ),
  )
  assert.equal(result, "coverage_incomplete")
})

test("a provider must explicitly cover every selected calendar even on empty days", async () => {
  const value = await run({ route: "free", durationMinutes: 30 }, [])
  assert.equal(value.free.length, 1)
  assert.equal(value.free[0].start, "2026-12-22T09:00:00+01:00")
})

test("an invalid provider date cannot produce a free slot", async () => {
  const result = await run({ route: "free", durationMinutes: 30 }, [
    { ...events[0], startDate: "2026-12-22" },
  ])
  assert.equal(result, "coverage_incomplete")
})

test("reads reject duplicate calendar IDs and unexpected operations", async () => {
  assert.equal(await run({ route: "unknown" }, [], grants, assert.fail), "invalid_request")
  assert.equal(
    await run({ route: "busy" }, [], [grants[0], grants[0]], assert.fail),
    "coverage_incomplete",
  )
})

test("invalid query objects fail with the declared ReadError", async () => {
  const failure = await Effect.runPromise(Effect.flip(read(grants, null)))
  assert.equal(failure.code, "invalid_request")
})
test("an out-of-range end instant never reaches the provider", async () => {
  assert.equal(
    await run(
      { route: "busy", tz: "UTC", from: 8639999999999000, to: 8640000000000001 },
      [],
      grants,
      () => assert.fail("queried"),
    ),
    "invalid_request",
  )
})

test("details are scoped to one grant and never requested for availability", async () => {
  const rows = events.map((e) => ({
    ...e,
    details: {
      notes: "Private " + e.calendarId,
      organizer: { name: "Coordinator", internal: "hidden" },
      attendees: [{ email: "a@example.com", status: "accepted", internal: "hidden" }],
      internal: "hidden",
    },
  }))
  const allowed = [
    { ...grants[0], details: true },
    { ...grants[1], access: "agenda", locations: true },
  ]
  const result = await run({ route: "events" }, rows, allowed, (s) =>
    assert.deepEqual(
      s.map((x) => !!x.details),
      [true, false],
    ),
  )
  assert.deepEqual(result.events[0].details, {
    notes: "Private a",
    organizer: { name: "Coordinator" },
    attendees: [{ email: "a@example.com", status: "accepted" }],
  })
  assert.doesNotMatch(JSON.stringify(result), /hidden|Private b/)
  for (const query of [{ route: "busy" }, { route: "free", durationMinutes: 10 }]) {
    const r = await run(query, rows, allowed, (s) => assert.ok(s.every((x) => !x.details)))
    assert.doesNotMatch(JSON.stringify(r), /Private|example.com|Coordinator/)
  }
})
test("meeting links prefer explicit conferences and never guess from arbitrary links", async () => {
  const allowed = [{ ...grants[0], details: true }]
  const details = async (fields, location = "Station") =>
    (await run({ route: "events" }, [{ ...events[0], details: fields, location }], allowed))
      .events[0].details
  const meet = "https://meet.google.com/abc-defg-hij"
  assert.equal((await details({ notes: "Join (" + meet + ")." })).meetingUrl, meet)
  assert.equal((await details({ eventUrl: "https://example.org/event" }, meet)).meetingUrl, meet)
  assert.equal(
    (await details({ eventUrl: "https://work.zoom.us/j/123?pwd=abc" })).meetingUrl,
    "https://work.zoom.us/j/123?pwd=abc",
  )
  assert.equal(
    (await details({ meetingUrl: "https://video.example/room", notes: meet })).meetingUrl,
    "https://video.example/room",
  )
  assert.equal(
    (
      await details({
        notes:
          "https://meet.google.com.example.org/test https://meet.google.com@evil.example/123 https://example.com",
      })
    ).meetingUrl,
    undefined,
  )
  assert.doesNotMatch(
    JSON.stringify(
      await details({ notes: "text", meetingUrl: "javascript:bad", eventUrl: "file:///etc/hosts" }),
    ),
    /javascript|file:/,
  )
})

test("recognized meeting links embedded in a title or location require details", async () => {
  const rows = [
    {
      ...events[0],
      title: "Demo https://meet.google.com/abc-defg-hij",
      location: "Room 4 https://zoom.us/j/123?pwd=hidden",
    },
  ]
  const result = await run({ route: "events" }, rows)
  assert.doesNotMatch(JSON.stringify(result), /meet.google|zoom.us|hidden/)
  assert.match(result.events[0].title, /Demo/)
  assert.match(result.events[0].location, /Room 4/)
})

test("busy spans merge across calendars after clipping, regardless of provider order", async () => {
  const rows = [
    ["a", "11:30", "13:00"],
    ["a", "08:40", "09:15"],
    ["b", "09:30", "10:00"],
    ["b", "08:00", "09:30"],
  ].map(([calendarId, start, end]) => ({
    calendarId,
    start: at(start),
    end: at(end),
    blocksTime: true,
  }))
  const result = await run({ route: "free", durationMinutes: 90 }, rows)
  assert.deepEqual(result.free, [
    { start: "2026-12-22T10:00:00+01:00", end: "2026-12-22T11:30:00+01:00" },
  ])
})

test("an all-day birthday leaves the day free and is reported instead", async () => {
  const birthday = {
    calendarId: "b",
    start: at("00:00"),
    end: at("00:00") + 86400000,
    blocksTime: false,
    ignored: true,
  }
  const free = await run({ route: "free", durationMinutes: 30 }, [birthday])
  assert.deepEqual(free.free, [
    { start: "2026-12-22T09:00:00+01:00", end: "2026-12-22T12:00:00+01:00" },
  ])
  assert.deepEqual(free.ignoredAllDay, [
    { start: "2026-12-22T00:00:00+01:00", end: "2026-12-23T00:00:00+01:00" },
  ])
  const events = await run({ route: "events" }, [birthday])
  assert.deepEqual(events.busyOnly, [])
  assert.equal(events.ignoredAllDay.length, 1)
  assert.equal((await run({ route: "busy" }, [events[0]].filter(Boolean))).ignoredAllDay, undefined)
})

test("free time can stay within working hours, days and a buffer", async () => {
  const busy = [{ calendarId: "a", start: at("10:00"), end: at("11:00"), blocksTime: true }]
  // From Tuesday 09:00 until the next Tuesday.
  const week = { from: at("09:00"), to: at("09:00") + 7 * 86400000 }
  const free = async (query) => {
    const result = await run({ route: "free", durationMinutes: 60, ...query }, busy)
    return result.free?.map((f) => [f.start.slice(5, 16), f.end.slice(5, 16)]) ?? result
  }
  assert.deepEqual(await free({ ...week, between: "09:00-17:00", weekdays: ["tue", "wed"] }), [
    ["12-22T09:00", "12-22T10:00"],
    ["12-22T11:00", "12-22T17:00"],
    ["12-23T09:00", "12-23T17:00"],
  ])
  // The free hour before the meeting no longer fits.
  assert.deepEqual(await free({ bufferMinutes: 15, to: at("12:30") }), [
    ["12-22T11:15", "12-22T12:30"],
  ])
  assert.deepEqual(await free({ ...week, weekdays: ["sat", "sun"] }), [
    ["12-26T00:00", "12-28T00:00"],
  ])
  const first = await run(
    { route: "free", durationMinutes: 60, ...week, between: "09:00-17:00", limit: 1 },
    busy,
  )
  assert.equal(first.free.length, 1)
  assert.equal(first.more, true)
  for (const query of [
    { between: "17:00-09:00" },
    { between: "9-17" },
    { weekdays: ["monday"] },
    { limit: 0 },
  ])
    assert.equal(await free(query), "invalid_request")
  assert.equal(await run({ route: "busy", bufferMinutes: 5 }), "invalid_request")
})

test("a busy time just outside the window still needs its buffer", async () => {
  const early = [{ calendarId: "a", start: at("08:00"), end: at("08:55"), blocksTime: true }]
  const { free } = await run({ route: "free", durationMinutes: 30, bufferMinutes: 15 }, early)
  assert.equal(free[0].start.slice(11, 16), "09:10")
})

test("search covers a year but never calendars shared as busy times", async () => {
  const year = { from: window.from, to: window.from + 365 * 86400000 }
  const match = events.filter((e) => e.title === "Meet")
  const result = await run({ route: "events", search: "meet", ...year }, match, grants, (asked) =>
    assert.deepEqual(
      asked.map((s) => s.id),
      ["a"],
    ),
  )
  assert.equal(result.events[0].title, "Meet")
  assert.deepEqual(result.notSearched, ["b"])
  const only = await run({ route: "events", search: "meet" }, [], [grants[1]], () => assert.fail())
  assert.deepEqual([only.events, only.notSearched], [[], ["b"]])
  assert.equal(await run({ route: "events", ...year }), "invalid_request")
  assert.equal(await run({ route: "free", durationMinutes: 5, search: "x" }), "invalid_request")
  const many = Array.from({ length: 101 }, () => match[0])
  const capped = await run({ route: "events", search: "meet" }, many)
  assert.deepEqual([capped.events.length, capped.more], [100, true])
})

test("search ignores case, accents and word order", () => {
  const found = matcher("cafe  JOSÉ")
  assert.ok(found(["Lunch with José", "Café Noord"]))
  assert.ok(!found(["Café Noord", undefined]))
})
