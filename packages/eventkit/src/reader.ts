import { isUtf8 } from "node:buffer"
import { createServer, type Socket } from "node:net"
import { mkdtemp, rm } from "node:fs/promises"
import { once } from "node:events"
import { randomUUID } from "node:crypto"

import { verify, execute } from "./companion.js"

async function connect(app: string, signal: AbortSignal) {
  await verify(app)
  signal.throwIfAborted()
  const dir = await mkdtemp("/tmp/whenkit-")
  const path = dir + "/reader"
  let peer: Socket | undefined
  const server = createServer((socket) => {
    socket.on("error", () => socket.destroy())
    if (peer || signal.aborted) socket.destroy()
    else peer = socket
  })
  try {
    server.listen(path)
    await once(server, "listening")
    signal.throwIfAborted()
    const connected = once(server, "connection", {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    })
    await Promise.all([
      connected,
      execute("/usr/bin/open", ["-n", "-g", app, "--args", "reader", path], {
        timeout: 5000,
        signal,
      }),
    ])
    signal.throwIfAborted()
    if (!peer) throw Error("Reader unavailable")
    return peer
  } catch (error) {
    peer?.destroy()
    throw error
  } finally {
    server.close()
    await rm(dir, { recursive: true, force: true })
  }
}

function exchange(socket: Socket, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    const timeout = setTimeout(() => socket.destroy(), 5000)
    function finish() {
      clearTimeout(timeout)
      socket.off("data", receive)
      socket.off("close", closed)
    }
    function closed() {
      finish()
      reject(new Error("Reader disconnected"))
    }
    function receive(chunk: Buffer) {
      size += chunk.length
      if (size > 4194305) return socket.destroy()
      chunks.push(chunk)
      const newline = chunk.indexOf(10)
      if (newline < 0) return
      const frame = Buffer.concat(chunks, size)
      if (newline !== chunk.length - 1 || !isUtf8(frame)) return socket.destroy()
      finish()
      resolve(frame.toString())
    }
    socket.once("close", closed)
    socket.on("data", receive)
    socket.write(request + "\n")
  })
}

export class Bridge {
  constructor(private readonly app: string) {}
  private socket?: Socket
  private closed = false

  close() {
    this.closed = true
    this.socket?.destroy()
  }

  async request(input: object, signal: AbortSignal) {
    signal.throwIfAborted()
    if (this.closed) throw Error("Reader closed")
    const id = randomUUID()
    const request = JSON.stringify({ ...input, v: 1, id })
    if (Buffer.byteLength(request) >= 262144) throw Error("Request too large")
    const socket =
      this.socket && !this.socket.destroyed ? this.socket : await connect(this.app, signal)
    const abort = () => socket.destroy()
    try {
      signal.throwIfAborted()
      if (this.closed) throw Error("Reader closed")
      this.socket = socket
      signal.addEventListener("abort", abort, { once: true })
      return { id, frame: await exchange(socket, request) }
    } catch (error) {
      socket.destroy()
      throw error
    } finally {
      signal.removeEventListener("abort", abort)
    }
  }
}
