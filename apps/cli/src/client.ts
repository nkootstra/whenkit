import type { readInput } from "./reads.js"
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
  const data = await fetch(route, query)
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
