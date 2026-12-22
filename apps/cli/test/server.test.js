import { coverage } from "./coverage.js"
import { test } from "node:test"
import assert from "node:assert/strict"
import { once } from "node:events"
import { randomBytes } from "node:crypto"
import { Effect } from "effect"
import { localServer, handler } from "../.test-dist/server.js"
import { digest } from "../.test-dist/grants.js"
import { argumentsFor } from "../.test-dist/client.js"
import { Temporal } from "@js-temporal/polyfill"

const token = randomBytes(32).toString("base64url")
const headers = { authorization: "Bearer " + token }
const window = "?from=2026-12-22T09:00:00Z&to=2026-12-22T12:00:00Z"
const grant = { id: "cal_a", ref: "private-id", alias: "Work", access: "agenda", locations: true }
const profile = { digest: digest(token), label: "private-label", grants: [grant] }

async function start(t, query = () => Effect.succeed([{ calendarId: grant.id, occurrences: [] }])) {
  const config = { paused: false, revision: 1, profiles: [profile], tz: "Europe/Amsterdam" }
  const service = localServer(
    handler({ inventory: Effect.succeed([]), query }, () => ({ ...config })),
  )
  service.listen(0, "127.0.0.1")
  await once(service, "listening")
  t.after(() => service.close())
  const get = (path, options = {}) =>
    fetch("http://127.0.0.1:" + service.address().port + "/v1/" + path, { headers, ...options })
  return { config, get }
}

test("HTTP rejects unexpected clients, methods and filters before a read", async (t) => {
  let queries = 0
  const { get } = await start(t, () => {
    queries++
    return Effect.succeed([])
  })
  for (const [path, status, options] of [
    ["calendars", 401, { headers: {} }],
    ["calendars", 405, { method: "POST" }],
    ["calendars", 400, { headers: { ...headers, origin: "https://example.org" } }],
    ["calendars?token=hidden", 400],
    ["busy" + window + "&calendars=cal_a,unknown", 403],
    ["free" + window + "&durationMinutes=0", 400],
    ["busy" + window + "&tz=UTC&tz=UTC", 400],
    ["events" + window + "&calendars=", 400],
  ])
    assert.equal((await get(path, options)).status, status)
  assert.equal(queries, 0)
  const response = await get("calendars")
  assert.equal(response.headers.get("cache-control"), "no-store")
  assert.deepEqual(await response.json(), {
    calendars: [{ id: "cal_a", alias: "Work", access: "agenda", locations: true }],
  })
})

test("revocation during a query discards its reply", async (t) => {
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const { config, get } = await start(t, () =>
    Effect.promise(async () => {
      started.resolve()
      await finish.promise
      return [
        {
          calendarId: grant.id,
          occurrences: [
            {
              start: Date.parse("2026-12-22T10:00Z"),
              end: Date.parse("2026-12-22T11:00Z"),
              blocksTime: true,
              title: "SECRET",
            },
          ],
        },
      ]
    }),
  )
  const pending = get("events" + window)
  await started.promise
  config.revision++
  config.profiles = []
  finish.resolve()
  const response = await pending
  assert.equal(response.status, 503)
  assert.doesNotMatch(await response.text(), /SECRET/)
  assert.equal((await get("events" + window)).status, 401)
})

test("local day windows follow the Amsterdam clock", () => {
  for (const [date, hours] of [
    ["2027-03-28", 23],
    ["2027-10-31", 25],
  ]) {
    const { query } = argumentsFor(
      ["today", "--tz", "Europe/Amsterdam"],
      Temporal.Instant.from(date + "T10:00Z"),
    )
    assert.equal(Date.parse(query.get("to")) - Date.parse(query.get("from")), hours * 3600000)
  }
  assert.throws(() => argumentsFor(["free", "--duration", "0m"]))
})

test("service refuses reads when paused and throttles per token", async (t) => {
  const { config, get } = await start(t)
  config.paused = true
  assert.equal((await get("calendars")).status, 503)
  config.paused = false
  for (let i = 0; i < 60; i++) assert.equal((await get("calendars")).status, 200)
  const limited = await get("calendars")
  assert.equal(limited.status, 429)
  assert.ok(limited.headers.has("retry-after"))
})

test("a missing private socket prevents any client connection or token disclosure", async () => {
  const { spawnSync } = await import("node:child_process")
  const { mkdtempSync, rmdirSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const { join } = await import("node:path")
  const home = mkdtempSync(join(tmpdir(), "whenkit-"))
  try {
    const run = spawnSync(
      process.execPath,
      ["--import", "./test/no-client-socket.js", "dist/cli.js", "today"],
      {
        env: { ...coverage, HOME: home, WHENKIT_TOKEN: token },
        encoding: "utf8",
      },
    )
    assert.equal(run.status, 4)
    assert.equal(run.stdout, "")
    assert.match(run.stderr, /Cannot reach the local service/)
    assert.doesNotMatch(run.stderr, new RegExp(token))
  } finally {
    rmdirSync(home)
  }
})

test("disconnect interrupts the in-flight provider read", async (t) => {
  const started = Promise.withResolvers()
  const stopped = Promise.withResolvers()
  const { get } = await start(t, () =>
    Effect.promise(
      (signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            "abort",
            () => {
              stopped.resolve()
              resolve([])
            },
            { once: true },
          )
          started.resolve()
        }),
    ),
  )
  const controller = new AbortController()
  const pending = get("busy" + window, { signal: controller.signal })
  await started.promise
  controller.abort()
  await assert.rejects(pending, { name: "AbortError" })
  await Promise.race([
    stopped.promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(Error("Provider still running")), 1500).unref(),
    ),
  ])
})

test(
  "serve releases its private socket on shutdown and can restart",
  { timeout: 15000 },
  async (t) => {
    const { spawn, spawnSync } = await import("node:child_process")
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } = await import("node:fs")
    const home = mkdtempSync("/tmp/wk-serve-")
    t.after(() => rmSync(home, { recursive: true, force: true }))
    const dir = home + "/.whenkit"
    mkdirSync(dir, { mode: 0o700 })
    writeFileSync(
      dir + "/grants.json",
      JSON.stringify({
        version: 2,
        revision: 1,
        paused: false,
        tz: "UTC",
        profiles: [profile],
        connections: [],
      }),
      { mode: 0o600 },
    )
    const env = { ...coverage, HOME: home }
    const args = ["--import", "./test/serve-port.js", "dist/cli.js", "serve"]
    for (const signal of ["SIGINT", "SIGTERM"]) {
      const child = spawn(process.execPath, args, { env })
      t.signal.addEventListener("abort", () => child.kill("SIGKILL"), { once: true })
      const closed = once(child, "close")
      try {
        const [message] = await once(child.stderr, "data")
        assert.match(message.toString(), /Whenkit listening/)
        assert.ok(existsSync(dir + "/whenkit.sock"))
        if (signal === "SIGINT") {
          const second = spawnSync(process.execPath, args, { env, timeout: 5000 })
          assert.equal(second.status, 4)
          const status = spawnSync(process.execPath, ["dist/cli.js", "status"], {
            env: { ...env, WHENKIT_TOKEN: token },
            timeout: 5000,
            encoding: "utf8",
          })
          assert.equal(status.status, 0, status.stderr)
          assert.equal(JSON.parse(status.stdout).calendarCount, 1)
        }
        child.kill(signal)
        assert.deepEqual(await closed, [0, null])
        assert.equal(existsSync(dir + "/whenkit.sock"), false)
      } finally {
        child.kill("SIGKILL")
        await closed
      }
    }
  },
)

test("a skipped midnight does not shift adjacent day and week boundaries", () => {
  const now = Temporal.Instant.from("2018-11-04T12:00Z")
  for (const [command, start, end] of [
    ["today", "2018-11-04T03:00:00.000Z", "2018-11-05T02:00:00.000Z"],
    ["tomorrow", "2018-11-05T02:00:00.000Z", "2018-11-06T02:00:00.000Z"],
    ["week", "2018-10-29T03:00:00.000Z", "2018-11-05T02:00:00.000Z"],
    ["next", "2018-11-04T12:00:00.000Z", "2018-11-11T12:00:00.000Z"],
  ]) {
    const { query } = argumentsFor([command, "--tz", "America/Sao_Paulo"], now)
    assert.equal(query.get("from"), start, command)
    assert.equal(query.get("to"), end, command)
  }
})

test("tomorrow selects the next actual day when a zone skips a calendar date", () => {
  const { query } = argumentsFor(
    ["tomorrow", "--tz", "Pacific/Apia"],
    Temporal.Instant.from("2011-12-29T20:00Z"),
  )
  assert.equal(query.get("from"), "2011-12-30T10:00:00.000Z")
  assert.equal(query.get("to"), "2011-12-31T10:00:00.000Z")
})
