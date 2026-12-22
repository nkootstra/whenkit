import type { readInput } from "./reads.js"
import { Temporal } from "@js-temporal/polyfill"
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
