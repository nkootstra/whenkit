import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { zoneName } from "../dist/zones.js"

test("every Windows name maps to a zone this runtime knows", () => {
  const source = readFileSync(new URL("../src/zones.ts", import.meta.url), "utf8")
  const names = [...source.matchAll(/^(.+)=(\w+\/[\w/]+)`?$/gm)]
  assert.ok(names.length > 70)
  for (const [, name, zone] of names) {
    assert.equal(zoneName(name), zone)
    assert.doesNotThrow(() => new Intl.DateTimeFormat("en", { timeZone: zone }), zone)
  }
})
