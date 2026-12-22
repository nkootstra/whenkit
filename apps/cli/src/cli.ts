#!/usr/bin/env node
import { connectionCommand, doctor, setupChoices, setupMenu } from "./connections.js"
import { runWithProviders } from "./providers.js"

import { administer, inspectProfiles } from "./profiles.js"
import { newOrExisting } from "./grants.js"
import { accessModes, accessQuestion } from "./access.js"
import { calendarTools } from "./protocol.js"
import { client, readInput, fetchLocal } from "./client.js"
import { listen } from "./server.js"

import { discovery, version } from "./help.js"
import { ClientError, report } from "./errors.js"
import { directRead } from "./direct.js"
import { requestAccess } from "./onboarding.js"

async function serve() {
  const config = newOrExisting()
  if (!config.profiles.length)
    throw new ClientError(
      "Choose calendar access before starting the service.",
      3,
      "setup_required",
      "whenkit setup",
    )
  await runWithProviders(config, listen)
}

async function main(args: string[], json: boolean) {
  if (args[0] === "--json") args = args.length === 1 ? [] : [...args.slice(1), "--json"]
  if (discovery(args, json)) return 0
  const [cmd, action] = args
  const terminal = Boolean(process.stdin.isTTY && process.stderr.isTTY)
  const interactive = terminal && !json
  const plain = args.filter((a) => a !== "--json")
  const nativeApproval = process.platform === "darwin" && process.arch === "arm64"
  const usage = () =>
    new ClientError("Check command options.", 2, "invalid_arguments", "whenkit " + cmd + " --help")
  if (cmd === "capabilities") {
    if (plain.length !== 1) throw usage()
    console.log(
      JSON.stringify({
        version,
        providers: nativeApproval ? ["apple", "ical"] : ["ical"],
        nativeApproval,
        access: accessModes,
        accessQuestion,
        readOnly: true,
        tools: calendarTools.map((tool) => tool.name),
        onboarding: ["status", "setup --dry-run", "discover", "agent add", "mcp install", "doctor"],
      }),
    )
    return 0
  }
  // Empty credentials still select client access. Never fall back to owner permissions.
  const { WHENKIT_TOKEN_FILE: file, WHENKIT_TOKEN: token } = process.env
  const scoped = file !== undefined || token !== undefined
  if (file !== undefined && token !== undefined)
    throw new ClientError(
      "Supply only one client credential.",
      3,
      "credential_conflict",
      "whenkit mcp --help",
    )
  const direct = directRead.bind(null, file)
  const fetch = file !== undefined ? direct : fetchLocal.bind(null, token)
  if (cmd === "status" || (scoped && (cmd === "doctor" || cmd === "discover"))) {
    if (plain.length !== 1) throw usage()
    if (scoped) {
      const result = await fetch("calendars", new URLSearchParams())
      if (!("calendars" in result)) throw Error()
      console.log(
        JSON.stringify(
          cmd === "discover"
            ? result
            : { version, authorized: true, calendarCount: result.calendars.length },
        ),
      )
    } else {
      const config = newOrExisting()
      const connected = config.connections.length > 0
      const personal = config.profiles.some((p) => p.label === "personal")
      const next = config.paused ? "whenkit resume" : personal ? "whenkit today" : "whenkit setup"
      if (json)
        console.log(JSON.stringify({ version, connected, personal, paused: config.paused, next }))
      else
        console.log(
          (config.paused
            ? "Paused."
            : personal
              ? "Personal profile configured."
              : "Setup needed.") +
            " Run " +
            next +
            ".",
        )
    }
    return 0
  }
  if (
    scoped &&
    ((cmd === "mcp" && action === "install") ||
      [
        "agent",
        "discover",
        "connections",
        "setup",
        "connect",
        "disconnect",
        "auth",
        "probe",
        "doctor",
        "pause",
        "resume",
        "serve",
      ].includes(cmd))
  )
    throw new ClientError(
      "This client cannot run owner commands.",
      3,
      "owner_only",
      "whenkit --help",
    )
  if (cmd === "doctor" && json && plain.length === 1) return doctor(newOrExisting(), true)
  if (cmd === "setup" && plain[1] === "--dry-run" && plain.length === 2) {
    const config = newOrExisting()
    console.log(
      JSON.stringify({
        outcome: "preview",
        choices: setupChoices(config, nativeApproval),
        steps: [
          ...(!config.connections.length ? ["connect"] : []),
          "select_calendars",
          "review_permissions",
          "confirm",
        ],
        requiresOwner: true,
        next: "whenkit setup",
      }),
    )
    return 0
  }
  if (
    cmd === "discover" ||
    (cmd === "mcp" && action === "install") ||
    (cmd === "agent" && action === "add" && plain.length > 3)
  ) {
    if (!json) throw usage()
    console.log(JSON.stringify(await requestAccess(plain)))
    return 0
  }
  if (cmd === "agent" && (action === "list" || action === "inspect"))
    return inspectProfiles(plain, json)
  if (cmd === "connections" && plain.length === 1)
    return connectionCommand(plain, interactive, json)
  if (["doctor", "auth", "probe", "connect", "disconnect", "connections"].includes(cmd)) {
    if (json)
      throw new ClientError(
        "This command does not support --json.",
        2,
        "unsupported_format",
        "whenkit " + cmd + " --help",
      )
    return connectionCommand(args, interactive)
  }
  if (["setup", "agent", "pause", "resume"].includes(cmd)) {
    if (!interactive)
      throw new ClientError(
        "Run this command in an interactive terminal without --json.",
        2,
        "interactive_required",
        "whenkit " + cmd + " --help",
      )
    if (cmd === "setup" && args.length === 1) {
      const selection = await setupMenu(nativeApproval)
      return "exit" in selection ? selection.exit : administer(args, selection.subscription)
    }
    return administer(args)
  }
  if (cmd === "serve" && args.length === 1) await serve()
  else if (cmd === "mcp" && args.length === 1) await (await import("./mcp.js")).mcp(fetch)
  else {
    const input = readInput(args)
    await client(input, terminal && process.stdout.isTTY && !scoped ? direct : fetch)
  }
  return 0
}
const args = process.argv.slice(2)
const json = args.includes("--json")
try {
  process.exitCode = await main(args, json)
} catch (error) {
  process.exitCode = report(error, json)
}
