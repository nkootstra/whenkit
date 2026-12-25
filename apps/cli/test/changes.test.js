import { test, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { calendarRef } from "@whenkit/core"

const root = mkdtempSync("/tmp/wk-changes-")
const HOME = join(root, "home")
process.env.HOME = HOME
after(() => rmSync(root, { recursive: true }))
const { apple, load, newOrExisting, save, saveAgent } = await import("../.test-dist/grants.js")
const { addEvent, askAgainToChange, forgetSilent, forgetUnshared, listAdded, setLimit } =
  await import("../.test-dist/events.js")
const { agentTools, changeAny, changesCommand, listChanges, undoChanges } =
  await import("../.test-dist/changes.js")
const { remember } = await import("../.test-dist/own.js")
const mac = process.platform === "darwin" && process.arch === "arm64"

const work = { source: "s", calendar: "work" }
const start = "2099-01-01T15:00:00+01:00"
const end = "2099-01-01T16:00:00+01:00"
let file
beforeEach(() => {
  rmSync(HOME, { recursive: true, force: true })
  mkdirSync(HOME)
  const config = newOrExisting()
  config.connections = [apple]
  const grant = (id, calendar, access) => ({
    id,
    alias: id,
    ref: calendarRef(apple, JSON.stringify({ ...work, calendar })),
    access,
    locations: false,
  })
  const grants = [
    grant("Work", "work", "agenda"),
    grant("Private", "private", "busy"),
    { ...grant("Mine", "mine", "busy"), write: true },
  ]
  file = saveAgent(config, "claude", grants, true, "claude-code")
})
const grants = () => load().profiles[0].grants
const read = (event = "e1", extra = {}) =>
  remember(grants(), JSON.stringify({ event, start: 1, print: "p" }), {
    calendarId: "Work",
    title: "Review",
    start,
    end,
    ...extra,
  })
const never = async () => assert.fail("app opened")
const reply = (status, extra) => async () => JSON.stringify({ v: 1, status, ...extra })
const changed = reply("changed", { undo: "sealed", silent: true })

test("an event the agent read can move, and the answer says from what to what", async () => {
  const id = read()
  assert.equal(read(), id)
  let request
  const moved = "2099-01-01T16:00:00+01:00"
  const result = await changeAny(file, { id, start: moved }, undefined, async (raw) => {
    request = JSON.parse(raw)
    return changed()
  })
  assert.match(request.agent, /^[a-f0-9]{32}$/)
  delete request.agent
  assert.deepEqual(request, {
    action: "change",
    own: { event: "e1", start: 1, print: "p", calendar: work },
    client: "Claude Code",
    start: Date.parse(moved),
    end: Date.parse(moved) + 3600000,
    // Whether this is allowed is up to the app.
    silent: true,
  })
  assert.match(result.undoId, /^chg_/)
  delete result.undoId
  assert.deepEqual(result, {
    changed: true,
    title: "Review",
    start: moved,
    end: "2099-01-01T17:00:00+01:00",
    was: { title: "Review", start, end },
    approvedInWindow: false,
  })
  // The old ID describes the event before the change.
  await assert.rejects(changeAny(file, { id, title: "X" }, undefined, never), {
    code: "unknown_event",
  })
})

test("whole days keep their last day when they move", async () => {
  const id = read("day", {
    start: undefined,
    end: undefined,
    startDate: "2099-01-01",
    endDate: "2099-01-03",
  })
  const result = await changeAny(file, { id, start: "2099-02-01" }, undefined, changed)
  assert.deepEqual([result.end, result.was.end], ["2099-02-02", "2099-01-02"])
})

test("requests that cannot be right never reach the app", async () => {
  const id = read()
  for (const [change, message] of [
    [{}, /what to change/],
    [{ date: "2099-01-01", title: "X" }, /one date/],
    [{ repeat: { every: "week" } }, /Use later/],
    [{ end: start }, /later than the start/],
  ])
    await assert.rejects(changeAny(file, { id, ...change }, undefined, never), message)
  await assert.rejects(changeAny(file, { id: "own_nope", title: "X" }, undefined, never), {
    code: "unknown_event",
  })
  // Without titles, the window would show the agent's owner more than the agent ever saw.
  const config = load()
  config.profiles[0].grants[0].access = "busy"
  save(config)
  await assert.rejects(changeAny(file, { id, title: "X" }, undefined, never), {
    code: "unknown_event",
  })
  save({ ...load(), paused: true })
  await assert.rejects(changeAny(file, { id, title: "X" }, undefined, never), { code: "paused" })
})

test("a refusal by the app says what the agent can do", async () => {
  for (const [status, code] of [
    ["cancelled", "declined"],
    ["stale", "event_changed"],
    ["guests", "has_guests"],
    ["failed", "not_changed"],
  ])
    await assert.rejects(changeAny(file, { id: read(), title: "X" }, undefined, reply(status)), {
      code,
    })
  assert.deepEqual(listChanges(file).changes, [])
})

test("always allowing is visible in setup and ends there", async (t) => {
  t.mock.method(console, "error", () => {})
  await changeAny(file, { id: read(), title: "X" }, undefined, reply("changed", { always: true }))
  assert.deepEqual(
    grants().map((g) => g.edits),
    [true, undefined, undefined],
  )
  const asked = []
  const forget = async (raw) => {
    asked.push(JSON.parse(raw).changing)
    return JSON.stringify({ v: 1, status: "removed" })
  }
  const profile = load().profiles[0]
  await forgetUnshared(profile.grants, profile, forget)
  assert.equal(asked.length, 0)
  await forgetUnshared(profile.grants, { ...profile, grants: profile.grants.slice(1) }, forget)
  await askAgainToChange("claude", forget)
  assert.deepEqual(asked, [[work], [work]])
  assert.ok(grants().every((g) => !g.edits))
})

test("undo takes the newest change first and stops when the user refuses", async () => {
  const ids = []
  for (const name of ["a", "b", "c"])
    ids.push(
      (
        await changeAny(
          file,
          { id: read(name), title: name },
          undefined,
          reply("changed", { undo: name }),
        )
      ).undoId,
    )
  const sent = []
  const { changes } = await undoChanges(file, { ids }, undefined, async (raw) => {
    const { undo, action, silent } = JSON.parse(raw)
    assert.deepEqual([action, silent], ["undo", true])
    sent.push(undo)
    return JSON.stringify({ v: 1, status: undo === "b" ? "cancelled" : "undone" })
  })
  assert.deepEqual(sent, ["c", "b"])
  assert.deepEqual(
    changes.map((c) => c.undone),
    [true, false, false],
  )
  await assert.rejects(undoChanges(file, { ids: [ids[2]] }, undefined, never), /already undone/)
  await assert.rejects(undoChanges(file, { ids: ["chg_no"] }, undefined, never), {
    code: "unknown_change",
  })
  const listed = listChanges(file).changes
  assert.deepEqual(
    listed.map((c) => [c.now.title, c.undone, c.undoId]),
    [
      ["c", true, undefined],
      ["b", false, ids[1]],
      ["a", false, ids[0]],
    ],
  )
})

test("undoing a change to an added event also restores what the list says", async () => {
  const event = { title: "Dentist", start, end }
  const { id } = await addEvent(file, event, undefined, reply("added", { receipt: { n: 1 } }))
  const first = await changeAny(
    file,
    { id, title: "One" },
    undefined,
    reply("changed", { undo: "1", receipt: { n: 2 } }),
  )
  const second = await changeAny(
    file,
    { id, title: "Two" },
    undefined,
    reply("changed", { undo: "2", receipt: { n: 3 } }),
  )
  await assert.rejects(
    undoChanges(file, { ids: [first.undoId] }, undefined, never),
    /later changes to this event first/,
  )
  const order = []
  await undoChanges(file, { ids: [first.undoId, second.undoId] }, undefined, async (raw) => {
    order.push(JSON.parse(raw).undo)
    return JSON.stringify({ v: 1, status: "undone", receipt: { n: 9 } })
  })
  assert.deepEqual(order, ["2", "1"])
  assert.equal(listAdded(file).events[0].title, "Dentist")
  const [entry] = JSON.parse(readFileSync(join(HOME, ".whenkit/added.json"), "utf8")).events
  assert.deepEqual(entry.receipt, { n: 9 })
})

test("one date of an added series shows its own times, not those of the first date", async () => {
  const swim = {
    title: "Swim",
    start: "2099-03-05T17:00:00+01:00",
    end: "2099-03-05T18:00:00+01:00",
  }
  const repeat = { every: "week", times: 8 }
  const { id } = await addEvent(
    file,
    { ...swim, repeat, timeZone: "Europe/Amsterdam" },
    undefined,
    reply("added", { receipt: {} }),
  )
  const change = (input, extra = { undo: "x" }) =>
    changeAny(file, { id, ...input }, undefined, reply("changed", { receipt: {}, ...extra }))
  const first = await change({ date: "2099-03-19", start: "2099-03-20T17:00:00+01:00" })
  assert.deepEqual(
    [first.start, first.end],
    ["2099-03-20T17:00:00+01:00", "2099-03-20T18:00:00+01:00"],
  )
  // After the clocks change, the usual time has another offset.
  const second = await change({ date: "2099-04-02", title: "Dive" })
  assert.equal(second.start, "2099-04-02T17:00:00+02:00")
  assert.deepEqual(
    listChanges(file).changes.map((c) => [c.was.title, c.was.start, c.now.title, c.now.start]),
    [
      ["Swim", "2099-04-02T17:00:00+02:00", "Dive", "2099-04-02T17:00:00+02:00"],
      ["Swim", "2099-03-19T17:00:00+01:00", "Swim", "2099-03-20T17:00:00+01:00"],
    ],
  )
  await change({ date: "2099-04-09", later: true, title: "Later" }, {})
  await assert.rejects(
    undoChanges(file, { ids: [second.undoId] }, undefined, never),
    /whole series changed after it/,
  )
})

test("lower access or a disconnected agent ends the approval", async (t) => {
  t.mock.method(console, "error", () => {})
  const config = load()
  const profile = config.profiles[0]
  profile.grants[0].edits = true
  const asked = []
  const forget = async (raw) => {
    asked.push(JSON.parse(raw))
    return JSON.stringify({ v: 1, status: "removed" })
  }
  const busy = { ...profile.grants[0], access: "busy" }
  await forgetUnshared(profile.grants, { ...profile, grants: [busy] }, forget)
  assert.deepEqual(asked[0].changing, [work])
  // Even if the settings no longer mention it.
  const bare = profile.grants.map(({ edits: _, ...g }) => g)
  await forgetSilent({ ...profile, grants: bare }, forget, true)
  assert.equal(asked[1]?.everything, mac ? true : undefined)
})

test("without a readable history nothing is changed silently", async () => {
  writeFileSync(join(HOME, ".whenkit/changes.json"), "broken", { mode: 0o600 })
  let request
  const result = await changeAny(file, { id: read(), title: "X" }, undefined, async (raw) => {
    request = JSON.parse(raw)
    return reply("changed", { undo: "x" })()
  })
  assert.equal(request.silent, undefined)
  // Promising an undo that nobody can find would be worse than none.
  assert.equal(result.undoId, undefined)
})

test("the owner can read the list and put a change back", async (t) => {
  // The previous test left this process without a history it trusts, which does not matter here.
  const log = t.mock.method(console, "log", () => {})
  t.mock.method(console, "error", () => {})
  await changesCommand(["changes"], false, true)
  assert.match(log.mock.calls[0].arguments[0], /No agent has changed/)
  const { undoId } = await changeAny(file, { id: read(), title: "New" }, undefined, changed)
  await changesCommand(["changes"], true, false)
  const [change] = JSON.parse(log.mock.calls.at(-1).arguments[0]).changes
  assert.deepEqual([change.id, change.asked, change.canUndo], [undoId, false, true])
  assert.ok(!("undo" in change))
  await assert.rejects(changesCommand(["changes", "undo", undoId], false, false, never), {
    code: "interactive_required",
  })
  let request
  const code = await changesCommand(["changes", "undo", undoId], false, true, async (raw) => {
    request = JSON.parse(raw)
    return reply("undone")()
  })
  // No agent, so the app always asks.
  assert.deepEqual([code, request], [0, { action: "undo", undo: "sealed" }])
  await changesCommand(["changes"], false, true)
  assert.match(log.mock.calls.at(-3).arguments[0], /New.*Put back/)
})

test("the hourly limit changes only after the window", async (t) => {
  t.mock.method(console, "error", () => {})
  let request
  const pick = async () => 0
  const ask = async (raw) => {
    request = JSON.parse(raw)
    return reply("approved")()
  }
  assert.equal(await setLimit("claude", pick, ask), true)
  assert.deepEqual([request.client, request.most], ["Claude Code", 0])
  await assert.rejects(setLimit("claude", pick, reply("cancelled")), { code: "cancelled" })
  assert.equal(await setLimit("claude", async () => undefined, never), false)
})

test("agents get the tools that fit what is shared", { skip: !mac }, () => {
  const tools = () => {
    const found = agentTools(file)
    return found && [found.own, found.adding]
  }
  assert.deepEqual(tools(), [true, true])
  const config = load()
  config.profiles[0].grants = grants().slice(0, 2)
  save(config)
  assert.deepEqual(tools(), [true, false])
  const busy = load()
  busy.profiles[0].grants = grants().slice(1)
  save(busy)
  assert.equal(tools(), undefined)
})
