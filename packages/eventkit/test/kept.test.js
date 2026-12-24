import test from "node:test"
import assert from "node:assert/strict"
import childProcess from "node:child_process"
import { syncBuiltinESMExports } from "node:module"
import { connect } from "node:net"
import { once } from "node:events"
import { createInterface } from "node:readline"
import { Effect } from "effect"
import { CalendarReader } from "@whenkit/core"

test("a kept reader serves several calls, survives its app closing and never repeats a change", async (t) => {
  const peers = []
  const requests = []
  let broken = false
  const original = childProcess.execFile
  childProcess.execFile = (command, args, ...rest) => {
    if (broken) return rest.at(-1)(Error("No reader"))
    if (command === "/usr/bin/open") {
      const socket = connect(args.at(-1))
      peers.push(socket)
      createInterface({ input: socket }).on("line", (line) => {
        const { id, op } = JSON.parse(line)
        requests.push(op)
        // The app dies during a change, when it may have saved already.
        if (op === "change") return socket.destroy()
        const result = op === "add" ? { reply: { v: 1, status: "ask" } } : { calendars: [] }
        socket.write(JSON.stringify({ v: 1, id, status: "ok", ...result }) + "\n")
      })
    }
    rest.at(-1)(null, "")
  }
  syncBuiltinESMExports()
  t.after(() => {
    childProcess.execFile = original
    syncBuiltinESMExports()
    for (const peer of peers) peer.destroy()
  })
  const { keepEventKit } = await import("@whenkit/eventkit")
  const { layer, change } = keepEventKit("/test/Whenkit.app", 100)
  const list = () =>
    Effect.runPromise(CalendarReader.use((r) => r.inventory).pipe(Effect.provide(layer)))
  await list()
  await list()
  assert.equal(JSON.parse(await change("add", {})).status, "ask")
  assert.equal(peers.length, 1)
  await assert.rejects(change("change", {}))
  assert.deepEqual(requests, ["inventory", "inventory", "add", "change"])
  await list()
  assert.equal(peers.length, 2)
  // Closes by itself when nobody asks anything.
  await once(peers[1], "close")
  await list()
  assert.equal(peers.length, 3)
  // A reader that never started cannot have changed anything, so a window is still possible.
  await once(peers[2], "close")
  broken = true
  assert.equal(JSON.parse(await change("add", {})).status, "ask")
})
