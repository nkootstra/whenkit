import assert from "node:assert/strict"
import dns from "node:dns/promises"
import https from "node:https"
import { syncBuiltinESMExports } from "node:module"
import { Readable } from "node:stream"
import { test } from "node:test"
import { download } from "@whenkit/ical"

const url = "https://calendar.example/shared.ics?token=test"
const publicAddress = { address: "93.184.216.34", family: 4 }

function network(
  t,
  { addresses = [publicAddress], status = 200, chunks = [Buffer.from("calendar")] } = {},
) {
  t.mock.method(dns, "lookup", async () => addresses)
  const get = t.mock.method(https, "get", (_, respond) => {
    const response = Readable.from(chunks)
    response.statusCode = status
    response.headers = { location: "https://other.example/" }
    queueMicrotask(() => respond(response))
    return response
  })
  syncBuiltinESMExports()
  t.after(() => {
    t.mock.restoreAll()
    syncBuiltinESMExports()
  })
  return get.mock
}

test("download pins the checked address and preserves the TLS name and feed URL", async (t) => {
  const requests = network(t)
  const signal = new AbortController().signal
  assert.equal(await download(url, signal), "calendar")
  const [options] = requests.calls[0].arguments
  assert.equal(options.hostname, publicAddress.address)
  assert.equal(options.servername, "calendar.example")
  assert.equal(options.headers.Host, "calendar.example")
  assert.equal(options.path, "/shared.ics?token=test")
  assert.equal(options.signal, signal)
})

test("one private address in a mixed DNS answer prevents any request", async (t) => {
  const requests = network(t, { addresses: [publicAddress, { address: "10.0.0.1", family: 4 }] })
  await assert.rejects(download(url, new AbortController().signal))
  assert.equal(requests.callCount(), 0)
})

for (const [reason, fixture] of [
  ["redirect", { status: 302 }],
  ["invalid UTF-8", { chunks: [Buffer.from([0xff])] }],
  ["more than 2 MiB across chunks", { chunks: [Buffer.alloc(2 * 1024 * 1024), Buffer.from("x")] }],
]) {
  test("download rejects " + reason, async (t) => {
    const requests = network(t, fixture)
    await assert.rejects(download(url, new AbortController().signal))
    assert.equal(requests.callCount(), 1)
  })
}
