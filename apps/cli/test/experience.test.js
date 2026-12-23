import pkg from "../package.json" with { type: "json" }
import { coverage } from "./coverage.js"
import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
let HOME
test.beforeEach(() => {
  HOME = mkdtempSync("/tmp/wk-cli-")
})
const run = (...args) =>
  spawnSync(process.execPath, ["dist/cli.js", ...args], {
    env: { ...coverage, HOME },
    encoding: "utf8",
    timeout: 5000,
  })
test.afterEach(() => rmSync(HOME, { recursive: true }))
test("offline help takes precedence over prompts and validation", () => {
  for (const args of [
    ["--help"],
    ["-h"],
    ["setup", "--help"],
    ["connect", "ical", "--help"],
    ["free", "-h"],
    ["help", "agent", "revoke"],
  ]) {
    const result = run(...args)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /whenkit /)
    assert.equal(result.stderr, "")
  }
  assert.equal(run("--version").stdout.trim(), pkg.version)
  assert.match(JSON.parse(run("free", "--help", "--json").stdout).usage, /--duration/)
  assert.deepEqual(readdirSync(HOME), [])
})
test("the demo shows titles to the owner only and touches no files", () => {
  const { status, stdout, stderr } = run("demo")
  assert.equal(status, 0, stderr)
  const [, mine, agent, answer] = stdout.split("\n\n")
  assert.match(mine, /13:30–14:15 {2}Dentist/)
  assert.deepEqual(agent.split("\n").slice(1), [
    "  09:30–10:00  Busy",
    "  11:00–12:30  Busy",
    "  13:30–14:15  Busy",
    "  15:00–16:00  Busy",
  ])
  assert.deepEqual(answer.split("\n").slice(1), [
    "  12:30–13:30  Free",
    "  14:15–15:00  Free",
    "  16:00–18:00  Free",
  ])
  assert.deepEqual(readdirSync(HOME), [])
  assert.equal(run("demo", "--json").status, 2)
})
test("the MCP Registry entry matches the package", () => {
  const server = JSON.parse(readFileSync("../../server.json", "utf8"))
  assert.equal(server.name, pkg.mcpName)
  assert.equal(server.version, pkg.version)
  assert.equal(server.packages[0].version, pkg.version)
  assert.ok(server.description.length <= 100)
})
test("errors lead to recovery and leave machine stdout empty", () => {
  const r = run("free", "--json")
  assert.equal(r.status, 2)
  assert.equal(r.stdout, "")
  assert.equal(JSON.parse(r.stderr).error.code, "missing_duration")
  assert.match(run("todai").stderr, /whenkit today/)
  assert.match(run("busy", "--between", "17:00-09:00").stderr, /09:00-17:00/)
  assert.match(run("connections").stdout, /whenkit setup/)
  assert.match(run("today").stderr, /WHENKIT_TOKEN/)
})
function writeProfiles() {
  const dir = join(HOME, ".whenkit")
  mkdirSync(dir, { mode: 0o700 })
  const grant = {
    id: "cal_1",
    ref: "secretRef",
    alias: "Office",
    access: "agenda",
    locations: true,
  }
  const profiles = ["personal", "planning"].map((label, i) => ({
    label,
    grants: [grant],
    digest: String(i).repeat(64),
  }))
  writeFileSync(
    join(dir, "grants.json"),
    JSON.stringify({ version: 1, revision: 1, paused: false, tz: "UTC", profiles }),
    { mode: 0o600 },
  )
}
test("profile inspection excludes private references and credentials, scripts cannot inherit personal grants", () => {
  writeProfiles()
  const inspect = run("agent", "inspect", "planning", "--json")
  assert.equal(inspect.status, 0, inspect.stderr)
  assert.equal(JSON.parse(inspect.stdout).grants[0].alias, "Office")
  assert.doesNotMatch(inspect.stdout, /secretRef|digest|11111111/)
  assert.match(run("agent", "list").stdout, /planning/)
  assert.equal(run("calendars").status, 3)
  assert.equal(run("agent", "revoke", "planning", "--json").status, 2)
  assert.match(run("agent", "list").stdout, /planning/)
})
test("an explicit token cannot inspect owner metadata", () => {
  for (const args of [["agent", "inspect", "personal"], ["connections"]]) {
    const r = spawnSync(process.execPath, ["dist/cli.js", ...args, "--json"], {
      encoding: "utf8",
      env: { ...coverage, HOME, WHENKIT_TOKEN: "invalid" },
    })
    assert.equal(r.status, 3)
    assert.equal(r.stdout, "")
    assert.equal(JSON.parse(r.stderr).error.code, "owner_only")
  }
})
test("interactive personal reads validate input first and never fall back from an invalid token", () => {
  writeProfiles()
  const script = `
import os,pty,subprocess,sys
master,slave=pty.openpty()
try:
 result=subprocess.run([sys.argv[1],"dist/cli.js",*sys.argv[2:]],stdin=slave,stdout=slave,stderr=slave,timeout=5)
 print(os.read(master,4096).decode())
 sys.exit(result.returncode)
finally:
 os.close(slave)
 os.close(master)
`
  const tty = (args, env = {}) =>
    spawnSync("python3", ["-c", script, process.execPath, ...args], {
      env: { ...coverage, PATH: process.env.PATH, HOME, ...env },
      encoding: "utf8",
      timeout: 8000,
    })
  const personal = tty(["calendars"])
  assert.equal(personal.status, 0, personal.stderr)
  assert.match(personal.stdout, /Office/)
  const denied = tty(["calendars"], { WHENKIT_TOKEN: "invalid" })
  assert.equal(denied.status, 3)
  assert.doesNotMatch(denied.stdout, /Office/)
  const fresh = mkdtempSync("/tmp/wk-empty-")
  try {
    const error = tty(["free", "--json"], { HOME: fresh })
    assert.equal(error.status, 2)
    assert.equal(JSON.parse(error.stdout).error.code, "missing_duration")
  } finally {
    rmSync(fresh, { recursive: true })
  }
})

test("duplicate read options cannot silently replace an earlier value", () => {
  for (const args of [
    ["free", "--duration", "1h", "--duration=30m"],
    ["today", "--calendars", "a", "--calendars", "b"],
  ]) {
    const r = run(...args, "--json")
    assert.equal(r.status, 2)
    assert.equal(JSON.parse(r.stderr).error.code, "invalid_arguments")
  }
})

test("agents can request JSON before the command or after its options", () => {
  for (const args of [
    [],
    ["status"],
    ["setup", "--dry-run"],
    ["mcp", "install", "planner", "--dry-run"],
  ]) {
    const first = run("--json", ...args)
    assert.equal(first.status, 0, first.stderr)
    assert.deepEqual(
      JSON.parse(first.stdout),
      JSON.parse(run(...(args.length ? args : ["help"]), "--json").stdout),
    )
  }
  assert.deepEqual(readdirSync(HOME), [])
})

test("fixed UTC offsets are rejected before asking for calendar access", () => {
  const result = run("today", "--tz", "+02:00", "--json")
  assert.equal(result.status, 2, result.stderr)
  assert.equal(JSON.parse(result.stderr).error.code, "invalid_timezone")
  assert.deepEqual(readdirSync(HOME), [])
})

test("read help shows only the flags accepted by each command", () => {
  const dates = "[--tz ZONE] [--calendars ID,ID] [--json]"
  const hours = "[--tomorrow] [--between HH:MM-HH:MM] " + dates
  for (const [command, options] of Object.entries({
    calendars: "[--json]",
    today: dates,
    tomorrow: dates,
    next: dates,
    week: dates,
    busy: hours,
    free: "--duration TIME [--buffer TIME] " + hours,
  })) {
    const { usage } = JSON.parse(run("help", command, "--json").stdout)
    assert.equal(usage, "whenkit " + command + " " + options)
  }
  for (const args of [
    ["calendars", "--tz", "UTC"],
    ["today", "--tomorrow"],
    ["week", "--between", "08:00-17:00"],
    ["busy", "--duration", "1h"],
    ["next", "--buffer", "10m"],
  ]) {
    const result = run(...args, "--json")
    assert.equal(result.status, 2)
    assert.equal(JSON.parse(result.stderr).error.code, "invalid_arguments")
  }
})

test("client credentials block all owner command groups before setup", () => {
  for (const command of [
    "setup",
    "agent",
    "connections",
    "connect",
    "disconnect",
    "auth",
    "probe",
    "pause",
    "resume",
    "serve",
    "mcp install",
  ]) {
    const result = spawnSync(process.execPath, ["dist/cli.js", ...command.split(" "), "--json"], {
      env: { ...coverage, HOME, WHENKIT_TOKEN_FILE: "missing" },
      encoding: "utf8",
      timeout: 5000,
    })
    assert.equal(result.status, 3, command)
    assert.equal(JSON.parse(result.stderr).error.code, "owner_only", command)
  }
  assert.deepEqual(readdirSync(HOME), [])
})

test("JSON between command and action works like trailing JSON", () => {
  for (const [command, ...args] of [
    ["agent", "list"],
    ["mcp", "install", "planner", "--dry-run"],
    ["agent", "add", "planner", "--dry-run"],
  ]) {
    const result = run(command, "--json", ...args)
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout), JSON.parse(run(command, ...args, "--json").stdout))
  }
  assert.deepEqual(readdirSync(HOME), [])
})

test("repeated JSON flags are rejected before setup or profile access", () => {
  for (const args of [
    ["status", "--json", "--json"],
    ["--json", "setup", "--dry-run", "--json"],
    ["agent", "--json", "list", "--json"],
  ]) {
    const result = run(...args)
    assert.equal(result.status, 2, args.join(" "))
    assert.equal(result.stdout, "")
    assert.equal(JSON.parse(result.stderr).error.code, "invalid_arguments")
  }
  assert.deepEqual(readdirSync(HOME), [])
})

test("explicit help rejects unknown topics without echoing private arguments", () => {
  for (const path of [
    ["agent", "unknown"],
    ["mcp", "install", "extra"],
    ["connect", "https://example.org/private"],
  ]) {
    const result = run("help", ...path, "--json")
    assert.equal(result.status, 2)
    assert.equal(result.stdout, "")
    assert.equal(JSON.parse(result.stderr).error.code, "unknown_command")
    assert.doesNotMatch(result.stderr, /example.org/)
  }
  const example = run("free", "--duration", "1h", "--help", "--json")
  assert.equal(example.status, 0)
  assert.match(JSON.parse(example.stdout).usage, /^whenkit free /)
})

test("offline discovery works without loading the calendar runtime", () => {
  for (const command of [["--version"], ["free", "--help"], ["capabilities", "--json"]]) {
    const result = spawnSync(
      process.execPath,
      ["--import", "./test/offline-imports.js", "dist/cli.js", ...command],
      { env: { ...coverage, HOME }, encoding: "utf8", timeout: 5000 },
    )
    assert.equal(result.status, 0, result.stderr)
    assert.ok(result.stdout.trim())
  }
  assert.deepEqual(readdirSync(HOME), [])
})
