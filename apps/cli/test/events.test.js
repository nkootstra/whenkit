import { test, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { calendarRef } from "@whenkit/core"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { coverage } from "./coverage.js"

const root = mkdtempSync("/tmp/wk-events-")
const HOME = join(root, "home")
process.env.HOME = HOME
after(() => rmSync(root, { recursive: true }))
const { apple, load, newOrExisting, save, saveAgent } = await import("../.test-dist/grants.js")
const {
  addedCommand,
  addEvent,
  addEvents,
  changeEvent,
  listAdded,
  removeEvent,
  addingMode,
  allowSilent,
  askAgain,
  forgetUnshared,
  prepare,
  stopEvents,
} = await import("../.test-dist/events.js")
const mac = process.platform === "darwin" && process.arch === "arm64"

const key = { source: "s", calendar: "c" }
const event = {
  title: "Dentist",
  start: "2099-01-01T10:00:00+01:00",
  end: "2099-01-01T11:00:00+01:00",
}
let file
beforeEach(() => {
  rmSync(HOME, { recursive: true, force: true })
  mkdirSync(HOME)
  const config = newOrExisting()
  config.connections = [apple]
  const grant = (id, calendar) => ({
    id,
    alias: id,
    ref: calendarRef(apple, JSON.stringify(calendar)),
    access: "busy",
    locations: false,
  })
  const grants = [
    grant("Family", { ...key, calendar: "f" }),
    { ...grant("Mine", key), write: true },
  ]
  file = saveAgent(config, "claude", grants, true, "claude-code")
})
const answer = (status) => async () => JSON.stringify({ v: 1, status })

test("the window gets the owner's calendar and exactly what would be saved", async () => {
  let request
  const result = await addEvent(
    file,
    { ...event, title: " Den\u202Etist\n", location: "Main\tStreet", notes: "One\r\nTwo\u0007" },
    undefined,
    async (raw) => {
      request = JSON.parse(raw)
      return JSON.stringify({ v: 1, status: "added", receipt: { seal: "x" } })
    },
  )
  assert.match(request.agent, /^[a-f0-9]{32}$/)
  delete request.agent
  assert.deepEqual(request, {
    client: "Claude Code",
    calendar: key,
    events: [
      {
        title: "Den tist",
        start: Date.parse(event.start),
        end: Date.parse(event.end),
        location: "Main Street",
        notes: "One\nTwo",
      },
    ],
  })
  assert.match(result.id, /^evt_/)
  delete result.id
  assert.deepEqual(result, {
    added: true,
    calendar: "Mine",
    start: event.start,
    end: event.end,
    approvedInWindow: true,
  })
})

test("anything but added is an error that says nothing was added", async () => {
  for (const [status, code] of [
    ["cancelled", "declined"],
    ["denied", "not_added"],
    ["unavailable", "not_added"],
    ["failed", "not_added"],
  ])
    await assert.rejects(addEvent(file, event, undefined, answer(status)), { code })
  for (const raw of ["", "{}", '{"v":1,"status":"approved"}'])
    await assert.rejects(
      addEvent(file, event, undefined, async () => raw),
      { code: "unconfirmed" },
    )
  // A failure does not block the next suggestion.
  assert.equal((await addEvent(file, event, undefined, answer("added"))).added, true)
})

test("impossible events never open a window", async () => {
  const never = async () => assert.fail("window opened")
  for (const [change, message] of [
    [{ end: event.start }, /later than the start/],
    [{ start: "2020-01-01T10:00:00Z", end: "2020-01-01T11:00:00Z" }, /has passed/],
    [{ end: "2099-02-01T10:00:00Z" }, /at most 7 days/],
    [{ title: "\u200b \n" }, /title/],
  ])
    await assert.rejects(addEvent(file, { ...event, ...change }, undefined, never), message)
  for (const change of [{ start: "2099-01-01T10:00:00" }, { guests: ["a"] }, { title: "" }])
    assert.throws(() => prepare({ ...event, ...change }))
})

test("only one window waits at a time", async () => {
  const { promise, resolve } = Promise.withResolvers()
  const first = addEvent(file, event, undefined, () => promise)
  await assert.rejects(
    addEvent(file, event, undefined, async () => assert.fail()),
    { code: "event_pending" },
  )
  resolve(JSON.stringify({ v: 1, status: "added" }))
  assert.equal((await first).added, true)
})

test("pausing, stopping or disconnecting ends suggestions at once", async (t) => {
  t.mock.method(console, "error", () => {})
  const never = async () => assert.fail("window opened")
  assert.equal(addingMode(file), mac ? "ask" : "off")
  save({ ...load(), paused: true })
  await assert.rejects(addEvent(file, event, undefined, never), { code: "paused" })
  save({ ...load(), paused: false })
  await stopEvents("claude")
  assert.equal(addingMode(file), "off")
  await assert.rejects(addEvent(file, event, undefined, never), { code: "events_off" })
  assert.deepEqual(
    load().profiles[0].grants.map((g) => [g.alias, "write" in g]),
    [
      ["Family", false],
      ["Mine", false],
    ],
  )
  save({ ...load(), profiles: [] })
  await assert.rejects(addEvent(file, event, undefined, never), { code: "invalid_credential" })
})

test("the tool exists only for an agent that may suggest events", async (t) => {
  const tools = async () => {
    const client = new Client({ name: "test", version: "1" })
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ["dist/cli.js", "mcp"],
        env: { ...coverage, HOME, WHENKIT_TOKEN_FILE: file },
      }),
    )
    t.after(() => client.close())
    const listed = (await client.listTools()).tools
    const { structuredContent } = await client.callTool({ name: "list_calendars", arguments: {} })
    return {
      add: listed.find((tool) => tool.name === "add_event"),
      instructions: client.getInstructions(),
      names: listed
        .map((tool) => tool.name)
        .filter((n) => /_events?$/.test(n) && n !== "list_events"),
      marked: structuredContent.calendars.filter((c) => c.addEvents).map((c) => c.alias),
    }
  }
  const on = await tools()
  assert.equal(on.add?.annotations.readOnlyHint, mac ? false : undefined)
  assert.deepEqual(on.marked, ["Mine"])
  if (mac)
    assert.deepEqual(on.names, [
      "add_event",
      "add_events",
      "list_added_events",
      "change_event",
      "remove_event",
    ])
  t.mock.method(console, "error", () => {})
  await stopEvents("claude")
  const off = await tools()
  assert.deepEqual(off.names, [])
  assert.deepEqual(off.marked, [])
  // Otherwise agents tell the user that Whenkit cannot do this at all.
  if (mac) assert.match(off.instructions, /turn it on.*whenkit@latest setup/)
})

test("only the owner's window turns on silent adding, and it is limited", async (t) => {
  t.mock.method(console, "error", () => {})
  const mine = () => load().profiles[0].grants.find((g) => g.alias === "Mine")
  for (const status of ["cancelled", "failed", "denied", "unavailable"]) {
    await assert.rejects(allowSilent("claude", answer(status)))
    assert.equal(mine().silent, undefined)
  }
  let asked
  let n = 0
  const add = async () => {
    await addEvent(file, { ...event, title: "Event " + n++ }, undefined, async (raw) => {
      asked = JSON.parse(raw)
      return JSON.stringify({ v: 1, status: "added", silent: asked.silent })
    })
    return asked.silent
  }
  assert.equal(await add(), undefined)
  let permission
  await allowSilent("claude", async (raw) => {
    permission = JSON.parse(raw)
    return JSON.stringify({ v: 1, status: "approved" })
  })
  assert.deepEqual(permission.calendar, key)
  assert.equal(addingMode(file), mac ? "silent" : "off")
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
  for (let n = 0; n < 10; n++) assert.equal(await add(), true)
  assert.equal(asked.agent, permission.agent)
  assert.equal(await add(), undefined)
  // The window explains why it is there, and the agent can say so too.
  assert.equal(asked.limited, true)
  t.mock.timers.tick(3600001)
  assert.equal(await add(), true)
  const forgotten = []
  await askAgain("claude", async (raw) => {
    forgotten.push(JSON.parse(raw).agent)
    return JSON.stringify({ v: 1, status: "removed" })
  })
  assert.deepEqual(forgotten, [permission.agent])
  assert.equal(await add(), undefined)
  assert.equal(mine().write, true)
})

test("an approval does not outlive a failed save or an unshared calendar", async (t) => {
  t.mock.method(console, "error", () => {})
  const removed = []
  const forget = async (raw) => {
    removed.push(JSON.parse(raw).agent)
    return JSON.stringify({ v: 1, status: "removed" })
  }
  let agent
  await assert.rejects(
    allowSilent(
      "claude",
      async (raw) => {
        agent = JSON.parse(raw).agent
        save({ ...load(), paused: true })
        return JSON.stringify({ v: 1, status: "approved" })
      },
      forget,
    ),
  )
  assert.deepEqual(removed, [agent])
  assert.equal(load().paused, true)
  assert.ok(load().profiles[0].grants.every((g) => !g.silent))

  await allowSilent("claude", answer("approved"))
  const profile = load().profiles[0]
  await forgetUnshared(profile.grants, profile, forget)
  assert.equal(removed.length, 1)
  const kept = profile.grants.filter((g) => !g.write)
  await forgetUnshared(profile.grants, { ...profile, grants: kept }, forget)
  assert.deepEqual(removed, [agent, agent])
})

test("moving access to another calendar keeps suggestions but asks again", async () => {
  const { keepWriting } = await import("../.test-dist/access.js")
  const old = { ref: "a", write: true, silent: true }
  assert.deepEqual(keepWriting("a", old), { write: true, silent: true })
  assert.deepEqual(keepWriting("b", old), { write: true })
  assert.deepEqual(keepWriting("a"), {})
})

const reply = (status, receipt = { seal: "new" }) => JSON.stringify({ v: 1, status, receipt })
const added = async (extra) =>
  addEvent(file, { ...event, ...extra }, undefined, async () => reply("added", { seal: "first" }))
const never = async () => assert.fail("app opened")

test("whole days, repeats and reminders reach the app in its own terms", () => {
  const days = { title: "Off", start: "2099-01-01", end: "2099-01-02" }
  assert.deepEqual(prepare({ ...days, reminder: 60 }), {
    title: "Off",
    days: ["2099-01-01", "2099-01-02"],
    reminder: 60,
  })
  // 1 January 2099 is a Thursday, and Sunday is 1 in EventKit.
  assert.deepEqual(
    prepare({
      ...event,
      repeat: { every: "week", on: ["fri", "thu", "thu"], until: "2099-02-01" },
    }).repeats,
    { every: "week", on: [5, 6], until: "2099-02-01" },
  )
  for (const [change, message] of [
    [{ end: event.end }, /dates for both/],
    [{ end: "2098-12-31" }, /before the first/],
    [{ end: "2099-03-01" }, /31 days/],
    [{ start: "2020-01-01", end: "2020-01-01" }, /passed/],
    [{ repeat: { every: "week", on: ["mon"] } }, /Start on one/],
    [{ repeat: { every: "day", on: ["thu"] } }, /with every week/],
    [{ repeat: { every: "day", until: "2099-02-01", times: 3 } }, /not both/],
    [{ repeat: { every: "day", until: "2098-02-01" } }, /must be later/],
  ])
    assert.throws(() => prepare({ ...days, ...change }), message)
})

test("a repeated run finds its event, and one the user deleted needs a click", async () => {
  const config = load()
  config.profiles[0].grants[1].silent = true
  save(config)
  const { id } = await added()
  const checks = []
  const check = (status) => async (raw) => {
    checks.push(JSON.parse(raw))
    return reply(status)
  }
  const again = await addEvent(file, event, undefined, never, check("present"))
  assert.equal(again.alreadyAdded, true)
  assert.equal(again.id, id)
  assert.equal(checks[0].action, "check")
  assert.deepEqual(checks[0].receipt, { seal: "first" })
  // The time makes it another event.
  let request
  const capture = async (raw) => {
    request = JSON.parse(raw)
    return reply("added")
  }
  await addEvent(file, { ...event, end: "2099-01-01T12:00:00+01:00" }, undefined, capture, never)
  assert.equal(request.silent, true)
  await addEvent(file, event, undefined, capture, check("missing"))
  assert.equal(request.silent, undefined)
})

test("an agent changes and removes only what it added itself", async () => {
  const { id } = await added()
  const requests = []
  const answers =
    (status) =>
    async (raw, { length } = requests) => {
      requests.push(JSON.parse(raw))
      return reply(status, { seal: length })
    }
  const moved = await changeEvent(
    file,
    { id, start: "2099-01-02T10:00:00+01:00", title: "Hygienist" },
    undefined,
    answers("changed"),
  )
  assert.equal(moved.end, "2099-01-02T11:00:00+01:00")
  const [request] = requests
  assert.equal(request.end - request.start, 3600000)
  assert.equal(request.title, "Hygienist")
  assert.ok(!("location" in request) && !("silent" in request))
  assert.deepEqual(
    listAdded(file).events.map((e) => [e.id, e.title, e.start]),
    [[id, "Hygienist", "2099-01-02T10:00:00+01:00"]],
  )
  await assert.rejects(changeEvent(file, { id }, undefined, never), /what to change/)
  await assert.rejects(
    changeEvent(file, { id, start: "2099-01-02" }, undefined, never),
    /both start/,
  )
  await assert.rejects(removeEvent(file, { id: "evt_other" }, undefined, never), {
    code: "unknown_event",
  })
  await assert.rejects(removeEvent(file, { id }, undefined, answers("cancelled")), {
    code: "declined",
  })
  await assert.rejects(removeEvent(file, { id }, undefined, answers("unknown")), {
    code: "not_changed",
  })
  // The newest receipt goes along.
  assert.deepEqual(requests.at(-1).receipt, { seal: 0 })

  const other = saveAgent(
    load(),
    "codex",
    [{ ...load().profiles[0].grants[1], id: "Theirs" }],
    true,
    "codex",
  )
  assert.deepEqual(listAdded(other).events, [])
  await assert.rejects(removeEvent(other, { id }, undefined, never), { code: "unknown_event" })

  await removeEvent(file, { id }, undefined, answers("removed"))
  // Recent changes stay visible, so the agent can say what it did.
  const [gone] = listAdded(file).events
  assert.equal(gone.removedBy, "you")
  assert.ok(gone.addedAt <= gone.changedAt && gone.changedAt <= gone.removedAt)
  await assert.rejects(removeEvent(file, { id }, undefined, never), { code: "event_missing" })
})

test("one date, later dates and the whole series can change", async () => {
  const { id } = await added({ repeat: { every: "week", times: 4 } })
  const requests = []
  const app =
    (extra = {}) =>
    async (raw) => {
      requests.push(JSON.parse(raw))
      const status = requests.at(-1).action === "remove" ? "removed" : "changed"
      return JSON.stringify({ v: 1, status, receipt: { seal: "s" }, ...extra })
    }
  const change = (input, extra) => changeEvent(file, { id, ...input }, undefined, app(extra))
  const remove = (input, extra) => removeEvent(file, { id, ...input }, undefined, app(extra))

  await remove({ date: "2099-01-08" })
  await change({ date: "2099-01-15", start: "2099-01-16T09:00:00+01:00" })
  assert.equal(requests.at(-1).date, "2099-01-15")
  assert.equal(requests.at(-1).end - requests.at(-1).start, 3600000)
  await change(
    { date: "2099-01-22", later: true, start: "2099-01-22T12:00:00+01:00" },
    { parts: [{ seal: "part" }] },
  )
  const [listed] = listAdded(file).events
  assert.equal(listed.removedBy, undefined)
  assert.deepEqual(listed.changedDates, [
    { date: "2099-01-08", removed: true },
    { date: "2099-01-15", start: "2099-01-16T09:00:00+01:00", end: "2099-01-16T10:00:00+01:00" },
    {
      date: "2099-01-22",
      later: true,
      start: "2099-01-22T12:00:00+01:00",
      end: "2099-01-22T13:00:00+01:00",
    },
  ])
  // Both parts of a split series go along from then on.
  await change({ title: "Gym" })
  assert.deepEqual(requests.at(-1).parts, [{ seal: "part" }])

  await assert.rejects(change({ start: "2099-01-08T10:00:00+01:00" }), /set date and later/)
  await assert.rejects(change({ later: true, title: "X" }), /Give the date/)
  await assert.rejects(change({ date: "2099-01-08", repeat: { every: "day" } }), /no pattern/)
  await assert.rejects(change({ date: "2099-01-08", end: event.end }), /new start too/)
  for (const [status, code] of [
    ["no_date", "no_date"],
    ["split", "split_series"],
  ])
    await assert.rejects(change({ title: "X" }, { status }), { code })

  await remove({ date: "2099-01-22", later: true })
  assert.deepEqual(listAdded(file).events[0].repeat, { every: "week", until: "2099-01-21" })
  // The last date takes the event with it.
  await remove({ date: "2099-01-01" }, { receipt: undefined, gone: true })
  assert.equal(listAdded(file).events[0].removedBy, "you")
  const single = (await added({ title: "Once" })).id
  await assert.rejects(removeEvent(file, { id: single, date: "2099-01-01" }, undefined, never), {
    message: /does not repeat/,
  })
})

test("a series that changed halfway stays under control and says so", async (t) => {
  const { id } = await added({ repeat: { every: "week" } })
  const parts = [{ seal: "second" }]
  const half = async (status) =>
    JSON.stringify({
      v: 1,
      status: status === "removed" ? status : "changed",
      receipt: { seal: "one" },
      parts,
      partial: true,
    })
  const input = { id, title: "Diving", date: "2099-01-08", later: true }
  const changed = await changeEvent(file, input, undefined, half)
  assert.match(changed.note, /did not update every date/)
  await removeEvent(file, { id, date: "2099-01-15" }, undefined, half.bind(null, "removed"))
  const log = t.mock.method(console, "log", () => {})
  t.mock.method(console, "error", () => {})
  await addedCommand(["added"], false, true)
  const lines = log.mock.calls.map((c) => c.arguments[0])
  assert.ok(lines.some((l) => /^  From .*8.*2099.*: now “Diving”$/.test(l)))
  assert.ok(lines.some((l) => /^  .*15.*2099.*: cancelled$/.test(l)))
  const gone = await removeEvent(file, { id }, undefined, half.bind(null, "removed"))
  assert.match(gone.note, /did not update every date/)
  assert.equal(
    await addedCommand(["added", "remove", id], false, true, half.bind(null, "removed")),
    4,
  )
  // What is left can still be removed.
  let request
  await removeEvent(file, { id }, undefined, async (raw) => {
    request = JSON.parse(raw)
    return reply("removed")
  })
  assert.deepEqual(request.parts, parts)
  await assert.rejects(removeEvent(file, { id }, undefined, never), /already removed/)
})

test("several events share one window, and the user can leave some out", async () => {
  const list = ["A", "B", "C"].map((title) => ({ ...event, title }))
  let request
  const result = await addEvents(file, { events: list }, undefined, async (raw) => {
    request = JSON.parse(raw)
    const results = [
      { added: true, receipt: { seal: "a" } },
      { added: false },
      { added: true, receipt: { seal: "c" } },
    ]
    return JSON.stringify({ v: 1, status: "added", results })
  })
  assert.deepEqual(
    request.events.map((e) => e.title),
    ["A", "B", "C"],
  )
  assert.deepEqual(
    result.events.map((e) => [e.title, e.added, "id" in e]),
    [
      ["A", true, true],
      ["B", false, false],
      ["C", true, true],
    ],
  )
  // A rerun offers only what is missing.
  await addEvents(
    file,
    { events: list },
    undefined,
    async (raw) => {
      request = JSON.parse(raw)
      return JSON.stringify({ v: 1, status: "added", results: [{ added: true, receipt: {} }] })
    },
    async () => reply("present"),
  )
  assert.deepEqual(
    request.events.map((e) => e.title),
    ["B"],
  )
  await assert.rejects(
    addEvents(file, { events: [event, { ...event, end: event.start }] }, undefined, never),
    /Event 2: .*later than the start.*Nothing was added/,
  )
  await assert.rejects(addEvents(file, { events: [event, event] }, undefined, never), /same event/)
})

test("several silent events count one by one", async () => {
  const config = load()
  config.profiles[0].grants[1].silent = true
  save(config)
  const asked = []
  const add = (titles) =>
    addEvents(
      file,
      { events: titles.map((title) => ({ ...event, title })) },
      undefined,
      async (raw) => {
        const { silent, limited, events } = JSON.parse(raw)
        asked.push([silent, limited])
        const results = events.map(() => ({ added: true, receipt: {} }))
        return JSON.stringify({ v: 1, status: "added", silent, results })
      },
    )
  assert.equal((await add([..."abcdef"])).approvedInWindow, false)
  const over = await add([..."ghijk"])
  assert.match(over.note, /at most 10 changes an hour/)
  assert.equal((await add([..."lmno"])).approvedInWindow, false)
  assert.deepEqual(asked, [
    [true, undefined],
    [undefined, true],
    [true, undefined],
  ])
})

test("time zones and monthly weekdays are checked before the window opens", () => {
  const call = {
    title: "Call",
    start: "2099-01-04T20:00:00-05:00",
    end: "2099-01-04T21:00:00-05:00",
    timeZone: "America/New_York",
  }
  // Already Monday in Amsterdam, but the pattern follows New York.
  const weekly = prepare({ ...call, repeat: { every: "week", on: ["sun"] } })
  assert.deepEqual([weekly.zone, weekly.repeats.on], ["America/New_York", [1]])
  assert.throws(() => prepare({ ...call, timeZone: "+05:00" }), /named time zone/)
  assert.throws(
    () => prepare({ ...call, start: "2099-01-04", end: "2099-01-04" }),
    /whole day has no time zone/,
  )
  const last = { every: "month", on: ["fri"], nth: "last" }
  const friday = { title: "Drinks", start: "2099-01-30", end: "2099-01-30" }
  assert.deepEqual(prepare({ ...friday, repeat: last }).repeats, {
    every: "month",
    on: [6],
    nth: -1,
  })
  for (const [change, message] of [
    [{ start: "2099-01-23", repeat: last }, /last fri of a month/],
    [{ repeat: { ...last, nth: "fourth" } }, /fourth fri/],
    [{ repeat: { ...last, every: "week" } }, /every month/],
    [{ repeat: { every: "month", on: ["fri"] } }, /every month/],
  ])
    assert.throws(() => prepare({ ...friday, ...change }), message)
})

test("changes count toward the limit, and without a history the window decides", async () => {
  const config = load()
  config.profiles[0].grants[1].silent = true
  save(config)
  const { id } = await added()
  const silent = []
  const change = async (raw) => {
    silent.push(JSON.parse(raw).silent === true)
    // A window the app opened anyway does not count toward the limit.
    return JSON.stringify({ v: 1, status: "changed", receipt: {}, silent: silent.length > 2 })
  }
  for (let n = 0; n < 13; n++)
    await changeEvent(file, { id, title: "Name " + n }, undefined, change)
  assert.deepEqual(silent, [...Array(12).fill(true), false])
  const history = join(HOME, ".whenkit", "added.json")
  writeFileSync(history, "broken", { mode: 0o600 })
  let request
  const result = await addEvent(file, { ...event, title: "New" }, undefined, async (raw) => {
    request = JSON.parse(raw)
    return reply("added")
  })
  assert.equal(request.silent, undefined)
  assert.equal(result.id, undefined)
  assert.equal(readFileSync(history, "utf8"), "broken")
})

test("the owner sees what was added and can remove it", async (t) => {
  t.mock.method(console, "error", () => {})
  const log = t.mock.method(console, "log", () => {})
  const { id } = await added()
  await assert.rejects(addedCommand(["added", "remove", id], false, false, never), {
    code: "interactive_required",
  })
  assert.equal(await addedCommand(["added", "remove", id], false, true, answer("cancelled")), 3)
  assert.match(console.error.mock.calls.at(-1).arguments[0], /^Kept Dentist/)
  let request
  await addedCommand(["added", "remove", id], false, true, async (raw) => {
    request = JSON.parse(raw)
    return reply("removed")
  })
  // No agent and no silent flag, so the app always asks.
  assert.deepEqual(request, { action: "remove", receipt: { seal: "first" } })
  await addedCommand(["added"], true, true)
  const { events } = JSON.parse(log.mock.calls.at(-1).arguments[0])
  assert.equal(events[0].removed, true)
  assert.deepEqual(
    events[0].log.map((l) => l.action),
    ["added", "removed"],
  )
  assert.ok(!("receipt" in events[0]))
  await addedCommand(["added"], false, true)
  assert.match(log.mock.calls.at(-3).arguments[0], new RegExp(id + ".*Dentist.*Removed"))
  assert.match(log.mock.calls.at(-2).arguments[0], /Added .* by claude$/)
  assert.match(log.mock.calls.at(-1).arguments[0], /Removed .* by you$/)
})

test("a moved event is found at both times, and an unsigned one needs a click", async () => {
  const { id } = await added()
  const start = "2099-01-01T14:00:00+01:00"
  await changeEvent(file, { id, start }, undefined, async () => reply("changed"))
  const present = async () => reply("present")
  // The same instants written in another offset.
  const moved = { ...event, start: "2099-01-01T13:00:00Z", end: "2099-01-01T14:00:00Z" }
  for (const input of [event, moved]) {
    const found = await addEvent(file, input, undefined, never, present)
    assert.deepEqual([found.id, found.start, found.alreadyAdded], [id, start, true])
  }
  let opened = 0
  const ask = async () => {
    opened++
    return reply("added")
  }
  await addEvent(file, event, undefined, ask, async () => reply("unknown"))
  assert.equal(opened, 1)
})
