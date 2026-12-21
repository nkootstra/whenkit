import test from "node:test"
import assert from "node:assert/strict"
import childProcess from "node:child_process"
import { syncBuiltinESMExports } from "node:module"
import { connect } from "node:net"
import { once } from "node:events"
import { Effect, ManagedRuntime } from "effect"
import { CalendarReader } from "@whenkit/core"

test(
  "interrupting a queued or active read never sends stale work to the companion",
  { timeout: 6000 },
  async (t) => {
    const first = Promise.withResolvers()
    const requests = []
    const peers = []
    // Replace only macOS launch and verification. Use real local sockets and Effect layers.
    const original = childProcess.execFile
    childProcess.execFile = (command, args, ...rest) => {
      const done = rest.at(-1)
      if (command === "/usr/bin/open") {
        const socket = connect(args.at(-1))
        peers.push(socket)
        socket.on("data", (chunk) => {
          const { id, op } = JSON.parse(chunk.toString())
          requests.push(op)
          const reply = () =>
            socket.write(JSON.stringify({ v: 1, id, status: "ok", calendars: [] }) + "\n")
          if (requests.length === 1) first.resolve(reply)
          else if (op === "inventory") reply()
        })
      }
      done(null, "")
    }
    syncBuiltinESMExports()
    t.after(() => {
      childProcess.execFile = original
      syncBuiltinESMExports()
      for (const peer of peers) peer.destroy()
    })
    const { eventKit } = await import("@whenkit/eventkit")
    const runtime = ManagedRuntime.make(eventKit("/test/Whenkit.app"))
    t.after(() => runtime.dispose())
    const reader = await runtime.runPromise(CalendarReader)
    const active = runtime.runPromise(reader.inventory)
    const reply = await first.promise
    const query = reader.query({ from: 0, to: 10, tz: "UTC" }, [
      { id: "cal", ref: '{"source":"s","calendar":"c"}', agenda: false, locations: false },
    ])
    const queued = new AbortController()
    const skipped = runtime.runPromise(query, { signal: queued.signal })
    await new Promise((resolve) => setImmediate(resolve))
    queued.abort()
    await assert.rejects(skipped)
    reply()
    await active
    const controller = new AbortController()
    const sent = once(peers[0], "data")
    const pending = runtime.runPromise(query, { signal: controller.signal })
    await sent
    const closed = once(peers[0], "close")
    controller.abort()
    await assert.rejects(pending)
    await Promise.race([
      closed,
      new Promise((_, reject) =>
        setTimeout(() => reject(Error("Interrupted reader socket still open")), 750).unref(),
      ),
    ])
    assert.deepEqual(await runtime.runPromise(reader.inventory), [])
    assert.deepEqual(requests, ["inventory", "query", "inventory"])
    assert.equal(peers.length, 2)
  },
)
