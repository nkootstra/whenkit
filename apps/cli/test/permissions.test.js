import { coverage } from "./coverage.js"
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { join } from "node:path"

// Setup lists installed agents first. Hide any on this machine to keep the menu order fixed.
const withoutClients = process.env.PATH.split(":")
  .filter((dir) => !["claude", "codex"].some((name) => existsSync(join(dir, name))))
  .join(":")

function fixture(t) {
  const HOME = mkdtempSync("/tmp/wk-permissions-")
  t.after(() => rmSync(HOME, { recursive: true }))
  const dir = join(HOME, ".whenkit")
  mkdirSync(dir, { mode: 0o700 })
  const connections = ["Family", "Work"].map((name) => ({
    id: randomUUID(),
    provider: "ical",
    name,
  }))
  writeFileSync(
    join(dir, "grants.json"),
    JSON.stringify({
      version: 2,
      revision: 1,
      paused: false,
      tz: "UTC",
      profiles: [],
      connections,
    }),
    { mode: 0o600 },
  )
  const env = { ...coverage, PATH: withoutClients, HOME, TERM: "xterm" }
  return env
}

const up = "\x1b[A"
const down = "\x1b[B"
const menu = "What would you like to do?"
const calendars = "Choose calendars for"
const access = "Choose access"
const both = down.repeat(2) + " " + down + " "

function setup(env, steps, args = ["setup"]) {
  const script = `
import os,pty,subprocess,sys,select,json,termios,fcntl,struct
master,slave=pty.openpty()
fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack("HHHH",24,80,0,0))
p=subprocess.Popen([sys.argv[1],sys.argv[2],*sys.argv[4:]],stdin=slave,stdout=subprocess.PIPE,stderr=slave)
try:
 for prompt,answer in json.loads(sys.argv[3]):
  prompt=prompt.encode()
  data=b""
  while prompt not in data:
   assert select.select([master],[],[],5)[0]
   data+=os.read(master,4096)
  print(data.decode(),flush=True)
  os.write(master,answer.encode() if answer in (chr(3),chr(4),chr(27)) else answer.encode()+b"\\r")
 while p.poll() is None:
  if select.select([master],[],[],0.1)[0]:print(os.read(master,4096).decode(),flush=True)
 while select.select([master],[],[],0)[0]:print(os.read(master,4096).decode(),flush=True)
 assert not p.stdout.read(), "Menu leaked to stdout"
 sys.exit(p.returncode)
finally:
 if p.poll() is None:p.kill()
 os.close(master)
 os.close(slave)
`
  return spawnSync(
    "python3",
    ["-c", script, process.execPath, "dist/cli.js", JSON.stringify(steps), ...args],
    {
      env,
      encoding: "utf8",
      timeout: 12000,
    },
  )
}
test("setup offers a hidden URL prompt even after connection and keeps state on failure", (t) => {
  const env = fixture(t)
  const path = join(env.HOME, ".whenkit", "grants.json")
  const before = readFileSync(path, "utf8")
  const result = setup(env, [
    [menu, up.repeat(3)],
    ["Name this subscription", "Meetings"],
    ["press Enter.", "http://example.invalid/SECRET"],
  ])
  assert.match(result.stdout, /Add an iCal subscription/)
  assert.match(result.stdout, /Manage existing connections/)
  assert.match(result.stdout, /hidden/)
  assert.doesNotMatch(result.stdout, /SECRET/)
  assert.equal(result.status, 4, result.stderr)
  assert.equal(readFileSync(path, "utf8"), before)
})
test("setup identifies each permission step and saves distinct access levels", (t) => {
  const env = fixture(t)
  const result = setup(env, [
    [menu, ""],
    [calendars, both],
    [access, down.repeat(3)],
    ["Visible alias", ""],
    [access, down],
    ["Visible alias", ""],
    ["y/N", "y"],
  ])
  assert.equal(result.status, 0, result.stderr)
  const saved = spawnSync(
    process.execPath,
    ["dist/cli.js", "agent", "inspect", "personal", "--json"],
    { env, encoding: "utf8" },
  )
  assert.deepEqual(
    JSON.parse(saved.stdout).grants.map(({ alias, access, locations }) => [
      alias,
      access,
      locations,
    ]),
    [
      ["Family", "locations", true],
      ["Work", "busy", false],
    ],
  )
  assert.match(result.stdout, /Calendar 1 of 2.*Family/)
  assert.match(result.stdout, /Calendar 2 of 2.*Work/)
})

test("connection management can return to setup without making changes", (t) => {
  const env = fixture(t)
  const path = join(env.HOME, ".whenkit", "grants.json")
  const before = readFileSync(path, "utf8")
  const result = setup(env, [
    [menu, up.repeat(2)],
    ["Which connection", ""],
    [menu, up],
  ])
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Family \(ical\)/)
  assert.match(result.stdout, /Work \(ical\)/)
  assert.equal(readFileSync(path, "utf8"), before)
})

test("interrupting setup or leaving a hidden link empty cancels without changing grants", (t) => {
  const env = fixture(t)
  const path = join(env.HOME, ".whenkit", "grants.json")
  const before = readFileSync(path, "utf8")
  for (const steps of [
    [[menu, "\x03"]],
    [
      [menu, ""],
      [calendars, "\x04"],
    ],
    [
      [menu, ""],
      [calendars, both],
      [access, "\x1b"],
    ],
    ...["", "\x03", "\x04"].map((key) => [
      [menu, up.repeat(3)],
      ["Name this", "Test"],
      ["press Enter.", key],
    ]),
  ]) {
    const r = setup(env, steps)
    assert.equal(r.status, 2, r.stdout + r.stderr)
    assert.match(r.stdout, /cancelled/i)
    assert.doesNotMatch(r.stdout, /doctor|unavailable|verify subscription/i)
    assert.equal(readFileSync(path, "utf8"), before)
  }
})

test("menu input ignores invalid keys and requires a calendar selection", (t) => {
  const env = fixture(t)
  env.NO_COLOR = "1"
  const r = setup(env, [
    [menu, "1e0"],
    [calendars, "0x1"],
    ["At least 1", both],
    [access, "9"],
    [access, down.repeat(2)],
    ["Visible alias", ""],
    ["y/N", "yes"],
  ])
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /↑↓ Move/)
  assert.match(r.stdout, /Family.*Space to toggle/)
  assert.match(r.stdout, /Work.*Space to toggle/)
  assert.match(r.stdout, /At least 1/)
  assert.match(r.stdout, /Skip this calendar/)
  assert.match(r.stdout, /Event times and titles/)
  const { profiles } = JSON.parse(readFileSync(join(env.HOME, ".whenkit", "grants.json"), "utf8"))
  assert.deepEqual(
    profiles[0].grants.map((g) => g.alias),
    ["Work"],
  )
})

test("first-run commands give specific next steps", (t) => {
  const HOME = mkdtempSync("/tmp/wk-first-")
  t.after(() => rmSync(HOME, { recursive: true }))
  for (const [args, expected] of [
    [["pause"], /whenkit setup/],
    [["resume"], /whenkit setup/],
    [["connect", "ical"], /whenkit connect ical Holidays/],
  ]) {
    const r = setup({ HOME, PATH: process.env.PATH, ...coverage }, [], args)
    assert.match(r.stdout, expected)
  }
})

test("details is an explicit per-calendar choice and downgrading removes it", (t) => {
  const env = fixture(t)
  const run = (calendarKeys, workKeys) =>
    setup(env, [
      [menu, ""],
      [calendars, calendarKeys],
      [access, up],
      ["Visible alias", ""],
      [access, workKeys],
      ["Visible alias", ""],
      ["y/N", "yes"],
    ])
  const inspect = () =>
    JSON.parse(
      spawnSync(process.execPath, ["dist/cli.js", "agent", "inspect", "personal", "--json"], {
        env,
        encoding: "utf8",
      }).stdout,
    ).grants
  const saved = run(both, down.repeat(3))
  assert.equal(saved.status, 0, saved.stderr)
  assert.match(saved.stdout, /Family.*invitees.*meeting links.*notes/)
  assert.deepEqual(
    inspect().map((g) => g.details),
    [true, undefined],
  )
  const changed = run("", "")
  assert.equal(changed.status, 0)
  assert.match(saved.stdout, /Add.*Family.*Everything/)
  assert.match(changed.stdout, /Change.*Family.*Everything.*Locations/)
  assert.match(changed.stdout, /Keep.*Work.*Locations/)
  assert.deepEqual(
    inspect().map((g) => g.details),
    [undefined, undefined],
  )
})

test("keyboard editing keeps the selected calendar, permission and alias after Enter", (t) => {
  const env = fixture(t)
  const path = join(env.HOME, ".whenkit", "grants.json")
  const config = JSON.parse(readFileSync(path, "utf8"))
  const connection = config.connections[1]
  const grant = {
    id: "cal_work",
    alias: "Office",
    ref: JSON.stringify(["ical", connection.id, "feed"]),
    access: "agenda",
    locations: true,
  }
  config.profiles = [{ label: "personal", digest: "a".repeat(64), grants: [grant] }]
  writeFileSync(path, JSON.stringify(config))
  const r = setup(env, [
    [menu, ""],
    [calendars, ""],
    [access, ""],
    ["Visible alias", ""],
    ["y/N", "yes"],
  ])
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /Office/)
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).profiles[0].grants, [grant])
})

test("the review defaults to no and leaves the saved profile untouched", (t) => {
  const env = fixture(t)
  const path = join(env.HOME, ".whenkit", "grants.json")
  const before = readFileSync(path, "utf8")
  const r = setup(env, [
    [menu, ""],
    [calendars, up + " "],
    [access, down],
    ["Visible alias", ""],
    ["y/N", ""],
  ])
  assert.equal(r.status, 2, r.stdout + r.stderr)
  assert.match(r.stdout, /Work.*Busy times/)
  assert.doesNotMatch(r.stdout, /Family.*Busy times/)
  assert.equal(readFileSync(path, "utf8"), before)
})

test("turning off the last calendar requires confirmation and only removes that profile", (t) => {
  const env = fixture(t)
  const path = join(env.HOME, ".whenkit", "grants.json")
  const config = JSON.parse(readFileSync(path, "utf8"))
  const grant = {
    id: "cal_work",
    alias: "Office",
    ref: JSON.stringify(["ical", config.connections[1].id, "feed"]),
    access: "busy",
    locations: false,
  }
  const personal = { label: "personal", digest: "a".repeat(64), grants: [grant] }
  const credential = randomUUID()
  const tokenPath = join(env.HOME, ".whenkit", credential + ".token")
  writeFileSync(tokenPath, "test", { mode: 0o600 })
  const agent = { ...personal, label: "planner", digest: "b".repeat(64), credential }
  config.profiles = [personal, agent]
  const before = JSON.stringify(config)
  writeFileSync(path, before)
  const steps = [
    [menu, ""],
    [calendars, ""],
    [access, up],
  ]
  const cancelled = setup(env, [...steps, ["y/N", ""]])
  assert.match(cancelled.stdout, /Remove all calendar access for personal/)
  assert.equal(cancelled.status, 2)
  assert.equal(readFileSync(path, "utf8"), before)
  const result = setup(env, [...steps, ["y/N", "yes"]])
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.match(result.stdout, /Remove.*Office.*Busy times/)
  const saved = JSON.parse(readFileSync(path, "utf8"))
  assert.deepEqual(saved.profiles, [agent])
  assert.deepEqual(saved.connections, config.connections)
  assert.ok(existsSync(tokenPath))
  const cleared = setup(
    env,
    [
      [calendars, up + " "],
      ["y/N", "y"],
    ],
    ["agent", "edit", "planner"],
  )
  assert.match(cleared.stdout, /invalidate its token/)
  assert.ok(!existsSync(tokenPath))
  assert.equal(cleared.status, 0, cleared.stdout + cleared.stderr)
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).profiles, [])
})

test("setup asks again for a duplicate alias without changing the first grant", (t) => {
  const env = fixture(t)
  const result = setup(env, [
    [menu, ""],
    [calendars, both],
    [access, down],
    ["Visible alias", "Office"],
    [access, down.repeat(2)],
    ["Visible alias", "Office"],
    ["Choose a unique, nonempty alias.", "Meetings"],
    ["y/N", "y"],
  ])
  assert.equal(result.status, 0, result.stdout + result.stderr)
  const saved = spawnSync(
    process.execPath,
    ["dist/cli.js", "agent", "inspect", "personal", "--json"],
    { env, encoding: "utf8" },
  )
  assert.deepEqual(
    JSON.parse(saved.stdout).grants.map(({ alias, access }) => [alias, access]),
    [
      ["Office", "busy"],
      ["Meetings", "titles"],
    ],
  )
})

function merged(t) {
  const env = fixture(t)
  const path = join(env.HOME, ".whenkit", "grants.json")
  const config = JSON.parse(readFileSync(path, "utf8"))
  const [family] = config.connections
  const share = (id, ref, access) => ({
    id,
    alias: id,
    ref: JSON.stringify(["ical", family.id, ref]),
    access: "agenda",
    locations: false,
    ...access,
  })
  const kept = share("Family", "feed")
  const gone = share("Home", "gone", { locations: true })
  config.profiles = [{ label: "personal", digest: "a".repeat(64), grants: [gone, kept] }]
  writeFileSync(path, JSON.stringify(config))
  const edit = (steps) => setup(env, steps, ["agent", "edit", "personal"])
  const grants = () => JSON.parse(readFileSync(path, "utf8")).profiles[0].grants
  return { edit, grants, kept, gone, work: config.connections[1] }
}
const moved = "Did its events move"

test("a merged calendar hands its access to the one the owner picks", (t) => {
  const { edit, grants, kept, work } = merged(t)
  const r = edit([
    [moved, down],
    ["y/N", "y"],
  ])
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /Remove · Home.*Locations/)
  assert.match(r.stdout, /Add · Work.*Locations/)
  const [first, second] = grants()
  assert.deepEqual(first, kept)
  assert.notEqual(second.id, "Home")
  assert.deepEqual(
    { ...second, id: "" },
    {
      id: "",
      alias: "Work",
      ref: JSON.stringify(["ical", work.id, "feed"]),
      access: "agenda",
      locations: true,
    },
  )
})

test("a removed calendar shares nothing new by default and saves only after a yes", (t) => {
  const { edit, grants, kept, gone } = merged(t)
  const declined = edit([
    [moved, down],
    ["y/N", ""],
  ])
  assert.equal(declined.status, 2)
  assert.deepEqual(grants(), [gone, kept])
  const all = edit([
    [moved, up],
    [calendars, "\x1b"],
  ])
  assert.equal(all.status, 2)
  assert.deepEqual(grants(), [gone, kept])
  const removed = edit([
    [moved, ""],
    ["y/N", "y"],
  ])
  assert.equal(removed.status, 0, removed.stdout + removed.stderr)
  assert.deepEqual(grants(), [kept])
})

test("a rejected replacement link keeps the old link, connection and access", (t) => {
  const env = fixture(t)
  const dir = join(env.HOME, ".whenkit")
  const path = join(dir, "grants.json")
  const before = readFileSync(path, "utf8")
  const link = join(dir, JSON.parse(before).connections[0].id + ".url")
  writeFileSync(link, "https://example.invalid/OLD", { mode: 0o600 })
  const connect = ["connect", "ical", "Family"]
  const viaSetup = [
    [menu, up.repeat(2)],
    ["Which connection", down],
    ["Replace link", ""],
  ]
  for (const [steps, args, status, message] of [
    [[["y/N", ""]], connect, 2, /No changes saved/],
    [
      [
        ["y/N", "y"],
        ["press Enter.", "https://example.invalid/OLD"],
      ],
      connect,
      2,
      /already uses/,
    ],
    [
      [
        ["y/N", "y"],
        ["press Enter.", "http://example.invalid/NEW"],
      ],
      connect,
      4,
      /Cannot verify/,
    ],
    [[...viaSetup, ["press Enter.", "http://example.invalid/NEW"]], ["setup"], 4, /Cannot verify/],
  ]) {
    const r = setup(env, steps, args)
    assert.equal(r.status, status, r.stdout + r.stderr)
    assert.match(r.stdout, message)
    assert.doesNotMatch(r.stdout, /OLD|NEW/)
    assert.equal(readFileSync(link, "utf8"), "https://example.invalid/OLD")
    assert.equal(readFileSync(path, "utf8"), before)
  }
})

test("calendars of an account that was added again come back with one yes", (t) => {
  const env = fixture(t)
  const path = join(env.HOME, ".whenkit", "grants.json")
  const config = JSON.parse(readFileSync(path, "utf8"))
  const grants = config.connections.map(({ id, name }) => ({
    id: "cal_" + name,
    alias: name,
    ref: JSON.stringify(["ical", id, "before"]),
    access: "agenda",
    locations: true,
  }))
  config.profiles = [{ label: "personal", digest: "a".repeat(64), grants }]
  writeFileSync(path, JSON.stringify(config))
  const edit = (answer) => setup(env, [["same access?", answer]], ["agent", "edit", "personal"])
  const saved = () => JSON.parse(readFileSync(path, "utf8")).profiles[0].grants
  const r = edit("y")
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /Family.*Locations/)
  assert.deepEqual(
    saved(),
    grants.map((g) => ({ ...g, ref: g.ref.replace("before", "feed") })),
  )
})

test("setup offers to fix a lost connection and says when that fails", (t) => {
  const env = fixture(t)
  const path = join(env.HOME, ".whenkit", "grants.json")
  const config = JSON.parse(readFileSync(path, "utf8"))
  config.profiles = [
    {
      label: "claude",
      client: "claude-code",
      credential: randomUUID(),
      digest: "a".repeat(64),
      grants: [
        {
          id: "cal_1",
          alias: "Work",
          ref: JSON.stringify(["ical", config.connections[1].id, "feed"]),
          access: "busy",
          locations: false,
        },
      ],
    },
  ]
  writeFileSync(path, JSON.stringify(config))
  const before = readFileSync(path, "utf8")
  // Claude Code is not installed here, so the repair cannot succeed.
  const r = setup(env, [
    [menu, ""],
    ["Fix connection (entry missing)", ""],
  ])
  assert.equal(r.status, 4, r.stdout + r.stderr)
  assert.match(r.stdout, /Could not update the whenkit entry in Claude Code/)
  assert.equal(readFileSync(path, "utf8"), before)
})
