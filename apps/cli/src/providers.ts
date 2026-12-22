import { execFile } from "node:child_process"
import { promisify } from "node:util"
import { randomUUID } from "node:crypto"
import { rmSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline/promises"
import { Writable } from "node:stream"
import { CalendarReader, combine, belongsTo } from "@whenkit/core"
import { eventKit, launch } from "@whenkit/eventkit"
import { ical, download } from "@whenkit/ical"
import { Effect } from "effect"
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
  text,
} from "./grants.js"
import { ClientError } from "./errors.js"
import { ask, choose, confirm, question } from "./prompt.js"

export const app = join(import.meta.dirname, "Whenkit.app")
export function runWithProviders<A, E>(
  config: Config,
  operation: Effect.Effect<A, E, CalendarReader>,
  signal?: AbortSignal,
) {
  const layer = combine(
    config.connections.map((c) => ({
      ...c,
      layer:
        c.provider === "apple"
          ? eventKit(app)
          : ical({
              name: c.name,
              zone: config.tz,
              load: (signal) => download(readSecret(c.id), signal),
            }),
    })),
  )
  return Effect.runPromise(operation.pipe(Effect.provide(layer)), { signal })
}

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
    console.error("Paste the HTTPS or webcal subscription link (hidden), then press Enter.")
    const url = (await answer).trim()
    if (!url) throw new ClientError("Cancelled.", 2, "cancelled", "whenkit setup")
    return url
  } finally {
    input.close()
  }
}
export async function checkFeed(url: string, zone: string) {
  const from = Date.now()
  const layer = ical({ name: "Subscription", zone, load: (signal) => download(url, signal) })
  await Effect.runPromise(
    CalendarReader.use((r) =>
      Effect.flatMap(r.inventory, ([calendar]) =>
        r.query({ from, to: from + 86400000, tz: zone }, [
          { id: "check", ref: calendar.ref, agenda: false, locations: false },
        ]),
      ),
    ).pipe(Effect.provide(layer)),
  ).catch(() => {
    throw new ClientError(
      "Cannot verify subscription. Check the link, calendar format and network.",
      4,
    )
  })
}

export async function connectionCommand(args: string[], interactive: boolean, json = false) {
  const [cmd, kind, name] = args
  if (cmd === "probe") return native(args, interactive)
  const config = newOrExisting()
  if (cmd === "connections" && args.length === 1) {
    if (json) console.log(JSON.stringify({ connections: config.connections }))
    else if (!config.connections.length) console.log("No calendars connected. Run whenkit setup.")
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
function actions(config: Config, appleAvailable: boolean) {
  const choices: (keyof typeof setupLabels)[] = []
  if (config.connections.length) choices.push("configure")
  if (appleAvailable) choices.push("apple")
  choices.push("ical")
  if (config.connections.length) choices.push("manage")
  return choices
}
export function setupChoices(config: Config, appleAvailable: boolean) {
  return actions(config, appleAvailable).map((key) => setupLabels[key])
}
export async function setupMenu(
  appleAvailable: boolean,
): Promise<{ exit: number } | { subscription?: string }> {
  while (true) {
    const config = newOrExisting()
    const choices = actions(config, appleAvailable)
    console.error("↑↓ Move  ·  Enter Select  ·  Esc Cancel")
    const action = await choose(
      Prompt.Select({
        message: "What would you like to do?",
        choices: [
          ...choices.map((value) => ({ value, title: setupLabels[value] })),
          { value: "cancel", title: "Cancel" },
        ],
      }),
    )
    switch (action) {
      case "cancel":
        return { exit: 0 }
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
