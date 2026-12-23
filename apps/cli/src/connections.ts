import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { randomUUID } from "node:crypto"
import { rmSync } from "node:fs"
import { app, checkFeed } from "./providers.js"
import { createInterface } from "node:readline/promises"
import { Writable } from "node:stream"
import { belongsTo } from "@whenkit/core"
import { launch } from "@whenkit/eventkit"
import * as Prompt from "effect/cli/Prompt"
import { run } from "./run.js"
import {
  apple,
  type Config,
  newOrExisting,
  save,
  readSecret,
  saveSecret,
  secretFile,
} from "./grants.js"
import { text } from "./render.js"
import { ClientError } from "./errors.js"
import { ask, choose, confirm, question } from "./prompt.js"
import { clientFor, clientTitle, installedClients } from "./clients.js"
import { cli } from "./invocation.js"
import { changeAccess, connectClient } from "./onboarding.js"
import { revokeProfile } from "./profiles.js"
import { accessChoice, accessMode, clientIds, type ClientId } from "./access.js"

async function native(args: string[], interactive: boolean, silent = false) {
  const major =
    process.platform === "darwin"
      ? Number.parseInt(
          (await promisify(execFile)("/usr/bin/sw_vers", ["-productVersion"])).stdout,
          10,
        )
      : 0
  const result = await run(
    args,
    { platform: process.platform, arch: process.arch, major, interactive },
    (mode) => launch(app, mode),
  )

  if (silent) return result.code
  if (result.code === 0 && args[0] === "auth") console.error("Apple Calendar access approved.")
  else if (result.code === 0) console.log(result.message)
  else console.error(result.message)
  return result.code
}
async function secretPrompt() {
  const output = new Writable({
    write(_chunk, _encoding, done) {
      done()
    },
  })
  const input = createInterface({ input: process.stdin, output, terminal: true })
  try {
    const answer = question(input, "")
    console.error("For Google Calendar, open its settings on the web and choose your calendar.")
    console.error("Copy the “Secret address in iCal format”. Treat it like a password.")
    console.error("Paste the HTTPS or webcal subscription link (hidden), then press Enter.")
    const url = (await answer).trim()
    if (!url) throw new ClientError("Cancelled.", 2, "cancelled", "whenkit setup")
    return url
  } finally {
    input.close()
  }
}
export async function connectionCommand(args: string[], interactive: boolean, json = false) {
  const [cmd, kind, name] = args
  if (cmd === "probe") return native(args, interactive)
  const config = newOrExisting()
  if (cmd === "connections" && args.length === 1) {
    if (json) console.log(JSON.stringify({ connections: config.connections }))
    else if (!config.connections.length)
      console.log("No calendars connected. Run " + cli + " setup.")
    else for (const c of config.connections) console.log(text(c.name), c.provider, c.id)
    return 0
  }
  if (cmd === "doctor" && args.length === 1) {
    if (!config.connections.length) {
      if (process.platform === "darwin" && process.arch === "arm64")
        return native(args, interactive)
      throw new ClientError("Connect a calendar with whenkit connect ical NAME.", 3)
    }
    return doctor(config, false)
  }
  if (cmd === "connect" && kind === "ical" && args.length === 2)
    throw new ClientError(
      "Name the subscription first. Paste the link at the hidden prompt.",
      2,
      "invalid_name",
      "whenkit connect ical Holidays",
    )
  if (!interactive) throw new ClientError("Use an interactive terminal.", 2)
  const client = cmd === "connect" && args.length === 2 ? clientFor(kind) : undefined
  if (client) return connectClient(client)
  if (
    (cmd === "auth" && args.length === 1) ||
    (cmd === "connect" && kind === "apple" && args.length === 2)
  ) {
    const code = await native(["auth"], interactive)
    if (code || config.connections.some((c) => c.id === apple.id)) return code
    config.connections.push(apple)
    save(config)
  } else if (cmd === "connect" && kind === "ical" && args.length === 3) {
    await addSubscription(config, name)
  } else if (cmd === "disconnect" && args.length === 2) {
    const found = config.connections.find((c) => c.id === kind)
    if (!found) throw new ClientError("Unknown connection.", 2)
    if (config.profiles.some((p) => p.grants.some((g) => belongsTo(found, g.ref))))
      throw new ClientError("Edit or revoke every profile that uses this connection first.", 2)
    if (
      !(await confirm(
        "Disconnect " +
          text(found.name) +
          " (" +
          found.id +
          ") from Whenkit? Calendar events will stay in place.",
      ))
    )
      throw new ClientError("No changes saved.", 2, "cancelled", "whenkit connections")
    config.connections = config.connections.filter((c) => c !== found)
    save(config)
    if (found.provider === "ical") rmSync(secretFile(found.id), { force: true })
  } else throw new ClientError("Check whenkit --help for connection commands.", 2)
  console.error(cmd === "disconnect" ? "Disconnected." : "Connected.")
  if (cmd === "disconnect" && kind === apple.id)
    console.error(
      "To withdraw calendar access too, open System Settings → Privacy & Security → Calendars and turn off Whenkit.",
    )
  if (config.profiles.length)
    console.error(
      "Restart any running Whenkit service. Use whenkit agent edit NAME to change access.",
    )
  return 0
}

export async function doctor(config: Config, json: boolean) {
  const checks = []
  let code = 0
  for (const c of config.connections) {
    if (c.provider === "apple") {
      const result = await native(["doctor"], false, json)
      checks.push({ provider: c.provider, available: result === 0 })
      code = Math.max(code, result)
    } else {
      let available = true
      try {
        await checkFeed(readSecret(c.id), config.tz)
      } catch {
        available = false
        code = 4
      }
      if (!json)
        console.error(
          text(c.name),
          available ? "subscription available." : "subscription unavailable.",
        )
      checks.push({ provider: c.provider, available })
    }
  }
  if (json)
    console.log(
      JSON.stringify({
        connected: checks.length > 0,
        checks,
        healthy: checks.length > 0 && code === 0,
        paused: config.paused,
      }),
    )
  return code
}

async function addSubscription(config: Config, name: string) {
  if (
    !name.trim() ||
    name.length > 80 ||
    text(name) !== name ||
    name.trim().startsWith("-") ||
    name.includes("://")
  )
    throw new ClientError(
      "Enter a short subscription name. Paste the URL at the next prompt.",
      2,
      "invalid_name",
      "whenkit setup",
    )
  if (config.connections.some((c) => c.name === name.trim()))
    throw new ClientError("Choose a different connection name.", 2)
  const url = await secretPrompt()
  await checkFeed(url, config.tz)
  const id = randomUUID()
  config.connections.push({ provider: "ical", id, name: name.trim() })
  saveSecret(id, url)
  try {
    save(config)
  } catch (error) {
    rmSync(secretFile(id))
    throw error
  }

  return id
}

const setupLabels = {
  configure: "Configure existing calendars",
  apple: "Connect Apple Calendar",
  ical: "Add an iCal subscription",
  manage: "Manage existing connections",
}
type Action = keyof typeof setupLabels
function actions(config: Config, appleAvailable: boolean) {
  const choices: Action[] = []
  if (config.connections.length) choices.push("configure")
  if (appleAvailable) choices.push("apple")
  choices.push("ical")
  if (config.connections.length) choices.push("manage")
  return choices
}

// Agents on this machine, plus any still connected after their command was removed.
function agents(config: Config) {
  const installed = installedClients()
  return clientIds.flatMap((id) => {
    const profile = config.profiles.find((p) => p.client === id)
    if (!profile && !installed.includes(id)) return []
    return { id, profile, title: agentLabel(id, profile) }
  })
}
function agentLabel(id: ClientId, profile?: Config["profiles"][number]) {
  if (!profile) return "Connect " + clientTitle(id)
  const modes = new Set(profile.grants.map(accessMode))
  const [mode] = modes
  const count = profile.grants.length
  return (
    clientTitle(id) +
    "  ·  " +
    (modes.size === 1 ? accessChoice(mode).title : "Mixed access") +
    " on " +
    count +
    (count === 1 ? " calendar" : " calendars")
  )
}
export function setupChoices(config: Config, appleAvailable: boolean) {
  return [
    ...agents(config).map((agent) => agent.title),
    ...actions(config, appleAvailable).map((key) => setupLabels[key]),
  ]
}

type SetupResult = { exit: number } | { subscription?: string }
export async function setupMenu(appleAvailable: boolean): Promise<SetupResult> {
  while (true) {
    const config = newOrExisting()
    const found = agents(config)
    if (!found.length) return (await calendarMenu(appleAvailable, "Cancel")) ?? { exit: 0 }
    console.error("↑↓ Move  ·  Enter Select  ·  Esc Cancel")
    const choice = await choose(
      Prompt.Select<(typeof found)[number] | "more" | "done">({
        message: "What would you like to do?",
        choices: [
          ...found.map((agent) => ({ title: agent.title, value: agent })),
          { title: "Calendars and more…", value: "more" },
          { title: "Done", value: "done" },
        ],
      }),
    )
    if (choice === "done") return { exit: 0 }
    if (choice === "more") {
      const result = await calendarMenu(appleAvailable, "Back")
      if (result) return result
      continue
    }
    if (!choice.profile) {
      // Apple Calendar connects as part of the approval. Elsewhere, start with a subscription.
      if (!config.connections.length && !appleAvailable) {
        const name = await ask("First, name a calendar subscription (for example, Work):")
        if (!name) continue
        await addSubscription(config, name)
      }
      return { exit: await connectClient(choice.id) }
    }
    const next = await choose(
      Prompt.Select({
        message: choice.title,
        choices: [
          { title: "Change access", value: "change" },
          { title: "Disconnect", value: "disconnect" },
          { title: "Back", value: "back" },
        ],
      }),
    )
    if (next === "change") return { exit: await changeAccess(choice.profile.label) }
    if (next === "disconnect") return { exit: await revokeProfile(config, choice.profile.label) }
  }
}

async function calendarMenu(
  appleAvailable: boolean,
  leave: string,
): Promise<SetupResult | undefined> {
  while (true) {
    const config = newOrExisting()
    console.error("↑↓ Move  ·  Enter Select  ·  Esc Cancel")
    const action = await choose(
      Prompt.Select({
        message: "What would you like to do?",
        choices: [
          ...actions(config, appleAvailable).map((value) => ({ value, title: setupLabels[value] })),
          { value: "cancel" as const, title: leave },
        ],
      }),
    )
    switch (action) {
      case "cancel":
        return undefined
      case "configure":
        return {}
      case "apple": {
        const exit = await connectionCommand(["connect", "apple"], true)
        return exit ? { exit } : {}
      }
      case "ical": {
        const name = await ask("Name this subscription (for example, Holidays):")
        if (!name) continue
        const id = await addSubscription(config, name)
        console.error("Subscription connected. Restart any running Whenkit service.")
        return config.profiles.some((p) => p.label === "personal") ? { subscription: id } : {}
      }
      case "manage": {
        const connection = await choose(
          Prompt.Select({
            message: "Which connection do you want to disconnect?",
            choices: [
              { title: "Back", value: null },
              ...config.connections.map((c) => ({
                title: text(c.name) + " (" + c.provider + ")",
                value: c,
              })),
            ],
          }),
        )
        if (!connection) continue
        return { exit: await connectionCommand(["disconnect", connection.id], true) }
      }
    }
  }
}
