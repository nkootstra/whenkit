#!/usr/bin/env node
import { connectionCommand, providers, doctor, setupChoices, setupMenu } from "./providers.js"
import { once } from "node:events"
import { CalendarReader } from "@whenkit/core"
import { Effect } from "effect"

import { lstatSync, unlinkSync } from "node:fs"
import {
  accessModes,
  accessQuestion,
  administer,
  socketPath,
  newOrExisting,
  inspectProfiles,
} from "./grants.js"
import { origin, host, port } from "./protocol.js"
import { client, ClientError, readInput, fetchLocal } from "./client.js"
import { localServer, handler } from "./server.js"

import { discovery, version } from "./help.js"
import { report } from "./errors.js"
import { directRead } from "./direct.js"
import { inventory, requestAccess } from "./onboarding.js"

async function serve() {
  const config = newOrExisting()
  if (!config.profiles.length)
    throw new ClientError(
      "Choose calendar access before starting the service.",
      3,
      "setup_required",
      "whenkit setup",
    )
  await Effect.runPromise(
    CalendarReader.use((reader) => Effect.tryPromise(() => listen(reader))).pipe(
      Effect.provide(providers(config)),
    ),
  )
}

async function listen(reader: typeof CalendarReader.Service) {
  const handle = handler(reader)
  const http = localServer(handle)
  const local = localServer(handle)
  try {
    http.listen(port, host)
    await once(http, "listening")
    // Only the process that owns the TCP listener can reclaim a stale socket.
    if (lstatSync(socketPath, { throwIfNoEntry: false })?.isSocket()) unlinkSync(socketPath)
    local.listen(socketPath)
    await once(local, "listening")
    console.error("Whenkit listening on " + origin)
    await new Promise<void>((resolve) => {
      process.once("SIGTERM", resolve)
      process.once("SIGINT", resolve)
    })
  } finally {
    for (const server of [http, local]) {
      if (server.listening) server.close()
      server.closeAllConnections()
    }
  }
}

async function main(args: string[], json: boolean) {
  if (args[0] === "--json") args = args.length === 1 ? [] : [...args.slice(1), "--json"]
  if (discovery(args, json)) return 0
  const [cmd, action] = args
  const terminal = Boolean(process.stdin.isTTY && process.stderr.isTTY)
  const interactive = terminal && !json
  const plain = args.filter((a) => a !== "--json")
  const file = process.env.WHENKIT_TOKEN_FILE !== undefined
  const token = process.env.WHENKIT_TOKEN !== undefined
  const scoped = file || token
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
        tools: ["list_calendars", "list_events", "get_busy_intervals", "find_free_time"],
        onboarding: ["status", "setup --dry-run", "discover", "agent add", "mcp install", "doctor"],
      }),
    )
    return 0
  }
  if (file && token)
    throw new ClientError(
      "Supply only one client credential.",
      3,
      "credential_conflict",
      "whenkit mcp --help",
    )
  const fetch = file ? directRead : fetchLocal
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
      return "exit" in selection
        ? selection.exit
        : administer(args, inventory, selection.subscription)
    }
    return administer(args, inventory)
  }
  if (cmd === "serve" && args.length === 1) await serve()
  else if (cmd === "mcp" && args.length === 1) await (await import("./mcp.js")).mcp(fetch)
  else {
    const input = readInput(args)
    await client(input, terminal && process.stdout.isTTY && !scoped ? directRead : fetch)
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
