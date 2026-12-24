import pkg from "../package.json" with { type: "json" }
import { coverage } from "./coverage.js"
import { test } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { randomBytes } from "node:crypto"
import { mkdtemp, mkdir, rm } from "node:fs/promises"
import { join, resolve } from "node:path"
import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { Effect } from "effect"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { localServer, handler } from "../.test-dist/server.js"
import { digest } from "../.test-dist/grants.js"

// Reads without a zone use the computer's, here and in the processes these tests start.
process.env.TZ = "Europe/Amsterdam"

test("CLI and MCP use the same local grants, output schemas and errors", async (t) => {
  const home = await mkdtemp("/tmp/whenkit-test-")
  t.after(() => rm(home, { recursive: true }))
  const dir = join(home, ".whenkit")
  await mkdir(dir, { mode: 0o700 })
  const token = randomBytes(32).toString("base64url")
  const grant = { id: "cal_a", ref: "native", alias: "Travel", access: "agenda", locations: true }
  const profile = { label: "client", digest: digest(token), grants: [grant] }
  const config = {
    revision: 1,
    version: 1,
    paused: false,
    tz: "Europe/Amsterdam",
    profiles: [profile],
  }
  const reader = {
    inventory: Effect.succeed([]),
    query: ({ from }, [selection]) =>
      Effect.succeed([
        {
          calendarId: selection.id,
          occurrences: [
            {
              start: from,
              end: from + 1800000,
              blocksTime: true,
              title: "Meeting",
              location: "Station",
              coordinates: { latitude: 52, longitude: 6 },
              details: {
                organizer: { name: "Pat" },
                attendees: [{ name: "Chris", email: "chris@example.org", status: "accepted" }],
                notes: "Private",
                meetingUrl: "https://meet.google.com/abc-defg-hij",
              },
            },
          ],
        },
      ]),
  }
  const server = localServer(handler(reader, () => config))
  server.listen(join(dir, "whenkit.sock"))
  await once(server, "listening")
  t.after(() => server.close())
  const { TZ } = process.env
  const env = { ...coverage, HOME: home, WHENKIT_TOKEN: token, TZ }
  const path = resolve("dist/cli.js")
  const cli = async (...args) =>
    JSON.parse(
      (await promisify(execFile)(process.execPath, [path, ...args, "--json"], { env })).stdout,
    )
  const client = new Client({ name: "test", version: "1" })
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [path, "mcp"], env }),
  )
  t.after(() => client.close())
  assert.equal(client.getServerVersion().version, pkg.version)
  const { tools } = await client.listTools()
  assert.equal(tools.length, 4)
  const capabilities = await cli("capabilities")
  assert.deepEqual(capabilities.tools, [
    "list_calendars",
    "list_events",
    "get_busy_intervals",
    "find_free_time",
  ])
  assert.deepEqual(
    tools.map((tool) => tool.name),
    capabilities.tools,
  )
  assert.ok(tools.every((tool) => tool.annotations.readOnlyHint && tool.outputSchema))
  const interval = { from: "2026-12-22T09:00:00+01:00", to: "2026-12-22T12:00:00+01:00" }
  const call = async (name, args = interval) => {
    const reply = await client.callTool({ name, arguments: args })
    assert.equal(reply.isError, undefined)
    return reply.structuredContent
  }
  assert.deepEqual(await call("list_calendars", {}), await cli("calendars"))
  const agenda = await call("list_events")
  assert.equal(agenda.events[0].location, "Station")
  assert.deepEqual(agenda.events[0].coordinates, { latitude: 52, longitude: 6 })
  assert.equal((await cli("tomorrow")).events[0].location, "Station")
  assert.equal(agenda.events[0].details, undefined)
  grant.details = true
  const enriched = await call("list_events")
  assert.equal(enriched.events[0].details.attendees[0].email, "chris@example.org")
  assert.deepEqual((await cli("tomorrow")).events[0].details, enriched.events[0].details)
  assert.equal((await call("list_calendars", {})).calendars[0].details, true)
  const busy = await call("get_busy_intervals")
  assert.doesNotMatch(JSON.stringify(busy), /Meeting|Station|native|latitude/)
  assert.equal(busy.busy.length, 1)
  const free = await call("find_free_time", { ...interval, durationMinutes: 30 })
  assert.equal(free.free[0].start, "2026-12-22T09:30:00+01:00")
  assert.doesNotMatch(JSON.stringify([busy, free]), /chris|Private|meet.google.com/)
  delete grant.details
  assert.equal((await call("list_events")).events[0].details, undefined)
  grant.locations = false
  assert.doesNotMatch(JSON.stringify(await call("list_events")), /Station|latitude/)
  grant.access = "busy"
  assert.equal((await call("list_events")).events.length, 0)
  const started = Promise.withResolvers()
  const interrupted = Promise.withResolvers()
  reader.query = () =>
    Effect.promise(
      (signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            "abort",
            () => {
              interrupted.resolve()
              resolve([])
            },
            { once: true },
          )
          started.resolve()
        }),
    )
  const controller = new AbortController()
  const pending = client.callTool({ name: "list_events", arguments: interval }, undefined, {
    signal: controller.signal,
  })
  await started.promise
  controller.abort()
  await assert.rejects(pending)
  await Promise.race([
    interrupted.promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(Error("MCP read continued after cancellation")), 2000).unref(),
    ),
  ])
  config.paused = true
  assert.ok(
    (
      await client.callTool({
        name: "find_free_time",
        arguments: { ...interval, durationMinutes: 30 },
      })
    ).isError,
  )
})

test("human output uses aliases and local times, buffered free time respects both window edges", async (t) => {
  const home = await mkdtemp("/tmp/wk-output-")
  t.after(() => rm(home, { recursive: true }))
  const dir = join(home, ".whenkit")
  await mkdir(dir, { mode: 0o700 })
  const token = randomBytes(32).toString("base64url")
  const grant = { id: "cal_a", ref: "native", alias: "Office", access: "agenda", locations: true }
  const profile = { label: "client", digest: digest(token), grants: [grant] }
  const config = { revision: 1, version: 1, paused: false, tz: "UTC", profiles: [profile] }
  const reader = {
    query: ({ from }, [selection]) => {
      const midnight = new Date(from).setUTCHours(0, 0, 0, 0)
      const at = (minutes) => midnight + minutes * 60000
      return Effect.succeed([
        {
          calendarId: selection.id,
          occurrences: [
            [525, 535],
            [600, 630],
            [725, 740],
            [660, 690, false],
          ].map(([a, b, blocksTime = true]) => ({
            start: at(a),
            end: at(b),
            blocksTime,
            title: "Train",
            location: "Station",
          })),
        },
      ])
    },
  }
  const server = localServer(handler(reader, () => config))
  server.listen(join(dir, "whenkit.sock"))
  await once(server, "listening")
  t.after(() => server.close())
  const cli = async (...args) =>
    (
      await promisify(execFile)(process.execPath, ["dist/cli.js", ...args, "--tz", "UTC"], {
        env: { ...coverage, HOME: home, WHENKIT_TOKEN: token },
      })
    ).stdout
  const human = await cli("today")
  assert.match(human, /10:00–10:30\s+Train\s+Office/)
  assert.match(human, /11:00–11:30\s+Train\s+Office\s+Doesn’t block time/)
  assert.doesNotMatch(human, /10:00–10:30.*Doesn’t block time/)
  assert.match(human, /Station/)
  assert.doesNotMatch(human, /cal_a|native|T10:00/)
  const options = ["free", "--between", "09:00-12:00", "--duration", "30m", "--buffer", "15m"]
  const data = JSON.parse(await cli(...options, "--json"))
  assert.deepEqual(
    data.free.map((r) => [r.start.slice(11, 16), r.end.slice(11, 16)]),
    [
      ["09:10", "09:45"],
      ["10:45", "11:50"],
    ],
  )
  assert.match(await cli(...options), /10:45–11:50\s+Free\s+1h 5m/)
})
