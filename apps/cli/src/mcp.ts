import { version } from "./help.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod"
import { calendarTools } from "./tools.js"
import { toolFields, responses, type FetchCalendar } from "./protocol.js"
import { ClientError } from "./errors.js"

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
          const data = await fetch(route, params, signal)
          return {
            content: [{ type: "text", text: JSON.stringify(data) }],
            structuredContent: data,
          }
        } catch (error) {
          const message =
            error instanceof ClientError
              ? error.message
              : "Whenkit unavailable. Availability unknown."
          return { isError: true, content: [{ type: "text", text: message }] }
        }
      },
    )
  }
  await server.connect(new StdioServerTransport())
}
