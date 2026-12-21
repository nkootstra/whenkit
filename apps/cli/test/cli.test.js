import assert from "node:assert/strict"
import test from "node:test"
import { run } from "../dist/run.js"

const mac = { platform: "darwin", arch: "arm64", major: 14, interactive: true }
const status = '{"v":1,"status":"fullAccess"}'

test("doctor only checks status", async () => {
  const calls = []
  const result = await run(["doctor"], mac, async (mode) => {
    calls.push(mode)
    return status
  })
  assert.deepEqual(calls, ["status"])
  assert.equal(result.code, 0)
  assert.match(result.message, /fullAccess/)
})

test("unsupported hosts and noninteractive prompts never launch the app", async () => {
  let calls = 0
  const launch = async () => {
    calls++
    return status
  }
  for (const host of [{ platform: "linux" }, { arch: "x64" }, { major: 13 }]) {
    assert.equal((await run(["doctor"], { ...mac, ...host }, launch)).code, 4)
  }
  for (const mode of ["auth", "probe"]) {
    assert.equal((await run([mode], { ...mac, interactive: false }, launch)).code, 2)
  }
  assert.equal((await run(["auth", "extra"], mac, launch)).code, 2)
  assert.equal(calls, 0)
})

test("denied reads give recovery instructions", async () => {
  const result = await run(["probe"], mac, async () => '{"v":1,"status":"denied"}')
  assert.equal(result.code, 3)
  assert.match(result.message, /System Settings/)
})

test("only a valid pair of counts can succeed", async () => {
  const good = '{"v":1,"status":"fullAccess","counts":[1,0]}'
  assert.deepEqual(await run(["probe"], mac, async () => good), { code: 0, message: "[1,0]" })
  for (const reply of [
    "SECRET",
    status,
    good.replace('"v":1', '"v":2'),
    good.replace("1,0", "-1,0"),
    good.replace("1,0", "1"),
  ]) {
    const result = await run(["probe"], mac, async () => reply)
    assert.equal(result.code, 4)
    assert.doesNotMatch(result.message, /SECRET/)
  }
})

test("missing companion fails without printing native errors", async () => {
  const result = await run(["doctor"], mac, async () => {
    throw Error("SECRET")
  })
  assert.equal(result.code, 4)
  assert.doesNotMatch(result.message, /SECRET/)
})
