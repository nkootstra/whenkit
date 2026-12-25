// Runs against an installed package, where a wrongly bundled dependency first shows.
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { Worker } from "node:worker_threads"

const [root] = process.argv.slice(2)
const messages = [
  {
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "package-test", version: "1" },
    },
  },
  { method: "notifications/initialized" },
  { id: 2, method: "tools/list" },
]
const session = spawnSync(process.execPath, [join(root, "dist/cli.js"), "mcp"], {
  input: messages.map((m) => JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n").join(""),
  encoding: "utf8",
  timeout: 60_000,
})
assert.equal(session.status, 0, session.stderr)
const [hello, list] = session.stdout.trim().split("\n").map(JSON.parse)
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
assert.equal(hello.result.serverInfo.version, version)
assert.deepEqual(
  list.result.tools.map((tool) => tool.name),
  ["list_calendars", "list_events", "get_busy_intervals", "find_free_time"],
)

const from = Date.parse("2026-10-24T00:00Z")
const worker = new Worker(pathToFileURL(join(root, "dist/worker.js")), {
  workerData: {
    text: [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:1",
      "DTSTART:20261024T090000Z",
      "DTEND:20261024T100000Z",
      "RRULE:FREQ=DAILY;COUNT=2",
      "SUMMARY:Standup",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n"),
    zone: "Europe/Amsterdam",
    window: { from, to: from + 7 * 86400000, tz: "Europe/Amsterdam" },
    selection: { id: "a", ref: "a", agenda: true, locations: false },
  },
})
const events = await new Promise((resolve, reject) =>
  worker.once("message", resolve).once("error", reject),
)
assert.deepEqual(
  events.map((event) => [event.title, event.start - from]),
  [
    ["Standup", 9 * 3600000],
    ["Standup", 33 * 3600000],
  ],
)

const notices = readFileSync(join(root, "dist/THIRD-PARTY-NOTICES.txt"), "utf8")
for (const name of ["effect", "zod", "@modelcontextprotocol/sdk"])
  assert.match(notices, new RegExp("^" + name + " \\d", "m"))
assert.ok(existsSync(join(root, "node_modules/ical.js/LICENSE")))
