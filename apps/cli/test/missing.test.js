import { coverage } from "./coverage.js"
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { calendarRef } from "@whenkit/core"

const HOME = mkdtempSync("/tmp/wk-missing-")
process.env.HOME = HOME
test.after(() => rmSync(HOME, { recursive: true }))
const { save, saveAgent, newOrExisting, load } = await import("../.test-dist/grants.js")
const { directRead } = await import("../.test-dist/direct.js")
const { changeAccess } = await import("../.test-dist/onboarding.js")

const connection = { id: randomUUID(), provider: "ical", name: "Team" }
const grant = (id, ref) => ({
  id,
  ref: calendarRef(connection, ref),
  alias: id,
  access: "busy",
  locations: false,
})
const config = newOrExisting()
config.connections = [connection]
const file = saveAgent(
  config,
  "codex",
  [grant("Team", "feed"), grant("Home", "gone")],
  true,
  "codex",
)
const personal = load()
personal.profiles.push({
  label: "personal",
  digest: "a".repeat(64),
  grants: [grant("Home", "gone")],
})
save(personal)
const window = { from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" }
const read = (from, calendars) =>
  directRead(from, "busy", new URLSearchParams({ ...window, ...(calendars ? { calendars } : {}) }))

test("a failed read names only the shared calendar that is gone", async () => {
  await assert.rejects(read(undefined), (error) => {
    assert.equal(error.code, "calendar_missing")
    assert.equal(error.exit, 4)
    assert.equal(error.suggestion, "whenkit agent edit personal")
    assert.match(error.message, /“Home”.*Availability unknown/)
    return true
  })
  // Agents only see the message, so it carries the command.
  await assert.rejects(read(file), (error) => {
    assert.match(error.forAgent, /“Home”.*Tell the user.*npx whenkit@latest agent edit codex/s)
    assert.doesNotMatch(error.forAgent, /Team/)
    return true
  })
})
test("a read without the missing calendar does not blame it", async () => {
  // The feed has no saved link, so this read fails for another reason.
  await assert.rejects(read(file, "Team"), (error) => {
    assert.equal(error.code, "subscription_unavailable")
    assert.equal(error.suggestion, "whenkit connect ical Team")
    assert.doesNotMatch(error.message + error.forAgent, /Home/)
    return true
  })
})
test("doctor reports missing calendars for each profile", () => {
  const run = (...args) =>
    spawnSync(process.execPath, ["dist/cli.js", "doctor", ...args], {
      env: { ...coverage, HOME },
      encoding: "utf8",
    })
  const json = run("--json")
  assert.equal(json.status, 4)
  const result = JSON.parse(json.stdout)
  assert.equal(result.healthy, false)
  assert.deepEqual(result.missing, [
    { profile: "codex", calendars: ["Home"] },
    { profile: "personal", calendars: ["Home"] },
  ])
  assert.match(run().stderr, /Cannot find “Home”, so reads for codex fail\.\n.*agent edit codex/)
})
test("saving access again drops the missing calendar and keeps the others", async () => {
  await changeAccess("codex", async (prompt) => {
    assert.deepEqual(prompt.current, ["busy"])
    return [{ index: 0, access: "busy" }]
  })
  const { grants } = load().profiles.find((p) => p.label === "codex")
  assert.deepEqual(
    grants.map((g) => g.id),
    ["Team"],
  )
})
