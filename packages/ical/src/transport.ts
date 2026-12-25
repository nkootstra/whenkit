import { lookup } from "node:dns/promises"
import { get } from "node:https"
import { isIP } from "node:net"
import ipaddr from "ipaddr.js"

export const maxBytes = 2 * 1024 * 1024
export function subscriptionUrl(value: string) {
  const url = new URL(value.replace(/^webcal:\/\//i, "https://"))
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    isIP(url.hostname) ||
    url.hostname.startsWith("[") ||
    !url.hostname.includes(".") ||
    url.hostname.endsWith(".local")
  )
    throw Error()
  return url
}

export async function download(value: string, signal: AbortSignal) {
  const url = subscriptionUrl(value)
  const addresses = await lookup(url.hostname, { all: true, order: "ipv4first" })
  if (
    !addresses.length ||
    addresses.some(
      ({ address, family }) =>
        ipaddr.parse(address).range() !== "unicast" || (family === 6 && !/^[23]/i.test(address)),
    )
  )
    throw Error()
  signal.throwIfAborted()
  // Pin the checked address while retaining the original TLS and HTTP host.
  return new Promise<string>((resolve, reject) => {
    const request = get(
      {
        hostname: addresses[0].address,
        servername: url.hostname,
        path: url.pathname + url.search,
        headers: { Host: url.hostname, "Cache-Control": "no-cache" },
        agent: false,
        signal,
      },
      (response) => {
        response.on("error", reject)
        if (response.statusCode !== 200) {
          response.destroy()
          reject(Error())
          return
        }
        const chunks: Buffer[] = []
        let size = 0
        response.on("data", (chunk: Buffer) => {
          size += chunk.length
          if (size > maxBytes) response.destroy(Error())
          else chunks.push(chunk)
        })
        response.on("end", () => {
          try {
            resolve(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))
          } catch {
            reject(Error())
          }
        })
      },
    )
    request.on("error", reject)
  })
}

// For a session with several reads. A download can take seconds, and many calendar services give
// no way to ask whether a feed changed. A failed download is never kept.
export function keepDownloads(ttl = 60_000, load = download) {
  const kept = new Map<string, Promise<string>>()
  return (url: string) => {
    const found = kept.get(url)
    if (found) return found
    const text = load(url, AbortSignal.timeout(8000))
    const forget = () => {
      if (kept.get(url) === text) kept.delete(url)
    }
    kept.set(url, text)
    setTimeout(forget, ttl).unref()
    text.catch(forget)
    return text
  }
}
