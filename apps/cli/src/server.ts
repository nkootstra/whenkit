import { once } from "node:events"
import { lstatSync, unlinkSync } from "node:fs"
import { createServer, type IncomingMessage, type RequestListener } from "node:http"
import { Temporal } from "@js-temporal/polyfill"
import { Effect, Result } from "effect"
import { CalendarReader, read, type Query, type Route } from "@whenkit/core"
import { type Config, digest, load, socketPath } from "./grants.js"
import { publicGrant } from "./access.js"
import type { remember } from "./own.js"
import { localZone } from "./zone.js"

import { host, port, origin, responses, toolFields } from "./protocol.js"
const errors = { invalid_request: 400, forbidden: 403, too_large: 422, coverage_incomplete: 503 }

function instant(value: string | null) {
  if (!value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value))
    return NaN
  try {
    return Temporal.Instant.from(value).epochMilliseconds
  } catch {
    return NaN
  }
}

function query(route: Route, params: URLSearchParams, tz: string): Query {
  const whole = (name: string) => {
    const value = params.get(name)
    return value === null ? undefined : /^\d+$/.test(value) ? Number(value) : NaN
  }
  return {
    route,
    from: instant(params.get("from")),
    to: instant(params.get("to")),
    tz: params.get("tz") ?? tz,
    calendars: params.get("calendars")?.split(","),
    durationMinutes: whole("durationMinutes"),
    bufferMinutes: whole("bufferMinutes"),
    limit: whole("limit"),
    between: params.get("between") ?? undefined,
    // The core checks the names.
    weekdays: params.get("weekdays")?.split(",") as Query["weekdays"],
    search: params.get("search") ?? undefined,
  }
}

function validRequest(req: IncomingMessage) {
  const h = req.headers
  return (
    h.host === host + ":" + (req.socket.localPort ?? port) &&
    h.origin === undefined &&
    h["transfer-encoding"] === undefined &&
    (h["content-length"] ?? "0") === "0" &&
    req.url?.startsWith("/v1/") &&
    !req.url.includes("#") &&
    (req.headersDistinct.authorization?.length ?? 0) <= 1
  )
}

export const readProfile = Effect.fn("Whenkit.readProfile")(function* (
  profile: Config["profiles"][number],
  route: string,
  params: URLSearchParams,
  tz: string,
  // Gives an event an ID that its agent can use to change it.
  identify?: (key: string, event: Parameters<typeof remember>[2]) => string,
) {
  let response
  if (route === "calendars") {
    if (params.size) return { error: "invalid_request" } as const
    response = {
      calendars: profile.grants.map(publicGrant),
    }
  } else {
    if (route !== "events" && route !== "free" && route !== "busy")
      return { error: "not_found" } as const
    for (const key of params.keys()) {
      if (!Object.hasOwn(toolFields[route], key) || params.getAll(key).length !== 1)
        return { error: "invalid_request" } as const
    }
    const result = yield* Effect.result(read(profile.grants, query(route, params, tz)))
    if (Result.isFailure(result)) {
      const { code, connection } = result.failure
      return { error: code, connection } as const
    }
    response = result.success
    if ("events" in response)
      response = {
        ...response,
        events: response.events.map(({ key, ...event }) =>
          key && identify ? { id: identify(key, event), ...event } : event,
        ),
      }
  }
  return { data: responses[route].parse(response) } as const
})
export function handler(reader: typeof CalendarReader.Service, config = load) {
  const limits = new Map<string, { until: number; count: number }>()
  const handle: RequestListener = async (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8")
    res.setHeader("Cache-Control", "no-store")
    const fail = (status: number, code: string) => {
      res.writeHead(status)
      res.end(JSON.stringify({ error: { code, retryable: status === 429 } }))
    }
    const controller = new AbortController()
    const disconnect = () => controller.abort()
    // A request can finish uploading before the client disconnects. Watch the response.
    res.once("close", disconnect)
    try {
      if (!validRequest(req)) return fail(400, "invalid_request")
      if (req.method !== "GET") return fail(405, "method_not_allowed")
      const token = /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(req.headers.authorization ?? "")?.[1]
      if (!token) return fail(401, "unauthorized")
      const initial = config()
      const hash = digest(token)
      const profile = initial.profiles.find((p) => !p.credential && p.digest === hash)
      if (!profile) return fail(401, "unauthorized")
      if (initial.paused) return fail(503, "paused")
      const now = Date.now()
      for (const [id, bucket] of limits) if (bucket.until <= now) limits.delete(id)
      const bucket = limits.get(hash) ?? { until: now + 60000, count: 0 }
      limits.set(hash, bucket)
      if (++bucket.count > 60) {
        res.setHeader("Retry-After", Math.ceil((bucket.until - now) / 1000))
        return fail(429, "rate_limited")
      }
      const url = new URL(req.url ?? "", "http://127.0.0.1")
      const route = url.pathname.slice(4)
      const params = url.searchParams
      if (url.pathname !== "/v1/" + route) return fail(400, "invalid_request")
      const result = await Effect.runPromise(
        readProfile(profile, route, params, localZone()).pipe(
          Effect.provideService(CalendarReader, reader),
        ),
        { signal: controller.signal },
      )
      if (result.error)
        return fail(result.error === "not_found" ? 404 : errors[result.error], result.error)
      const body = JSON.stringify(result.data)
      if (Buffer.byteLength(body) > 1048576) return fail(422, "too_large")
      const current = config()
      if (current.paused || current.revision !== initial.revision)
        return fail(503, "coverage_incomplete")
      res.end(body)
    } catch {
      if (!res.destroyed) fail(503, "coverage_incomplete")
    } finally {
      res.off("close", disconnect)
    }
  }
  return handle
}

export function localServer(handle: RequestListener) {
  const server = createServer(
    { headersTimeout: 5000, requestTimeout: 10000, maxHeaderSize: 8192 },
    handle,
  )
  server.setTimeout(15000)
  return server
}

function scopedServer(handle: RequestListener) {
  return Effect.acquireRelease(
    Effect.sync(() => localServer(handle)),
    (server) =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void))
        server.closeAllConnections()
      }),
  )
}

const waitForShutdown = Effect.callback<void>((resume) => {
  function cleanup() {
    process.off("SIGTERM", stop)
    process.off("SIGINT", stop)
  }
  function stop() {
    cleanup()
    resume(Effect.void)
  }
  process.once("SIGTERM", stop)
  process.once("SIGINT", stop)
  console.error("Whenkit listening on " + origin)
  return Effect.sync(cleanup)
})

export const listen = Effect.scoped(
  Effect.gen(function* () {
    const handle = handler(yield* CalendarReader)
    const http = yield* scopedServer(handle)
    yield* Effect.tryPromise(async (signal) => {
      http.listen(port, host)
      await once(http, "listening", { signal })
    })
    const local = yield* scopedServer(handle)
    yield* Effect.tryPromise(async (signal) => {
      // Only the TCP listener owner can reclaim a stale socket.
      if (lstatSync(socketPath, { throwIfNoEntry: false })?.isSocket()) unlinkSync(socketPath)
      local.listen(socketPath)
      await once(local, "listening", { signal })
    })
    yield* waitForShutdown
  }),
)
