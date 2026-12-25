import childProcess from "node:child_process"
import { syncBuiltinESMExports } from "node:module"
import { connect } from "node:net"
import { createInterface } from "node:readline"
import test from "node:test"
import assert from "node:assert/strict"
import { CalendarReader } from "@whenkit/core"
import { Effect, ManagedRuntime } from "effect"
test("the adapter enforces grants and revocation on an open reader connection", async (t) => {
  const key = { source: "work", calendar: "c" }
  const meeting = { start: 0, end: 1000, blocksTime: true }
  let corrupt = false
  let response = { status: "ok", calendars: [{ name: "Office", account: "Work", key }] }
  const requests = []
  const peers = []
  const original = childProcess.execFile
  childProcess.execFile = (command, args, ...rest) => {
    if (command === "/usr/bin/open") {
      const peer = connect(args.at(-1))
      peers.push(peer)
      createInterface({ input: peer }).on("line", (line) => {
        const request = JSON.parse(line)
        requests.push(request)
        const frame = Buffer.from(JSON.stringify({ v: 1, id: request.id, ...response }) + "\n")
        if (corrupt) frame[frame.indexOf("Office")] = 0xff
        peer.write(frame)
      })
    }
    rest.at(-1)(null, "")
  }
  syncBuiltinESMExports()
  const { eventKit } = await import("@whenkit/eventkit")
  const runtime = ManagedRuntime.make(eventKit("/test/Whenkit.app"))
  t.after(async () => {
    for (const peer of peers) peer.destroy()
    childProcess.execFile = original
    syncBuiltinESMExports()
    await runtime.dispose()
  })
  const reader = await runtime.runPromise(CalendarReader)
  const [calendar] = await runtime.runPromise(reader.inventory)
  const selection = { id: "a", ref: calendar.ref, agenda: false, locations: false }
  const query = reader.query({ from: 0, to: 2000, tz: "UTC" }, [selection])
  const batch = (event) => ({ status: "ok", results: [{ calendarId: "a", occurrences: [event] }] })
  response = batch(meeting)
  assert.deepEqual(await runtime.runPromise(query), response.results)
  assert.deepEqual(requests[1].selections, [{ id: "a", key, agenda: false, locations: false }])
  assert.equal("search" in requests[1], false)
  // Only the app filters Apple calendars, so it has to get the words.
  await runtime.runPromise(
    reader.query({ from: 0, to: 2000, tz: "UTC", search: "dentist" }, [selection]),
  )
  assert.equal(requests[2].search, "dentist")
  for (const invalid of [
    { ...batch(meeting), calendars: [] },
    batch({ ...meeting, startDate: "2026-01-02", endDate: "2026-01-03" }),
    batch({ ...meeting, details: { notes: "Private" } }),
    batch({ ...meeting, title: "Private" }),
    batch({ ...meeting, key: "{}" }),
    batch({ ...meeting, location: "Office" }),
    { status: "denied" },
    { status: "incomplete" },
  ]) {
    response = invalid
    assert.equal((await runtime.runPromise(Effect.flip(query))).code, "coverage_incomplete")
  }
  const pair = reader.query({ from: 0, to: 2000, tz: "UTC" }, [
    selection,
    { ...selection, id: "b", ref: JSON.stringify({ ...key, calendar: "other" }) },
  ])
  const [first] = batch(meeting).results
  for (const results of [[first], [first, first]]) {
    response = { status: "ok", results }
    assert.equal((await runtime.runPromise(Effect.flip(pair))).code, "coverage_incomplete")
  }
  assert.equal(peers.length, 1)
  response = { status: "ok", calendars: [{ name: "Office", account: "Work", key }] }
  corrupt = true
  const error = await runtime.runPromise(Effect.flip(reader.inventory))
  assert.equal(error.code, "coverage_incomplete")
  corrupt = false
  assert.deepEqual(await runtime.runPromise(reader.inventory), [calendar])
  response = {
    status: "ok",
    calendars: [{ name: "Office", account: "Work", key, color: "#1badf8" }],
  }
  assert.deepEqual(await runtime.runPromise(reader.inventory), [{ ...calendar, color: "#1badf8" }])
  assert.equal(peers.length, 2)
})
