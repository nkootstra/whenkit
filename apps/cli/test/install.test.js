import { coverage } from "./coverage.js"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { test, beforeEach, after } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { randomUUID } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { join } from "node:path"

const root = mkdtempSync("/tmp/wk-install-")
const HOME = join(root, "home")
const bin = join(root, "bin")
const claudeFile = join(HOME, ".claude.json")
const codexFile = join(HOME, "codex.json")
process.env.HOME = HOME
process.env.PATH = bin + ":" + process.env.PATH
delete process.env.CLAUDE_CONFIG_DIR
after(() => rmSync(root, { recursive: true }))

// Matches the observed CLIs: Claude refuses duplicates, Codex overwrites them.
const fake = (name) => `#!${process.execPath}
const fs = require("node:fs")
const args = process.argv.slice(2)
if (args[0] === "--version") process.exit(0)
if (process.env.FAKE_FAIL === args[1]) { console.error("broken"); process.exit(1) }
const claude = ${name === "claude"}
const file = claude ? ${JSON.stringify(claudeFile)} : ${JSON.stringify(codexFile)}
const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}
const servers = (all.mcpServers ??= {})
const save = () => fs.writeFileSync(file, JSON.stringify(all))
const miss = () => { console.error("Error: No MCP server named 'whenkit' found."); process.exit(1) }
if (args[1] === "get") {
  if (!servers.whenkit) miss()
  console.log(JSON.stringify({ name: "whenkit", transport: { type: "stdio", ...servers.whenkit } }))
} else if (args[1] === "remove") {
  if (!servers.whenkit) miss()
  delete servers.whenkit
  save()
} else if (args[1] === "add") {
  if (claude && servers.whenkit) process.exit(1)
  const split = args.indexOf("--")
  const [key, value] = args[split - 1].split("=")
  servers.whenkit = { command: args[split + 1], args: args.slice(split + 2), env: { [key]: value } }
  save()
}
`
const settings = { "claude-code": claudeFile, codex: codexFile }
const entry = (client) =>
  existsSync(settings[client])
    ? JSON.parse(readFileSync(settings[client], "utf8")).mcpServers?.whenkit
    : undefined
const request = (client) => ["mcp", "install", "planner", "--client", client, "--request"]
const { changeAccess, connectClient, requestAccess, describeAccess, listRows } =
  await import("../.test-dist/onboarding.js")
const { inspectProfiles } = await import("../.test-dist/profiles.js")
const { credentialPath, load, newOrExisting, removeProfile, save } =
  await import("../.test-dist/grants.js")
const { installedClients, removeFromClient, serverCommand } =
  await import("../.test-dist/clients.js")

beforeEach(() => {
  delete process.env.FAKE_FAIL
  rmSync(HOME, { recursive: true, force: true })
  rmSync(bin, { recursive: true, force: true })
  mkdirSync(HOME)
  mkdirSync(bin)
  for (const name of ["claude", "codex"])
    writeFileSync(join(bin, name), fake(name), { mode: 0o755 })
  const config = newOrExisting()
  config.connections = [{ provider: "ical", id: randomUUID(), name: "Work" }]
  save(config)
})

for (const client of ["claude-code", "codex"]) {
  test(client + " gets a working entry after approval and loses it on revoke", async () => {
    writeFileSync(settings[client], JSON.stringify({ theme: "dark", mcpServers: { other: {} } }))
    let prompt
    const result = await requestAccess(request(client), async (p) => {
      assert.equal(entry(client), undefined)
      prompt = p
      return [{ index: 0, access: p.access }]
    })
    assert.equal(prompt.client, client)
    assert.deepEqual(entry(client), result.mcpServers.whenkit)
    const check = spawnSync(process.execPath, ["dist/cli.js", "status", "--json"], {
      env: { ...coverage, HOME, ...entry(client).env },
      encoding: "utf8",
    })
    assert.equal(JSON.parse(check.stdout).authorized, true, check.stderr)
    assert.match(describeAccess(result), /agent revoke planner/)

    const [profile] = load().profiles
    assert.equal(profile.client, client)
    const file = credentialPath(profile.credential)
    removeProfile(load(), "planner")
    assert.equal(await removeFromClient(client, file), true)
    assert.deepEqual(JSON.parse(readFileSync(settings[client], "utf8")), {
      theme: "dark",
      mcpServers: { other: {} },
    })
  })

  test(client + " keeps an existing whenkit entry without prompting the owner", async () => {
    const before = JSON.stringify({ mcpServers: { whenkit: { command: "mine", env: {} } } })
    writeFileSync(settings[client], before)
    await assert.rejects(
      requestAccess(request(client), async () => assert.fail()),
      { code: "client_configured" },
    )
    assert.equal(readFileSync(settings[client], "utf8"), before)
    assert.equal(await removeFromClient(client, "/some/other.token"), false)
    assert.equal(readFileSync(settings[client], "utf8"), before)
  })

  test(client + " refusing the entry leaves no profile or credential", async () => {
    process.env.FAKE_FAIL = "add"
    const files = readdirSync(join(HOME, ".whenkit"))
    await assert.rejects(
      requestAccess(request(client), async ({ access }) => [{ index: 0, access }]),
      { code: "client_failed" },
    )
    assert.equal(load().profiles.length, 0)
    assert.deepEqual(readdirSync(join(HOME, ".whenkit")), files)
    assert.equal(entry(client), undefined)
  })

  test(client + " settings stay untouched when the owner declines", async () => {
    await assert.rejects(
      requestAccess(request(client), async () => null),
      { code: "cancelled" },
    )
    assert.equal(entry(client), undefined)
    assert.equal(load().profiles.length, 0)
  })
}

test("a missing client or unreadable settings stop the request before approval", async () => {
  process.env.FAKE_FAIL = "get"
  await assert.rejects(
    requestAccess(request("codex"), async () => assert.fail()),
    { code: "client_unreadable" },
  )
  writeFileSync(claudeFile, "{")
  await assert.rejects(
    requestAccess(request("claude-code"), async () => assert.fail()),
    { code: "client_unreadable" },
  )
  writeFileSync(join(bin, "codex"), "#!/bin/sh\nexit 127\n", { mode: 0o755 })
  await assert.rejects(
    requestAccess(request("codex"), async () => assert.fail()),
    { code: "client_unavailable" },
  )
})

test("client previews are readable and only mcp install accepts a client", () => {
  const run = (...args) =>
    spawnSync(process.execPath, ["dist/cli.js", ...args], {
      env: { ...coverage, HOME },
      encoding: "utf8",
    })
  const preview = run("mcp", "install", "planner", "--client", "codex", "--dry-run")
  assert.equal(preview.status, 0, preview.stderr)
  assert.match(preview.stdout, /Nothing was changed[^]*Codex/)
  const json = run("mcp", "install", "planner", "--client=codex", "--dry-run", "--json")
  assert.equal(JSON.parse(json.stdout).client, "codex")
  for (const args of [
    ["agent", "add", "planner", "--client", "codex", "--dry-run", "--json"],
    ["mcp", "install", "planner", "--client", "other", "--dry-run", "--json"],
    ["mcp", "install", "planner", "--dry-run"],
  ])
    assert.equal(run(...args).status, 2, args.join(" "))
  assert.equal(existsSync(codexFile), false)
})

test("entries created through npx do not depend on its cache", () => {
  const cached = serverCommand("/Users/me/.npm/_npx/0a1b/node_modules/whenkit/dist")
  assert.equal(cached.command, "npx")
  assert.match(cached.args.join(" "), /^-y whenkit@\d+\.\d+\.\d+ mcp$/)
  assert.deepEqual(serverCommand("/opt/whenkit/dist").args, ["/opt/whenkit/dist/cli.js", "mcp"])
})

test("one approval grants several calendars with separate access and private aliases", async () => {
  const config = load()
  for (const name of ["Family", "Health"])
    config.connections.push({ provider: "ical", id: randomUUID(), name })
  save(config)
  const args = [...request("codex"), "--alias", "Schedule"]
  for (const choices of [
    [],
    [{ index: 9, access: "busy" }],
    [{ index: 0 }],
    [
      { index: 0, access: "busy" },
      { index: 0, access: "details" },
    ],
  ])
    await assert.rejects(
      requestAccess(args, async () => choices),
      { code: "cancelled" },
    )
  assert.equal(load().profiles.length, 0)
  const result = await requestAccess(args, async (prompt) => {
    assert.deepEqual(prompt.calendars, ["Work", "Family", "Health"])
    return [
      { index: 0, access: "agenda" },
      { index: 2, access: "busy" },
    ]
  })
  assert.deepEqual(
    result.calendars.map((c) => [c.alias, c.access, c.locations]),
    [
      ["Schedule", "titles", false],
      ["Schedule 2", "busy", false],
    ],
  )
  assert.doesNotMatch(JSON.stringify(result), /Family|Health/)
  assert.equal(load().profiles[0].grants.length, 2)
  assert.equal(new Set(load().profiles[0].grants.map((g) => g.ref)).size, 2)
})

test("agent list reports each client connection and its calendars", async () => {
  await requestAccess(request("codex"), async ({ access }) => [{ index: 0, access }])
  const list = (...flags) =>
    spawnSync(process.execPath, ["dist/cli.js", "agent", "list", ...flags], {
      env: { ...coverage, HOME, PATH: process.env.PATH, FAKE_FAIL: process.env.FAKE_FAIL ?? "" },
      encoding: "utf8",
    }).stdout
  const status = () => JSON.parse(list("--json")).profiles[0].clientStatus
  assert.equal(status(), "connected")
  assert.match(list(), /planner.*Codex \(connected\)\n {2}Calendar.*Busy times/)
  const other = { mcpServers: { whenkit: { env: { WHENKIT_TOKEN_FILE: "/other" } } } }
  writeFileSync(codexFile, JSON.stringify(other))
  assert.equal(status(), "changed")
  rmSync(codexFile)
  assert.equal(status(), "missing")
  process.env.FAKE_FAIL = "get"
  assert.equal(status(), "unknown")
})

test("the owner can approve in a terminal where the native window is unavailable", () => {
  const script = `
import os,pty,select,subprocess,sys,time
master,slave=pty.openpty()
child=subprocess.Popen(sys.argv[1:],stdin=slave,stdout=slave,stderr=slave)
os.close(slave)
steps=[(b"Choose calendars for",b" \\r"),(b"Choose access",b"\\x1b[B\\r"),(b"Visible alias",b"Office\\r"),(b"Save these permissions?",b"y\\r")]
out=b"";seen=0;end=time.time()+15
while time.time()<end:
  if select.select([master],[],[],0.1)[0]:
    try: chunk=os.read(master,4096)
    except OSError: break
    if not chunk: break
    out+=chunk
  elif child.poll() is not None: break
  if steps and steps[0][0] in out[seen:]:
    seen=len(out); time.sleep(0.1); os.write(master,steps.pop(0)[1])
sys.stdout.buffer.write(out)
sys.exit(child.wait(timeout=5))
`
  const program = `
const { requestAccess, terminalConsent, describeAccess } = await import(${JSON.stringify(join(process.cwd(), ".test-dist/onboarding.js"))})
console.log(describeAccess(await requestAccess(${JSON.stringify(request("codex"))}, terminalConsent)))`
  const result = spawnSync(
    "python3",
    ["-c", script, process.execPath, "--input-type=module", "-e", program],
    {
      env: { ...coverage, HOME, PATH: process.env.PATH, TERM: "xterm" },
      encoding: "utf8",
      timeout: 25_000,
    },
  )
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /also add whenkit to your Codex settings/)
  const [profile] = load().profiles
  assert.deepEqual(
    profile.grants.map((g) => [g.alias, g.access]),
    [["Office", "busy"]],
  )
  assert.equal(entry("codex").env.WHENKIT_TOKEN_FILE, credentialPath(profile.credential))
})

test("connect needs no options, asks for busy times and refuses a second connection", async () => {
  const other = await requestAccess(["mcp", "install", "claude", "--request"], async () => [
    { index: 0, access: "busy" },
  ])
  assert.equal(other.name, "claude")
  let asked
  await connectClient("claude-code", async (prompt) => {
    asked = prompt
    return [{ index: 0, access: "titles" }]
  })
  assert.equal(asked.access, "busy")
  assert.equal(asked.client, "claude-code")
  assert.ok(entry("claude-code"))
  assert.deepEqual(
    load().profiles.map((p) => [p.label, p.client]),
    [
      ["claude", undefined],
      ["claude-2", "claude-code"],
    ],
  )
  await assert.rejects(
    connectClient("claude-code", async () => assert.fail()),
    { code: "client_configured", suggestion: "whenkit setup" },
  )
})

test("setup offers installed agents and keeps showing connected ones", async () => {
  const path = process.env.PATH
  const choices = () => {
    const result = spawnSync(process.execPath, ["dist/cli.js", "setup", "--dry-run", "--json"], {
      env: { ...coverage, HOME, PATH: bin },
      encoding: "utf8",
    })
    return JSON.parse(result.stdout).choices.filter((c) => /Claude Code|Codex/.test(c))
  }
  assert.deepEqual(choices(), ["Connect Claude Code", "Connect Codex"])
  await connectClient("codex", async ({ access }) => [{ index: 0, access }])
  const connected = "Codex  ·  Busy times on 1 calendar"
  assert.deepEqual(choices(), ["Connect Claude Code", connected])
  rmSync(join(bin, "claude"))
  rmSync(join(bin, "codex"))
  assert.deepEqual(choices(), [connected])
  process.env.PATH = bin
  try {
    assert.deepEqual(installedClients(), [])
    writeFileSync(join(bin, "codex"), fake("codex"), { mode: 0o755 })
    assert.deepEqual(installedClients(), ["codex"])
  } finally {
    process.env.PATH = path
  }
})

test("the owner sees real calendar names after connecting and in the agent list", async (t) => {
  const lines = []
  t.mock.method(console, "error", (line) => lines.push(line))
  await connectClient("codex", async () => [{ index: 0, access: "titles" }])
  assert.match(lines.join("\n"), /Codex can see:\n {2}Titles {2}· {2}Work\n/)
  assert.match(lines.join("\n"), /Codex session and ask:\n {2}When am I free/)
  lines.length = 0
  await assert.rejects(
    connectClient("claude-code", async () => null),
    { code: "cancelled", suggestion: "whenkit connect claude" },
  )
  assert.doesNotMatch(lines.join(), /Adding/)
  const output = []
  t.mock.method(console, "log", (line) => output.push(line))
  await changeAccess("codex", async () => [{ index: 0, access: "busy" }])
  await inspectProfiles(["agent", "list"], false, true)
  assert.match(output.join("\n"), /Work \(shown as Calendar\) {2}· {2}Busy times/)
  output.length = 0
  await inspectProfiles(["agent", "list"], false)
  await inspectProfiles(["agent", "list"], true, true)
  assert.doesNotMatch(output.join("\n"), /Work/)
})

test("changing access keeps known calendars and never leaves an agent without one", async () => {
  const config = load()
  config.connections.push({ provider: "ical", id: randomUUID(), name: "Family" })
  save(config)
  await connectClient("codex", async () => [{ index: 0, access: "busy" }])
  const [before] = load().profiles[0].grants
  await changeAccess("codex", async (prompt) => {
    assert.deepEqual(prompt.calendars, ["Work", "Family"])
    assert.deepEqual(prompt.current, ["busy", null])
    return [
      { index: 0, access: "everything" },
      { index: 1, access: "titles" },
    ]
  })
  const [profile] = load().profiles
  assert.deepEqual(
    profile.grants.map((g) => [g.alias, g.access, !!g.details]),
    [
      ["Work", "agenda", true],
      ["Family", "agenda", false],
    ],
  )
  assert.equal(profile.grants[0].id, before.id)
  assert.equal(entry("codex").env.WHENKIT_TOKEN_FILE, credentialPath(profile.credential))
  const saved = JSON.stringify(load())
  for (const answer of [null, []])
    await assert.rejects(
      changeAccess("codex", async () => answer),
      { code: "cancelled" },
    )
  await assert.rejects(
    changeAccess("codex", async () => {
      save(load())
      return [{ index: 0, access: "busy" }]
    }),
    { code: "configuration_changed" },
  )
  assert.equal(
    JSON.stringify({ ...load(), revision: 0 }),
    JSON.stringify({ ...JSON.parse(saved), revision: 0 }),
  )
})

for (const client of ["claude-code", "codex"])
  test(client + " replaces a Whenkit entry that has no credential, but nothing else", async (t) => {
    const write = (whenkit) =>
      writeFileSync(settings[client], JSON.stringify({ mcpServers: { whenkit } }))
    for (const kept of [
      { command: "npx", args: ["-y", "whenkit", "mcp"], env: { WHENKIT_TOKEN: "mine" } },
      { command: "npx", args: ["-y", "not-whenkit", "mcp"] },
      { command: "whenkit", args: ["serve"] },
    ]) {
      write(kept)
      await assert.rejects(
        connectClient(client, async () => assert.fail()),
        { code: "client_configured" },
      )
      assert.deepEqual(entry(client), kept)
    }
    write({ command: "npx", args: ["-y", "whenkit@0.2.0", "mcp"] })
    const lines = []
    t.mock.method(console, "error", (line) => lines.push(line))
    await connectClient(client, async ({ access }) => [{ index: 0, access }])
    assert.match(lines.join("\n"), /Replaced the whenkit entry/)
    const [profile] = load().profiles
    assert.equal(entry(client).env.WHENKIT_TOKEN_FILE, credentialPath(profile.credential))
  })

test("an agent without a credential is told how to connect", async () => {
  const mcp = new Client({ name: "test", version: "1" })
  await mcp.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["dist/cli.js", "mcp"],
      env: { ...coverage, HOME },
    }),
  )
  try {
    const reply = await mcp.callTool({ name: "list_calendars", arguments: {} })
    assert.equal(reply.isError, true)
    assert.match(reply.content[0].text, /not connected.*npx whenkit@latest setup/)
  } finally {
    await mcp.close()
  }
})

test("setup shows what a connected agent can see and disconnects it", async () => {
  await connectClient("codex", async ({ access }) => [{ index: 0, access }])
  const script = `
import json,os,pty,select,subprocess,sys,time
master,slave=pty.openpty()
child=subprocess.Popen(sys.argv[2:],stdin=slave,stdout=slave,stderr=slave)
os.close(slave)
steps=json.loads(sys.argv[1]);out=b"";seen=0;end=time.time()+20
while time.time()<end:
  if select.select([master],[],[],0.1)[0]:
    try: chunk=os.read(master,4096)
    except OSError: break
    if not chunk: break
    out+=chunk
  elif child.poll() is not None: break
  if steps and steps[0][0].encode() in out[seen:]:
    seen=len(out); time.sleep(0.2); os.write(master,steps.pop(0)[1].encode())
sys.stdout.buffer.write(out)
sys.exit(child.wait(timeout=5))
`
  const down = "\x1b[B"
  const steps = [
    ["What would you like to do?", down + "\r"],
    // Count from the end, because Macs also offer event suggestions.
    ["Change access", "\x1b[A\x1b[A\r"],
    ["Stop sharing your calendars with Codex?", "y\r"],
  ]
  const result = spawnSync(
    "python3",
    ["-c", script, JSON.stringify(steps), process.execPath, "dist/cli.js", "setup"],
    {
      env: { ...coverage, HOME, PATH: process.env.PATH, TERM: "xterm" },
      encoding: "utf8",
      timeout: 25_000,
    },
  )
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /Connect Claude Code/)
  assert.match(result.stdout, /Codex {2}· {2}Busy times on 1 calendar/)
  assert.match(result.stdout, /Codex can no longer see your calendars/)
  assert.equal(load().profiles.length, 0)
  assert.equal(entry("codex"), undefined)
})

test("the window groups calendars by account and keeps equal names apart", () => {
  const rows = listRows([
    { ref: "1", account: "Apple Calendar / iCloud", name: "Home", color: "#1badf8" },
    { ref: "2", account: "Apple Calendar / Google", name: "Home" },
    { ref: "3", account: "Holidays", name: "Holidays" },
    { ref: "4", account: "Apple Calendar / Google", name: "Work\u202e" },
    { ref: "5", account: "Apple Calendar / Google", name: "Work\u202e" },
  ])
  assert.deepEqual(rows.slice(0, 3), [
    { group: "iCloud", name: "Home", color: "#1badf8" },
    { group: "Google", name: "Home" },
    { group: "Subscriptions", name: "Holidays" },
  ])
  assert.match(rows[3].name, /^Work {2}\[[a-zA-Z0-9_-]{8}\]$/)
  assert.notEqual(rows[3].name, rows[4].name)
})

test("a dead or old entry is noticed and repaired without changing access", async (t) => {
  t.mock.method(console, "error", () => {})
  const { clientState, repairClient } = await import("../.test-dist/clients.js")
  for (const client of ["claude-code", "codex"]) {
    await connectClient(client, async () => [{ index: 0, access: "busy" }])
    const profile = load().profiles.find((p) => p.client === client)
    const file = credentialPath(profile.credential)
    const good = entry(client)
    const before = JSON.stringify(load())
    const replace = (value) =>
      writeFileSync(settings[client], JSON.stringify({ mcpServers: { whenkit: value } }))
    assert.equal(await clientState(client, file), "connected")
    assert.equal(await repairClient(client, file), false)
    for (const [value, state] of [
      [{ ...good, command: "/gone/node" }, "broken"],
      [{ ...good, args: ["/gone/cli.js", "mcp"] }, "broken"],
      [{ ...good, command: "npx", args: ["-y", "whenkit@0.1.0", "mcp"] }, "outdated"],
      [undefined, "missing"],
    ]) {
      replace(value)
      assert.equal(await clientState(client, file), state)
      assert.equal(await repairClient(client, file), true)
      assert.deepEqual(entry(client), good)
    }
    replace({ ...good, command: "npx", args: ["-y", "whenkit@99.0.0", "mcp"] })
    assert.equal(await clientState(client, file), "connected")
    // An entry with another credential belongs to someone else.
    const other = { command: "/gone/node", args: [], env: { WHENKIT_TOKEN_FILE: "/other" } }
    replace(other)
    assert.equal(await repairClient(client, file), false)
    assert.deepEqual(entry(client), other)
    assert.equal(JSON.stringify(load()), before)
  }
})
