import { test } from "node:test"
import assert from "node:assert/strict"
import { Effect } from "effect"
import { CalendarReader } from "@whenkit/core"
import { ical, keepDownloads, keepParser, subscriptionUrl } from "../dist/index.js"
const calendar = (...events) =>
  [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    ...events.map((e) => "BEGIN:VEVENT\n" + e + "\nEND:VEVENT"),
    "END:VCALENDAR",
  ].join("\r\n")
const meeting =
  "UID:A\nDTSTART;TZID=Europe/Amsterdam:20260328T090000\nDTEND;TZID=Europe/Amsterdam:20260328T100000\nSUMMARY:Train\nLOCATION:Station\nGEO:52;6\nRRULE:FREQ=DAILY;COUNT=4\nEXDATE;TZID=Europe/Amsterdam:20260329T090000"
const feed = calendar(
  meeting,
  "UID:A\nRECURRENCE-ID;TZID=Europe/Amsterdam:20260330T090000\nSTATUS:CANCELLED",
  "UID:A\nRECURRENCE-ID;TZID=Europe/Amsterdam:20260331T090000\nDTSTART:20260331T110000Z\nDURATION:PT1H",
  "UID:B\nDTSTART;VALUE=DATE:20260329\nTRANSP:TRANSPARENT",
)
const query = (load, agenda = true, locations = true, details = false) =>
  CalendarReader.use((r) =>
    r.query({ from: Date.parse("2026-03-28"), to: Date.parse("2026-04-01"), tz: "UTC" }, [
      { id: "cal", ref: "feed", agenda, locations, details },
    ]),
  ).pipe(Effect.provide(ical({ name: "Shared", zone: "Europe/Amsterdam", load })))
test("recurrence, exceptions, DST, travel and all-day dates", async () => {
  const [{ occurrences }] = await Effect.runPromise(query(async () => feed))
  assert.equal(occurrences.length, 3)
  const [first, day, moved] = occurrences.toSorted((a, b) => a.start - b.start)
  assert.equal(first.start, Date.parse("2026-03-28T08:00Z"))
  assert.equal(first.location, "Station")
  assert.deepEqual(first.coordinates, { latitude: 52, longitude: 6 })
  assert.equal(day.end - day.start, 23 * 3600000)
  assert.equal(day.endDate, "2026-03-30")
  assert.equal(day.blocksTime, false)
  assert.equal(moved.start, Date.parse("2026-03-31T11:00Z"))
})
test("only requested fields leave the worker", async () => {
  for (const agenda of [true, false]) {
    const [{ occurrences }] = await Effect.runPromise(
      query(async () => calendar(meeting), agenda, false),
    )
    assert.equal(occurrences[0].title, agenda ? "Train" : undefined)
    assert.equal(occurrences[0].location, undefined)
    assert.equal(occurrences[0].coordinates, undefined)
  }
})
test("a failed refresh never falls back to stale availability", async () => {
  let n = 0
  const run = query(async () => {
    if (n++) throw Error("secret")
    return calendar()
  })
  await Effect.runPromise(run)
  for (const effect of [
    run,
    query(async () => null),
    ...[
      "invalid",
      calendar("UID:X"),
      calendar("UID:X\nDTSTART;TZID=Bad/Zone:20260328T090000"),
      calendar("UID:X\nDTSTART:20260231T080000Z"),
      feed.slice(0, -5),
    ].map((v) => query(async () => v)),
  ]) {
    const error = await Effect.runPromise(Effect.flip(effect))
    assert.equal(error.code, "coverage_incomplete")
    assert.doesNotMatch(JSON.stringify(error), /secret/)
  }
})
test("webcal upgrades to HTTPS and unsafe endpoints are rejected", () => {
  assert.equal(subscriptionUrl("webcal://example.com/a").protocol, "https:")
  for (const value of [
    "http://example.com",
    "https://user@example.com",
    "https://example.com:3000",
    "https://127.0.0.1",
    "https://[::1]",
    "https://localhost",
  ])
    assert.throws(() => subscriptionUrl(value))
})
test("ambiguous times and partial calendars cannot produce free time", async () => {
  for (const value of [
    calendar("UID:X\nDTSTART:20260328T090000Z\nDTSTART:20260328T140000Z"),
    calendar("UID:X\nDTSTART:20260328T090000Z\nDTEND:20260328T090000Z\nDURATION:PT1H"),
    calendar("UID:X\nDTSTART:20260328T090000Z\nDURATION:-PT1H"),
    calendar().replace("END:VCALENDAR", "BEGIN:VEVENT\nEND:VCALENDAR"),
    "x".repeat(2 * 1024 * 1024 + 1),
  ]) {
    const error = await Effect.runPromise(Effect.flip(query(async () => value)))
    assert.equal(error.code, "coverage_incomplete")
  }
})
test("a daily meeting remains at the same local hour across daylight saving time", async () => {
  const value = calendar(meeting.replace("COUNT=4", "COUNT=3").split("\nEXDATE")[0])
  const [{ occurrences }] = await Effect.runPromise(query(async () => value))
  assert.deepEqual(
    occurrences.map((e) => new Date(e.start).getUTCHours()),
    [8, 7, 7],
  )
})
test("an oversized recurrence fails without a partial result", async () => {
  const dense = calendar("UID:dense\nDTSTART:20260328T090000Z\nRRULE:FREQ=MINUTELY;COUNT=1002")
  const error = await Effect.runPromise(Effect.flip(query(async () => dense)))
  assert.equal(error.code, "too_large")
})

test("mixed-case cancellation and transparency never create busy time", async () => {
  const value = calendar(
    "UID:A\nDTSTART:20260328T090000Z\nDURATION:PT1H\nSTATUS:cancelled",
    "UID:B\nDTSTART:20260328T110000Z\nDURATION:PT1H\nTRANSP:Transparent\nSUMMARY:Optional",
  )
  const [{ occurrences }] = await Effect.runPromise(query(async () => value))
  assert.deepEqual(
    occurrences.map(({ title, blocksTime }) => ({ title, blocksTime })),
    [{ title: "Optional", blocksTime: false }],
  )
})

test("only details returns iCalendar people, RSVP, notes and conference metadata", async () => {
  const load = async () =>
    calendar(
      [
        "UID:C",
        "DTSTART:20260328T090000Z",
        "DURATION:PT1H",
        "ORGANIZER;CN=Alex:mailto:alex@example.org",
        "ATTENDEE;CN=Sam;PARTSTAT=ACCEPTED;ROLE=REQ-PARTICIPANT:mailto:sam@example.org",
        "ATTENDEE;PARTSTAT=TENTATIVE;ROLE=OPT-PARTICIPANT:mailto:t@example.org",
        "DESCRIPTION:Private notes",
        "URL:https://example.org/info",
        "CONFERENCE;VALUE=URI:https://meet.google.com/abc-defg-hij",
      ].join("\n"),
    )
  for (const args of [
    [false, false, true],
    [true, true, false],
    [true, false, true],
  ]) {
    const result = await Effect.runPromise(query(load, ...args))
    assert.doesNotMatch(JSON.stringify(result), /details|example.org|Private|meet.google/)
  }
  const [{ occurrences }] = await Effect.runPromise(query(load, true, true, true))
  assert.deepEqual(occurrences[0].details, {
    organizer: { name: "Alex", email: "alex@example.org" },
    attendees: [
      { name: "Sam", email: "sam@example.org", status: "accepted", role: "required" },
      { email: "t@example.org", status: "tentative", role: "optional" },
    ],
    notes: "Private notes",
    eventUrl: "https://example.org/info",
    meetingUrl: "https://meet.google.com/abc-defg-hij",
  })
})

test("interrupting a subscription read aborts the pending download", async () => {
  const started = Promise.withResolvers()
  const controller = new AbortController()
  const read = Effect.runPromiseExit(
    query((signal) => {
      started.resolve(signal)
      return new Promise(() => {})
    }),
    { signal: controller.signal },
  )
  const signal = await started.promise
  controller.abort()
  const exit = await read
  assert.equal(exit._tag, "Failure")
  assert.equal(signal.aborted, true)
})

test("the parser worker exits before the read completes", async (t) => {
  let worker
  const capture = (created) => {
    worker = created
  }
  process.once("worker", capture)
  t.after(() => process.off("worker", capture))
  await Effect.runPromise(query(async () => feed))
  assert.equal(worker.threadId, -1)
})

test("one odd entry does not make the rest of a calendar unreadable", async () => {
  const good = "UID:good\nDTSTART:20260328T090000Z\nDTEND:20260328T100000Z\nSUMMARY:Ok"
  const starts = async (text) =>
    (await Effect.runPromise(query(async () => text)))[0].occurrences.map((e) =>
      new Date(e.start).toISOString(),
    )
  const only = ["2026-03-28T09:00:00.000Z"]
  const task = "BEGIN:VTODO\r\nUID:T\r\nSUMMARY:Task\r\nEND:VTODO\r\nEND:VCALENDAR"
  assert.deepEqual(await starts(calendar(good).replace("END:VCALENDAR", task)), only)
  assert.deepEqual(await starts(calendar(good, good)), only)
  // Copies that differ are both kept, because either could be the real time.
  assert.equal((await starts(calendar(good, good.replaceAll("T09", "T07")))).length, 2)
  for (const old of [
    "UID:X\nDTSTART:20200101T100000Z\nDTEND:20200101T090000Z",
    "UID:X\nDTSTART;TZID=Bad/Zone:20200101T100000\nDTEND;TZID=Bad/Zone:20200101T110000",
    "UID:X\nDTSTART;TZID=Bad/Zone:20300101T100000",
  ])
    assert.deepEqual(await starts(calendar(good, old)), only)
})
test("an unreadable event that could fall in the window still stops the read", async () => {
  for (const event of [
    "UID:X\nDTSTART;TZID=Bad/Zone:20260326T230000\nDTEND;TZID=Bad/Zone:20260326T233000",
    "UID:X\nDTSTART;TZID=Bad/Zone:20200101T100000",
    "UID:X\nDTSTART;TZID=Bad/Zone:20200101T100000\nDTEND;TZID=Bad/Zone:20200101T110000\nRRULE:FREQ=DAILY",
    "UID:X\nRECURRENCE-ID:20200101T100000Z\nDTSTART:20200102T100000Z\nDTEND:20200102T090000Z",
    "UID:X\nDTEND:20200101T110000Z",
    "UID:X\nDTSTART:20200101T100000Z\nDTEND:20200101T110000Z\nDURATION:P9999D",
  ]) {
    const error = await Effect.runPromise(Effect.flip(query(async () => calendar(event))))
    assert.equal(error.code, "coverage_incomplete", event)
  }
})
test("Outlook time zone names resolve, including daylight saving time", async () => {
  const { zoneName } = await import("../dist/zones.js")
  const value = calendar(
    "UID:X\nDTSTART;TZID=W. Europe Standard Time:20260328T090000\nDTEND;TZID=W. Europe Standard Time:20260328T100000\nRRULE:FREQ=DAILY;COUNT=2",
  )
  const [{ occurrences }] = await Effect.runPromise(query(async () => value))
  assert.deepEqual(
    occurrences.map((e) => new Date(e.start).getUTCHours()),
    [8, 7],
  )
  assert.equal(zoneName("Europe/Amsterdam"), "Europe/Amsterdam")
  assert.equal(zoneName("Eastern Standard Time"), "America/New_York")
})
test("an invitation counts as declined only when the calendar names its owner", async () => {
  const event =
    "UID:X\nDTSTART:20260328T090000Z\nDTEND:20260328T100000Z\nATTENDEE;PARTSTAT=DECLINED:mailto:Me@example.com\nATTENDEE;PARTSTAT=ACCEPTED:mailto:you@example.com"
  const count = async (name) =>
    (
      await Effect.runPromise(
        query(async () => calendar(event).replace("VERSION:2.0", "VERSION:2.0" + name)),
      )
    )[0].occurrences.length
  assert.equal(await count("\r\nX-WR-CALNAME:me@example.com"), 0)
  assert.equal(await count("\r\nX-WR-CALNAME:you@example.com"), 1)
  assert.equal(await count("\r\nX-WR-CALNAME:Work"), 1)
  assert.equal(await count(""), 1)
})

test("a session parses a feed once and starts over after a bad one", async (t) => {
  const workers = []
  const capture = (worker) => workers.push(worker)
  process.on("worker", capture)
  t.after(() => process.off("worker", capture))
  const parse = keepParser(50)
  // An idle worker does not keep the process running, so the test has to.
  const awake = setInterval(() => {}, 1000)
  t.after(() => clearInterval(awake))
  const titles = (text, search) =>
    Effect.runPromise(
      CalendarReader.use((r) =>
        r.query(
          {
            from: Date.parse("2026-03-28"),
            to: Date.parse("2026-04-01"),
            tz: "UTC",
            ...(search ? { search } : {}),
          },
          [{ id: "cal", ref: "feed", agenda: true, locations: false }],
        ),
      ).pipe(
        Effect.provide(ical({ name: "Shared", zone: "UTC", load: async () => text }, parse)),
        Effect.map(([{ occurrences }]) => occurrences.map((e) => e.title)),
      ),
    )
  assert.deepEqual(await titles(calendar(meeting)), ["Train", "Train", "Train"])
  assert.deepEqual(await titles(calendar(meeting), "bus"), [])
  // Locations are not shared here, so a search must not reveal them.
  assert.deepEqual(await titles(calendar(meeting), "station"), [])
  assert.deepEqual(await titles(calendar(meeting.replace("Train", "Boat"))), [
    "Boat",
    "Boat",
    "Boat",
  ])
  assert.equal(workers.length, 1)
  await assert.rejects(titles("invalid"))
  assert.deepEqual(await titles(calendar(meeting)), ["Train", "Train", "Train"])
  assert.equal(workers.length, 2)
  // An idle worker does not stay behind.
  await new Promise((resolve) => workers[1].once("exit", resolve))
})

test("a session downloads a link once a minute and never keeps a failure", async () => {
  let n = 0
  const load = keepDownloads(40, async () => {
    if (++n === 1) throw Error("offline")
    return "feed " + n
  })
  await assert.rejects(load("a"))
  assert.deepEqual(await Promise.all([load("a"), load("a")]), ["feed 2", "feed 2"])
  assert.equal(await load("b"), "feed 3")
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(await load("a"), "feed 4")
})
