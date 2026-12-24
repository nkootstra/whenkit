import { test } from "node:test"
import assert from "node:assert/strict"
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { calendarRef } from "@whenkit/core"
import { spawnSync } from "node:child_process"

const home = mkdtempSync(join(tmpdir(), "wk-"))
process.env.HOME = home
const dir = join(home, ".whenkit")
mkdirSync(dir, { mode: 0o700 })
const file = join(dir, "grants.json")
test.after(() => rmSync(home, { force: true, recursive: true }))
test("existing Apple grants migrate once and keep the client identity and pause state", async () => {
  const { load, save } = await import("../.test-dist/grants.js")
  const grant = {
    id: "stable",
    ref: '{"source":"A","calendar":"B"}',
    alias: "Trips",
    access: "agenda",
    locations: true,
  }
  const old = {
    version: 1,
    paused: true,
    revision: 8,
    tz: "UTC",
    profiles: [{ label: "personal", digest: "a".repeat(64), grants: [grant] }],
  }
  writeFileSync(file, JSON.stringify(old), { mode: 0o600 })
  const migrated = load()
  assert.equal(migrated.version, 2)
  assert.equal(migrated.connections[0].provider, "apple")
  assert.equal(migrated.paused, true)
  assert.deepEqual(migrated.profiles, [
    {
      ...old.profiles[0],
      grants: [{ ...grant, ref: calendarRef(migrated.connections[0], grant.ref) }],
    },
  ])
  save(migrated)
  assert.deepEqual(load(), { ...migrated, revision: 9 })
})
test("link-only configuration keeps secrets out of grants and owner listings", async () => {
  const { load, save, saveSecret, readSecret } = await import("../.test-dist/grants.js")
  const id = randomUUID()
  const url = "https://example.com/SECRET.ics"
  saveSecret(id, url)
  assert.equal(readSecret(id), url)
  assert.equal(statSync(join(dir, id + ".url")).mode & 0o777, 0o600)
  save({ ...load(), profiles: [], connections: [{ id, provider: "ical", name: "Team" }] })
  const result = spawnSync(process.execPath, ["dist/cli.js", "connections"], { encoding: "utf8" })
  assert.equal(result.status, 0)
  assert.match(result.stdout, /Team/)
  assert.doesNotMatch(readFileSync(file, "utf8") + result.stdout + result.stderr, /SECRET/)
})
test("replacing a link leaves one private file with only the new link", async () => {
  const { saveSecret, replaceSecret, readSecret } = await import("../.test-dist/grants.js")
  const id = randomUUID()
  saveSecret(id, "https://example.com/OLD.ics")
  replaceSecret(id, "https://example.com/NEW.ics")
  assert.equal(readSecret(id), "https://example.com/NEW.ics")
  assert.equal(statSync(join(dir, id + ".url")).mode & 0o777, 0o600)
  assert.deepEqual(
    readdirSync(dir).filter((name) => name.startsWith(id)),
    [id + ".url"],
  )
})
