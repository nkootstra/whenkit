#!/usr/bin/env node
import { accessModes, accessQuestion, clientIds, nativeApproval } from "./access.js"
import { calendarTools } from "./tools.js"
import { discovery, version } from "./help.js"
import { ClientError, invalidOptions, report } from "./errors.js"

async function main(args: string[], json: boolean) {
  const plain = args.filter((arg) => arg !== "--json")
  const [cmd] = plain
  if (args.length - plain.length > 1) throw new ClientError("Supply --json only once.", 2)
  if (args[0] === "--json") args = plain.length ? [...plain, "--json"] : []
  if (discovery(args, json)) return 0
  if (cmd === "capabilities") {
    if (plain.length !== 1) throw invalidOptions(cmd)
    console.log(
      JSON.stringify({
        version,
        providers: nativeApproval ? ["apple", "ical"] : ["ical"],
        nativeApproval,
        access: accessModes,
        accessQuestion,
        clients: clientIds,
        readOnly: !nativeApproval,
        tools: calendarTools.map((tool) => tool.name),
        onboarding: ["status", "setup --dry-run", "discover", "agent add", "mcp install", "doctor"],
      }),
    )
    return 0
  }
  if (cmd === "demo") {
    if (args.length !== 1) throw invalidOptions(cmd)
    await (await import("./demo.js")).demo()
    return 0
  }
  const { execute } = await import("./commands.js")
  return execute(args, plain, json)
}

const args = process.argv.slice(2)
const json = args.includes("--json")
try {
  process.exitCode = await main(args, json)
} catch (error) {
  process.exitCode = report(error, json)
}
