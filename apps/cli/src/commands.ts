import { addedCommand } from "./events.js"
import { agentTools, changesCommand } from "./changes.js"
import { nativeApproval } from "./access.js"
import { connectionCommand, doctor, setupChoices, setupMenu } from "./connections.js"
import { keepProviders, runWithProviders } from "./providers.js"
import { administer, inspectProfiles } from "./profiles.js"
import { newOrExisting } from "./grants.js"
import { readInput } from "./reads.js"
import { client, fetchLocal } from "./client.js"
import { listen } from "./server.js"
import { ClientError, invalidOptions, notConnected } from "./errors.js"
import { directRead } from "./direct.js"
import { changeAccess, describeAccess, requestAccess, terminalConsent } from "./onboarding.js"
import { version } from "./help.js"
import { cli } from "./invocation.js"
import { clientTitle } from "./clients.js"
import { isReadCommand } from "./read-commands.js"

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

export async function execute(args: string[], plain: string[], json: boolean) {
  const [cmd, action] = plain
  const terminal = Boolean(process.stdin.isTTY && process.stderr.isTTY)
  const interactive = terminal && !json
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
    if (plain.length !== 1) throw invalidOptions(cmd)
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
      else {
        const agents = config.profiles.flatMap((p) => (p.client ? [clientTitle(p.client)] : []))
        const command = next.replace("whenkit", cli)
        console.log(
          config.paused
            ? "Paused. Run " + command + "."
            : personal
              ? "Personal profile configured. Run " + command + "."
              : agents.length
                ? agents.join(" and ") +
                  " can read your calendars. To read them in the terminal too, run " +
                  command +
                  " and open Calendars and more…."
                : "Setup needed. Run " + command + ".",
        )
      }
    }
    return 0
  }
  if (isReadCommand(cmd)) {
    await client(readInput(args), terminal && process.stdout.isTTY && !scoped ? direct : fetch)
    return 0
  }
  if (cmd === "mcp" && action !== "install") {
    if (args.length !== 1) throw invalidOptions(cmd)
    const { mcp } = await import("./mcp.js")
    keepProviders()
    await mcp(scoped ? fetch : notConnected, file !== undefined ? agentTools(file) : undefined)
    return 0
  }
  if (scoped)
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
    const readable = !json && cmd === "mcp" && plain.some((a) => /^--client(=|$)/.test(a))
    if (!json && !readable) throw invalidOptions(cmd)
    const result = await (readable && interactive && !nativeApproval
      ? requestAccess(plain, terminalConsent)
      : requestAccess(plain))
    console.log(readable ? describeAccess(result) : JSON.stringify(result))
    return 0
  }
  if (cmd === "added") return addedCommand(plain, json, interactive)
  if (cmd === "changes") return changesCommand(plain, json, interactive)
  if (cmd === "agent" && (action === "list" || action === "inspect"))
    return inspectProfiles(plain, json, interactive)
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
    if (
      action === "edit" &&
      plain.length === 3 &&
      newOrExisting().profiles.some((p) => p.label === plain[2] && p.client)
    )
      return changeAccess(plain[2])
    return administer(args)
  }
  if (cmd === "serve" && args.length === 1) await serve()
  else throw invalidOptions(cmd)
  return 0
}
