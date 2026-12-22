import { inCalendarZone } from "@whenkit/core"
import { Temporal } from "@js-temporal/polyfill"
import { parseArgs } from "node:util"
import { get, type IncomingMessage } from "node:http"
import { host, port, responses, type Endpoint, type FetchCalendar } from "./protocol.js"
import { clientSocket } from "./grants.js"
import { accessMode } from "./access.js"

import { ClientError } from "./errors.js"
import { render, text } from "./render.js"
export async function fetchLocal(
  token: string | undefined,
  route: Endpoint,
  query: URLSearchParams,
  signal?: AbortSignal,
) {
  if (!token || !/^[a-zA-Z0-9_-]{43}$/.test(token))
    throw new ClientError(
      "Set WHENKIT_TOKEN for this client. Use an interactive terminal for personal access.",
      3,
      "missing_token",
      "whenkit setup",
    )
  // The private socket prevents an unrelated process on the loopback port from receiving the token.
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    get(
      {
        socketPath: clientSocket(),
        path: "/v1/" + route + "?" + query,
        agent: false,
        headers: { host: host + ":" + port, authorization: "Bearer " + token },
        signal: AbortSignal.any([AbortSignal.timeout(12000), ...(signal ? [signal] : [])]),
      },
      resolve,
    ).on("error", reject)
  }).catch(() => {
    throw new ClientError(
      "Cannot reach the local service. Start it in another terminal.",
      4,
      "service_unavailable",
      "whenkit serve",
    )
  })
  if (response.statusCode !== 200) {
    response.resume()
    const code = response.statusCode
    if (code === 429)
      throw new ClientError(
        "Request limit reached. Wait one minute and retry.",
        4,
        "rate_limited",
        "whenkit calendars",
      )
    if (code === 401 || code === 403)
      throw new ClientError(
        "Access denied. Check your token and calendar grants.",
        3,
        "access_denied",
        "whenkit calendars",
      )
    if (code === 400) throw new ClientError("Invalid calendar query.", 2)
    if (code === 422) throw new ClientError("Too many results. Request a shorter window.", 4)
    throw new ClientError("Availability unknown. Check the Whenkit service and calendar access.", 4)
  }
  let size = 0
  const body: Buffer[] = []
  for await (const chunk of response) {
    size += chunk.length
    if (size > 1048576) throw Error("Invalid response")
    body.push(chunk)
  }
  return responses[route].parse(JSON.parse(Buffer.concat(body).toString()))
}

function invalid(): never {
  throw new ClientError("Invalid arguments.", 2)
}

export function argumentsFor(
  args: string[],
  now = Temporal.Now.instant(),
): { route: Endpoint; query: URLSearchParams; json?: boolean; buffer?: number } {
  const [command, ...flags] = args
  const { values, tokens } = parseArgs({
    tokens: true,
    args: flags,
    options: {
      json: { type: "boolean" },
      tomorrow: { type: "boolean" },
      between: { type: "string" },
      buffer: { type: "string" },
      duration: { type: "string" },
      tz: { type: "string" },
      calendars: { type: "string" },
    },
  })
  if (tokens.filter((t) => t.kind === "option").length !== Object.keys(values).length) invalid()
  if (command === "calendars") {
    if (Object.keys(values).some((k) => k !== "json")) invalid()
    return { route: command, query: new URLSearchParams(), json: values.json }
  }
  const timed = command === "busy" || command === "free"
  if (!timed && !["today", "tomorrow", "next", "week"].includes(command)) invalid()
  if (!timed && (values.tomorrow || values.between !== undefined)) invalid()
  const tz = values.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  let local
  try {
    local = inCalendarZone(now, tz)
  } catch {
    throw new ClientError(
      "Use a named time zone, such as Europe/Amsterdam.",
      2,
      "invalid_timezone",
      "whenkit today --tz Europe/Amsterdam",
    )
  }
  const tomorrow = values.tomorrow || command === "tomorrow"
  let date = (tomorrow ? local.add({ days: 1 }) : local).toPlainDate()
  if (command === "week") date = date.subtract({ days: date.dayOfWeek - 1 })
  // Resolve each boundary independently because a local day can start after midnight.
  let from = command === "next" ? local : date.toZonedDateTime(tz)
  let to =
    command === "next"
      ? local.add({ days: 7 })
      : date.add({ days: command === "week" ? 7 : 1 }).toZonedDateTime(tz)
  if (values.between !== undefined) {
    try {
      const match = /^(\d\d:\d\d)-(\d\d:\d\d)$/.exec(values.between)
      if (!match) invalid()
      const time = (t: string) =>
        date.toPlainDateTime(t).toZonedDateTime(tz, { disambiguation: "reject" })
      to = time(match[2])
      from = time(match[1])
      if (from.epochMilliseconds >= to.epochMilliseconds) invalid()
    } catch {
      throw new ClientError(
        "Choose a valid time range with the start before the end.",
        2,
        "invalid_range",
        "whenkit " +
          command +
          (command === "free" ? " --duration 30m" : "") +
          " --between 09:00-17:00",
      )
    }
  }
  const iso = (t: typeof from) => t.toInstant().toString({ smallestUnit: "millisecond" })
  const query = new URLSearchParams({ from: iso(from), to: iso(to), tz })
  if (values.calendars !== undefined) query.set("calendars", values.calendars)
  let buffer = 0
  if (command === "free") {
    const duration = (key: "buffer" | "duration") => {
      const match = /^([1-9]\d*)(m|h)$/.exec(values[key] ?? "")
      const minutes = match ? Number(match[1]) * (match[2] === "h" ? 60 : 1) : NaN
      if (!Number.isSafeInteger(minutes) || minutes > 1440)
        throw new ClientError(
          "Specify --" + key + " in minutes or hours, up to 24h.",
          2,
          values[key] === undefined ? "missing_" + key : "invalid_" + key,
          "whenkit free --duration 30m",
        )
      return minutes
    }
    query.set("durationMinutes", String(duration("duration")))
    if (values.buffer !== undefined) buffer = duration("buffer")
  } else if (values.duration !== undefined || values.buffer !== undefined) invalid()
  return { route: timed ? command : "events", query, json: values.json, buffer }
}

export function readInput(args: string[]) {
  try {
    return { command: args[0], ...argumentsFor(args) }
  } catch (error) {
    if (error instanceof ClientError && error.code !== "invalid_arguments") throw error
    throw new ClientError(
      "Check the options for this command.",
      2,
      "invalid_arguments",
      "whenkit " + args[0] + " --help",
    )
  }
}
export async function client(input: ReturnType<typeof readInput>, fetch: FetchCalendar) {
  const { command, route, query, json, buffer } = input
  const data = buffer ? await bufferedFree(fetch, query, buffer) : await fetch(route, query)
  if (json && command !== "next") {
    console.log(JSON.stringify(data))
    return
  }
  if ("calendars" in data) {
    for (const c of data.calendars) console.log(text([c.alias, accessMode(c), c.id].join("  ")))
    return
  }
  const inventory = json ? undefined : await fetch("calendars", new URLSearchParams())
  const selected = query.get("calendars")?.split(",")
  const calendars =
    inventory && "calendars" in inventory
      ? inventory.calendars.filter((c) => !selected || selected.includes(c.id))
      : []
  render(command, query, data, calendars, !!json, buffer)
}

async function bufferedFree(fetch: FetchCalendar, query: URLSearchParams, minutes: number) {
  // Include busy times just outside the requested window before trimming each gap.
  const from = Temporal.Instant.from(query.get("from")!)
  const to = Temporal.Instant.from(query.get("to")!)
  const params = new URLSearchParams(query)
  params.set("from", from.subtract({ minutes }).toString({ smallestUnit: "millisecond" }))
  params.set("to", to.add({ minutes }).toString({ smallestUnit: "millisecond" }))
  const data = await fetch("free", params)
  if (!("free" in data)) throw Error()
  const free = data.free.flatMap((gap) => {
    const start = Temporal.ZonedDateTime.from(gap.start + "[" + data.tz + "]").add({
      minutes,
    })
    const end = Temporal.ZonedDateTime.from(gap.end + "[" + data.tz + "]").subtract({
      minutes,
    })
    return end.epochMilliseconds - start.epochMilliseconds >=
      Number(query.get("durationMinutes")) * 60000
      ? [
          {
            start: start.toString({ timeZoneName: "never" }),
            end: end.toString({ timeZoneName: "never" }),
          },
        ]
      : []
  })
  return { ...data, free }
}
