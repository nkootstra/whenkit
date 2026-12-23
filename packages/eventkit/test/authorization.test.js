import assert from "node:assert/strict"
import childProcess from "node:child_process"
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import test from "node:test"

test("companion consent files are private and removed even when the reply is invalid", async (t) => {
  const request = JSON.stringify({
    name: "planner",
    alias: "Office",
    access: "busy",
    calendars: ["Work"],
  })
  const cancelled = JSON.stringify({ v: 1, status: "cancelled" })
  let reply = cancelled
  let files = []
  const commands = []
  const original = childProcess.execFile
  childProcess.execFile = (command, args, ...rest) => {
    commands.push(command)
    if (command === "/usr/bin/open") {
      const output = args[args.indexOf("--stdout") + 1]
      const input = args.at(-1)
      files = [input, output]
      for (const path of files) assert.equal(statSync(path).mode & 0o777, 0o600)
      assert.equal(readFileSync(input, "utf8"), request)
      writeFileSync(output, reply)
    }
    rest.at(-1)(null, "")
  }
  syncBuiltinESMExports()
  t.after(() => {
    childProcess.execFile = original
    syncBuiltinESMExports()
  })
  const { launch } = await import("@whenkit/eventkit")
  const ask = () => launch("/test/Whenkit.app", "consent", request)
  assert.equal(await ask(), cancelled)
  assert.deepEqual(commands, ["/usr/bin/codesign", "/usr/bin/open"])
  assert.ok(files.every((path) => !existsSync(path)))
  reply = "x".repeat(65_537)
  await assert.rejects(ask(), /Invalid companion reply size/)
  assert.ok(files.every((path) => !existsSync(path)))
})
