import { coverage } from "./coverage.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
  chmodSync,
} from "node:fs"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
const HOME = mkdtempSync("/tmp/wk-agent-")
process.env.HOME = HOME
const run = (args, env = {}) =>
  spawnSync(process.execPath, ["dist/cli.js", ...args, "--json"], {
    env: { ...coverage, HOME, ...env },
    encoding: "utf8",
    timeout: 6000,
  })
test.after(() => rmSync(HOME, { recursive: true }))
test("an agent can plan without reading calendars, prompting or writing files", () => {
  for (const args of [
    ["status"],
    ["doctor"],
    ["setup", "--dry-run"],
    ["capabilities"],
    ["mcp", "install", "planner", "--dry-run"],
  ]) {
    const r = run(args)
    assert.equal(r.status, 0, r.stderr)
    const result = JSON.parse(r.stdout)
    assert.ok(result)
    if (args[0] === "status") assert.equal(result.connected, false)
    if (args[0] === "mcp") assert.equal(result.access, "busy")
  }
  assert.deepEqual(readdirSync(HOME), [])
  for (const args of [
    ["discover"],
    ["agent", "add", "planner", "--access", "travel"],
    ["mcp", "install", "personal", "--dry-run"],
    ["mcp", "install", "planner", "--access", "write", "--dry-run"],
    ["mcp", "install", "planner", "--request", "--dry-run"],
  ]) {
    const r = run(args)
    assert.notEqual(r.status, 0)
    assert.equal(r.stdout, "")
    assert.ok(JSON.parse(r.stderr).error.code)
  }
  assert.deepEqual(readdirSync(HOME), [])
})
test("consent binds one exact calendar and grant, no secrets enter MCP configuration", async () => {
  const { requestAccess } = await import("../.test-dist/onboarding.js")
  const { save, newOrExisting, load } = await import("../.test-dist/grants.js")
  const config = newOrExisting()
  const id = randomUUID()
  config.connections = [{ provider: "ical", id, name: "Private calendar" }]
  save(config)
  const args = ["mcp", "install", "planner", "--request", "--access", "travel", "--alias", "Trips"]
  await assert.rejects(
    requestAccess(args, async () => null),
    { code: "cancelled" },
  )
  assert.equal(load().profiles.length, 0)
  await assert.rejects(
    requestAccess(args, async ({ access }) => {
      save(load())
      return [{ index: 0, access }]
    }),
    { code: "configuration_changed" },
  )
  assert.equal(load().profiles.length, 0)
  const discovered = await requestAccess(["discover", "--request"], async () => [{ index: 0 }])
  const key = discovered.calendars[0].id
  assert.doesNotMatch(JSON.stringify(discovered), new RegExp(id))
  await assert.rejects(
    requestAccess([...args, "--calendar", "src_" + "0".repeat(64)], async () => assert.fail()),
    { code: "unknown_calendar" },
  )
  const result = await requestAccess([...args, "--calendar", key], async (prompt) => {
    assert.equal(prompt.name, "planner")
    assert.equal(prompt.alias, "Trips")
    assert.equal(prompt.access, "locations")
    assert.deepEqual(prompt.calendars, ["Private calendar"])
    return [{ index: 0, access: prompt.access }]
  })
  const env = result.mcpServers.whenkit.env
  const file = env.WHENKIT_TOKEN_FILE
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const token = readFileSync(file, "utf8")
  assert.equal(token.length, 43)
  assert.ok(!JSON.stringify(result).includes(token))
  assert.doesNotMatch(JSON.stringify(result), /Private calendar|digest/)
  await assert.rejects(
    requestAccess(args, async () => assert.fail()),
    { code: "profile_exists" },
  )
  const r = run(["discover"], env)
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(JSON.parse(r.stdout).calendars, [
    { id: result.calendars[0].id, alias: "Trips", access: "locations", locations: true },
  ])
  assert.equal(run(["connections"], env).status, 3)
  assert.equal(run(["status"], { ...env, WHENKIT_TOKEN: "bad" }).status, 3)
  const mcp = new Client({ name: "test", version: "1" })
  const server = result.mcpServers.whenkit
  await mcp.connect(
    new StdioClientTransport({ ...server, env: { ...coverage, ...server.env, HOME } }),
  )
  try {
    const reply = await mcp.callTool({ name: "list_calendars", arguments: {} })
    assert.deepEqual(reply.structuredContent, JSON.parse(r.stdout))
    save({ ...load(), paused: true })
    assert.equal((await mcp.callTool({ name: "list_calendars", arguments: {} })).isError, true)
    save({ ...load(), paused: false })
  } finally {
    await mcp.close()
  }
  chmodSync(file, 0o644)
  assert.equal(run(["calendars"], env).status, 3)
  chmodSync(file, 0o600)
  save({ ...load(), paused: true })
  assert.equal(run(["calendars"], env).status, 3)
  save({ ...load(), paused: false, profiles: [] })
  assert.equal(run(["calendars"], env).status, 3)
})

test("chat choices map to explicit access flags and Off skips enrollment", () => {
  const { access, accessQuestion } = JSON.parse(run(["capabilities"]).stdout)
  assert.ok(accessQuestion?.title)
  assert.deepEqual(
    accessQuestion.options.map((o) => o.access),
    [...access, null],
  )
  assert.match(accessQuestion.options[2].label, /locations and coordinates/)
  assert.equal(accessQuestion.options[3].access, "everything")
  assert.match(accessQuestion.options[3].label, /invitees.*emails.*meeting links.*notes/)
  assert.match(accessQuestion.options[4].label, /Off/)
  for (const mode of access) {
    const preview = run(["mcp", "install", "assistant", "--dry-run", "--access", mode])
    assert.equal(JSON.parse(preview.stdout).access, mode)
  }
  for (const [former, mode] of [
    ["agenda", "titles"],
    ["travel", "locations"],
    ["details", "everything"],
  ]) {
    const preview = run(["mcp", "install", "assistant", "--dry-run", "--access", former])
    assert.equal(JSON.parse(preview.stdout).access, mode)
  }
  assert.equal(run(["mcp", "install", "assistant", "--dry-run", "--access", "off"]).status, 2)
})

test("failed enrollment leaves no credential or profile when another writer holds the lock", async (t) => {
  const { requestAccess } = await import("../.test-dist/onboarding.js")
  const { newOrExisting, save } = await import("../.test-dist/grants.js")
  const dir = join(HOME, ".whenkit")
  const config = newOrExisting()
  config.connections = [{ provider: "ical", id: randomUUID(), name: "Work" }]
  save(config)
  const lock = join(dir, "write.lock")
  mkdirSync(lock)
  t.after(() => rmSync(lock, { recursive: true }))
  const before = readFileSync(join(dir, "grants.json"))
  const files = readdirSync(dir)
  await assert.rejects(
    requestAccess(["mcp", "install", "blocked", "--request"], async ({ access }) => [
      { index: 0, access },
    ]),
    { code: "settings_busy" },
  )
  assert.deepEqual(readdirSync(dir), files)
  assert.deepEqual(readFileSync(join(dir, "grants.json")), before)
})

test("an invalid grants file blocks setup without disclosing or replacing its contents", (t) => {
  const home = mkdtempSync("/tmp/wk-broken-")
  t.after(() => rmSync(home, { recursive: true }))
  const dir = join(home, ".whenkit")
  mkdirSync(dir, { mode: 0o700 })
  const file = join(dir, "grants.json")
  const contents = '{"private":"sensitive-calendar",'
  writeFileSync(file, contents, { mode: 0o600 })
  const result = run(["mcp", "install", "planner", "--request"], { HOME: home })
  assert.equal(result.status, 4)
  assert.equal(result.stdout, "")
  assert.equal(JSON.parse(result.stderr).error.code, "damaged_settings")
  assert.doesNotMatch(result.stderr, /sensitive-calendar/)
  assert.equal(readFileSync(file, "utf8"), contents)
  assert.deepEqual(readdirSync(dir), ["grants.json"])
})

test("requesting details requires approval and returns the precise grant", async () => {
  const { requestAccess } = await import("../.test-dist/onboarding.js")
  const { newOrExisting, save } = await import("../.test-dist/grants.js")
  const config = newOrExisting()
  config.connections = [{ provider: "ical", id: randomUUID(), name: "Invitations" }]
  save(config)
  const args = ["mcp", "install", "briefing", "--request", "--access", "details"]
  await assert.rejects(
    requestAccess(args, async () => null),
    { code: "cancelled" },
  )
  const result = await requestAccess(args, async (prompt) => {
    assert.equal(prompt.access, "everything")
    return [{ index: 0, access: prompt.access }]
  })
  assert.equal(result.calendars[0].details, true)
  const response = run(["calendars"], result.mcpServers.whenkit.env)
  assert.deepEqual(JSON.parse(response.stdout).calendars, result.calendars)
})

test("empty credential variables never grant owner access", () => {
  for (const env of [{ WHENKIT_TOKEN: "" }, { WHENKIT_TOKEN_FILE: "" }]) {
    const result = run(["setup", "--dry-run"], env)
    assert.equal(result.status, 3)
    assert.equal(JSON.parse(result.stderr).error.code, "owner_only")
  }
  const both = run(["status"], { WHENKIT_TOKEN: "", WHENKIT_TOKEN_FILE: "" })
  assert.equal(both.status, 3)
  assert.equal(JSON.parse(both.stderr).error.code, "credential_conflict")
})
