import { coverage } from "./coverage.js"
import { test, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { calendarRef } from "@whenkit/core"

const root = mkdtempSync("/tmp/wk-recovery-")
const HOME = join(root, "home")
const dir = join(HOME, ".whenkit")
const file = join(dir, "grants.json")
process.env.HOME = HOME
after(() => rmSync(root, { recursive: true }))
const { load, newOrExisting, save, saveAgent } = await import("../.test-dist/grants.js")
const { directRead } = await import("../.test-dist/direct.js")
const { checkQuery } = await import("../.test-dist/mcp.js")
const { newCalendars, rememberCalendars } = await import("../.test-dist/seen.js")
const { returnedCalendars } = await import("../.test-dist/missing.js")
const { localZone } = await import("../.test-dist/zone.js")

const connection = { id: randomUUID(), provider: "ical", name: "Private name" }
let token
beforeEach(() => {
  rmSync(HOME, { recursive: true, force: true })
  mkdirSync(HOME)
  const config = newOrExisting()
  config.connections = [connection]
  const grant = { id: "cal", alias: "Calendar", access: "busy", locations: false }
  token = saveAgent(config, "codex", [{ ...grant, ref: calendarRef(connection, "feed") }], true)
})
const params = new URLSearchParams({ from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" })
const read = () => directRead(token, "busy", params)

test("an agent hears what the user has to do", async () => {
  await assert.rejects(read(), (error) => {
    assert.match(error.forAgent, /“Calendar”.*tell the user to run `npx whenkit@latest doctor`/)
    // The name its owner gave the subscription stays out of a Busy times grant.
    assert.doesNotMatch(error.forAgent, /Private name/)
    assert.match(error.message, /“Private name”/)
    return true
  })
  const scoped = spawnSync(
    process.execPath,
    ["dist/cli.js", "free", "--duration", "30m", "--json"],
    { env: { ...coverage, HOME, WHENKIT_TOKEN_FILE: token }, encoding: "utf8" },
  )
  assert.equal(JSON.parse(scoped.stderr).error.code, "subscription_unavailable")
  assert.match(scoped.stderr, /“Calendar”/)
  assert.doesNotMatch(scoped.stderr + scoped.stdout, /Private/)
  save({ ...load(), paused: true })
  await assert.rejects(read(), { code: "paused", forAgent: /npx whenkit@latest resume/ })
  save({ ...load(), profiles: [] })
  await assert.rejects(read(), { code: "invalid_credential", forAgent: /whenkit@latest setup/ })
})

test("a wrong question gets a specific answer", () => {
  const ask = (from, to, tz) => () =>
    checkQuery(new URLSearchParams({ from, to, ...(tz ? { tz } : {}) }))
  const [a, b] = ["2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z"]
  assert.doesNotThrow(ask(a, b, "Europe/Amsterdam"))
  assert.doesNotThrow(() => checkQuery(new URLSearchParams()))
  assert.throws(ask(a, "2026-03-02T00:00:00Z"), /at most 31 days/)
  assert.throws(ask(b, a), /end must be later/)
  assert.throws(ask(a, a), /end must be later/)
  for (const tz of ["Amsterdam", "+01:00", ""])
    assert.throws(() => checkQuery(new URLSearchParams({ from: a, to: b, tz })), /named time zone/)
})

test("unusable settings say why and never reach a read", async () => {
  chmodSync(dir, 0o755)
  await assert.rejects(read(), { code: "unsafe_permissions", suggestion: /^chmod/ })
  chmodSync(dir, 0o700)
  const good = readFileSync(file, "utf8")
  writeFileSync(file, JSON.stringify({ ...JSON.parse(good), version: 3 }))
  await assert.rejects(read(), { code: "newer_settings", suggestion: /whenkit@latest/ })
  for (const [bad, code, suggestion] of [
    ["{", "damaged_settings", /^mv/],
    [JSON.stringify({ ...JSON.parse(good), added: true }), "unreadable_settings", /@latest/],
    ["null", "unreadable_settings", /@latest/],
  ]) {
    writeFileSync(file, bad)
    await assert.rejects(read(), { code, suggestion })
    assert.equal(readFileSync(file, "utf8"), bad)
  }
})

test("a lock from a crash is cleared and a fresh one is respected", () => {
  const lock = join(dir, "write.lock")
  mkdirSync(lock)
  assert.throws(() => save(load()), { code: "settings_busy" })
  assert.ok(existsSync(lock))
  const old = new Date(Date.now() - 60_000)
  utimesSync(lock, old, old)
  const { revision } = load()
  save(load())
  assert.equal(load().revision, revision + 1)
  assert.ok(!existsSync(lock))
})

test("calendars added later are counted once the owner has chosen, and only then", () => {
  const config = load()
  const [profile] = config.profiles
  const calendar = (id) => ({ ref: calendarRef(connection, id), name: id })
  const shared = { ref: profile.grants[0].ref, name: "Shared" }
  const before = [shared, calendar("off")]
  // A profile from an older version starts counting from its first read.
  assert.deepEqual(newCalendars(config, profile, before), [])
  assert.deepEqual(newCalendars(config, profile, before), [])
  const now = [...before, calendar("new")]
  assert.deepEqual(
    newCalendars(config, profile, now).map((c) => c.name),
    ["new"],
  )
  // Only digests, so the file reveals no names. A digest can spell "feed", so match the whole file.
  const stored = readFileSync(join(dir, "seen.json"), "utf8")
  assert.match(stored, /^\{"[0-9a-f]{16}":\["[0-9a-f]{16}","[0-9a-f]{16}"\]\}\s*$/)
  rememberCalendars(config, profile, now)
  assert.deepEqual(newCalendars(config, profile, now), [])
  writeFileSync(join(dir, "seen.json"), "broken")
  assert.deepEqual(newCalendars(config, profile, now), [])
})

test("a calendar that came back is suggested only when its name fits exactly one", () => {
  const grant = (alias, ref) => ({ id: alias, alias, ref, access: "busy", locations: false })
  const item = (name, ref, account = "Apple Calendar / Google") => ({ name, ref, account })
  const found = (items, grants) =>
    [...returnedCalendars(items, grants)].map(([g, c]) => [g.alias, c.ref])
  assert.deepEqual(found([item("Work", "new")], [grant("Work", "old")]), [["Work", "new"]])
  assert.deepEqual(found([item("Work", "new")], [grant("Work (Google)", "old")]), [
    ["Work (Google)", "new"],
  ])
  assert.deepEqual(found([item("Work", "a"), item("Work", "b")], [grant("Work", "old")]), [])
  assert.deepEqual(
    found([item("Work", "new")], [grant("Work", "old"), grant("Work (Google)", "older")]),
    [],
  )
  // "Calendar" is also the neutral name for Busy times, so it proves nothing.
  assert.deepEqual(found([item("Calendar", "new")], [grant("Calendar", "old")]), [])
  assert.deepEqual(found([item("Work", "same")], [grant("Work", "same")]), [])
})

test("the time zone follows the computer, not the day of setup", (t) => {
  const { TZ } = process.env
  t.after(() => (TZ === undefined ? delete process.env.TZ : (process.env.TZ = TZ)))
  delete process.env.TZ
  const link = (target) => {
    const path = join(root, randomUUID())
    symlinkSync(target, path)
    return path
  }
  assert.equal(localZone(link("/var/db/timezone/zoneinfo/Asia/Tokyo")), "Asia/Tokyo")
  assert.equal(localZone(link("../usr/share/zoneinfo/America/New_York")), "America/New_York")
  const fallback = Intl.DateTimeFormat().resolvedOptions().timeZone
  assert.equal(localZone(link("/usr/share/zoneinfo/Not/AZone")), fallback)
  assert.equal(localZone(join(root, "nothing")), fallback)
  process.env.TZ = "Europe/Lisbon"
  assert.equal(localZone(link("/usr/share/zoneinfo/Asia/Tokyo")), "Europe/Lisbon")
})

test("doctor explains unusable settings instead of failing the same way", () => {
  writeFileSync(file, "{")
  const r = spawnSync(process.execPath, ["dist/cli.js", "doctor"], {
    env: { ...coverage, HOME },
    encoding: "utf8",
  })
  assert.equal(r.status, 4)
  assert.match(r.stderr, /settings are damaged.*\nTry mv ~\/\.whenkit/)
})
