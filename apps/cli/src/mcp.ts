import { version } from "./help.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod"
import { Temporal } from "@js-temporal/polyfill"
import { inCalendarZone } from "@whenkit/core"
import { calendarTools } from "./tools.js"
import { toolFields, responses, type FetchCalendar } from "./protocol.js"
import { ClientError } from "./errors.js"

const longest = (31 * 24 + 1) * 3600000
// Say what is wrong, so an agent can correct the call instead of giving up.
export function checkQuery(params: URLSearchParams) {
  const invalid = (message: string) => new ClientError(message, 2, "invalid_request")
  const tz = params.get("tz")
  if (tz !== null) {
    try {
      inCalendarZone(Temporal.Now.instant(), tz)
    } catch {
      throw invalid("Use a named time zone, such as Europe/Amsterdam.")
    }
  }
  const length = Date.parse(params.get("to") ?? "") - Date.parse(params.get("from") ?? "")
  if (length <= 0) throw invalid("The end must be later than the start.")
  if (length > longest)
    throw invalid("Ask for at most 31 days at a time. Split a longer range into several calls.")
}

export async function mcp(fetch: FetchCalendar) {
  const server = new McpServer(
    { name: "whenkit", version },
    {
      instructions:
        "Whenkit reads the user's own calendars. Use it for any question about their schedule, meetings, events or free time, even if they do not name it.",
    },
  )
  for (const { name, route, description } of calendarTools) {
    server.registerTool(
      name,
      {
        description,
        inputSchema: z.strictObject(toolFields[route]),
        outputSchema: responses[route],
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      },
      async (input, { signal }) => {
        const params = new URLSearchParams()
        for (const [k, v] of Object.entries(input)) if (v !== undefined) params.set(k, String(v))
        try {
          checkQuery(params)
          const data = await fetch(route, params, signal)
          return {
            content: [{ type: "text", text: JSON.stringify(data) }],
            structuredContent: data,
          }
        } catch (error) {
          const message =
            error instanceof ClientError
              ? (error.forAgent ?? error.message)
              : "Whenkit unavailable. Availability unknown."
          return { isError: true, content: [{ type: "text", text: message }] }
        }
      },
    )
  }
  await server.connect(new StdioServerTransport())
}
