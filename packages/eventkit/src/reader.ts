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

class Disconnected extends Error {}
// The reader did not start, so it never got the request.
export class Unsent extends Error {}

function exchange(socket: Socket, request: string, patience: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    let late = false
    const timeout = setTimeout(() => {
      late = true
      socket.destroy()
    }, patience)
    function finish() {
      clearTimeout(timeout)
      socket.off("data", receive)
      socket.off("close", closed)
    }
    function closed() {
      finish()
      reject(late || size ? new Error("Reader failed") : new Disconnected())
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
  // With idle, the reader stays open between requests and closes after that many milliseconds.
  constructor(
    private readonly app: string,
    private readonly idle?: number,
  ) {}
  private socket?: Socket
  private closed = false
  private quiet?: NodeJS.Timeout

  close() {
    this.closed = true
    this.socket?.destroy()
  }

  private rest(socket: Socket) {
    if (this.idle === undefined) return
    // An open reader must not keep a finished session alive.
    socket.unref()
    this.quiet = setTimeout(() => socket.destroy(), this.idle).unref()
  }

  // A change is never sent twice, because the first try may have reached the calendar.
  async request(input: object, signal: AbortSignal, change = false) {
    signal.throwIfAborted()
    if (this.closed) throw Error("Reader closed")
    const id = randomUUID()
    const request = JSON.stringify({ ...input, v: 1, id })
    if (Buffer.byteLength(request) >= 262144) throw Error("Request too large")
    clearTimeout(this.quiet)
    const kept = this.socket && !this.socket.destroyed ? this.socket.ref() : undefined
    try {
      return { id, frame: await this.send(kept, request, signal, change ? 30_000 : 5000) }
    } catch (error) {
      // A reader that closed while nobody used it says nothing about the calendar. Open a new one.
      if (change || !kept || !(error instanceof Disconnected) || signal.aborted || this.closed)
        throw error
      return { id, frame: await this.send(undefined, request, signal, 5000) }
    }
  }

  private async send(
    open: Socket | undefined,
    request: string,
    signal: AbortSignal,
    patience: number,
  ) {
    const socket =
      open ??
      (await connect(this.app, signal).catch((cause) => {
        throw new Unsent("Reader unavailable", { cause })
      }))
    const abort = () => socket.destroy()
    try {
      signal.throwIfAborted()
      if (this.closed) throw Error("Reader closed")
      this.socket = socket
      signal.addEventListener("abort", abort, { once: true })
      const frame = await exchange(socket, request, patience)
      this.rest(socket)
      return frame
    } catch (error) {
      socket.destroy()
      throw error
    } finally {
      signal.removeEventListener("abort", abort)
    }
  }
}
