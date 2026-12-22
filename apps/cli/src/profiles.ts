import { randomUUID } from "node:crypto"
import * as Prompt from "effect/cli/Prompt"
import type { Calendar, Grant } from "@whenkit/core"
import { ClientError } from "./errors.js"
import { ask, choose, confirm } from "./prompt.js"
import {
  accessModes,
  accessMode,
  descriptions,
  displayCalendar,
  grantAccess,
  newOrExisting,
  publicGrant,
  removeProfile,
  save,
  saveAgent,
  text,
  type Config,
} from "./grants.js"

async function chooseGrants(
  items: readonly Calendar[],
  previous: Grant[],
  label: string,
  adding = false,
) {
  const calendars = items.toSorted(
    (a, b) => (a.account ?? "").localeCompare(b.account ?? "") || a.name.localeCompare(b.name),
  )
  if (!calendars.length) throw new ClientError("No calendars available.", 4)
  let selection = calendars
  if (adding) {
    console.error(
      "Choose access for the new subscription. Existing calendar permissions will stay the same.",
    )
  } else {
    console.error("↑↓ Move  ·  Space Toggle  ·  Enter Continue  ·  Esc Cancel")
    selection = await choose(
      Prompt.MultiSelect({
        message: "Choose calendars for " + text(label),
        choices: calendars.map((c) => ({
          title: displayCalendar(c),
          description: "Space to toggle",
          value: c,
          selected: previous.some((g) => g.ref === c.ref),
        })),
        min: previous.length ? 0 : 1,
        maxPerPage: Math.max(3, Math.min(12, (process.stderr.rows || 24) - 5)),
        selectAll: "Select all calendars",
        selectNone: "Clear selection",
        inverseSelection: "Invert selection",
      }),
    )
  }
  const grants: Grant[] = []
  for (const [step, calendar] of selection.entries()) {
    const { name, ref } = calendar
    const old = previous.find((g) => g.ref === ref)
    console.error(
      "\nCalendar " + (step + 1) + " of " + selection.length + " · " + displayCalendar(calendar),
    )
    const mode = await choose(
      Prompt.Select({
        message: "Choose access",
        choices: [
          { title: "Off", value: null, description: "Skip this calendar" },
          ...accessModes.map((value) => ({
            title: value[0].toUpperCase() + value.slice(1),
            value,
            description: descriptions[value],
            selected: !!old && accessMode(old) === value,
          })),
        ],
      }),
    )
    if (!mode) continue
    const fallback = old?.alias ?? (label === "personal" ? text(name) : "")
    let alias = ""
    do {
      alias =
        (await ask("Visible alias" + (fallback ? " [" + text(fallback) + "]" : "") + ":")) ||
        fallback
      if (
        alias &&
        text(alias) === alias &&
        !grants.some((g) => g.alias === alias) &&
        !(adding && previous.some((g) => g.alias === alias))
      )
        break
      console.error("Choose a unique, nonempty alias.")
    } while (true)
    grants.push({
      ref,
      alias,
      id: old?.id ?? "cal_" + randomUUID(),
      ...grantAccess(mode),
    })
  }
  if (!grants.length && (adding || !previous.length)) return
  console.error("Read-only access for " + text(label))
  for (const g of grants) {
    const item = calendars.find((c) => c.ref === g.ref)!
    const old = previous.find((entry) => entry.ref === g.ref)
    const name = displayCalendar(item)
    const current = reviewGrant(g, name)
    if (!old) console.error("Add · " + name + " · " + current)
    else if (old.alias !== g.alias || accessMode(old) !== accessMode(g))
      console.error("Change · " + name + " · " + reviewGrant(old, name) + " → " + current)
    else console.error("Keep · " + name + " · " + current)
  }
  if (!adding)
    for (const old of previous)
      if (!grants.some((g) => g.ref === old.ref)) console.error("Remove · " + reviewGrant(old))
  if (!grants.length) return grants
  if (await confirm("Save these permissions?")) return adding ? [...previous, ...grants] : grants
}

function reviewGrant(g: Grant, name?: string) {
  const mode = accessMode(g)
  const alias = name === text(g.alias) ? "" : text(g.alias) + " · "
  return alias + mode[0].toUpperCase() + mode.slice(1) + " — " + accessLabel(g)
}

async function revokeProfile(config: Config, label: string) {
  const warning = label === "personal" ? "" : " and invalidate its token"
  if (!(await confirm("Remove all calendar access for " + text(label) + warning + "?")))
    throw new ClientError("No changes saved.", 2, "cancelled", "whenkit agent list")
  removeProfile(config, label)
  console.error("Revoked access for " + text(label) + ". Connections remain available.")
  return 0
}

export async function administer(
  args: string[],
  inventory: (config: Config) => Promise<readonly Calendar[]>,
  subscription?: string,
) {
  const [cmd, action, name] = args
  const config = newOrExisting()
  if ((cmd === "pause" || cmd === "resume") && args.length === 1) {
    if (!config.revision)
      throw new ClientError("No calendars configured yet.", 3, "setup_required", "whenkit setup")
    config.paused = cmd === "pause"
    save(config)
    console.error(config.paused ? "Paused." : "Resumed.")
    return 0
  }
  const setup = cmd === "setup" && args.length === 1
  if (
    !setup &&
    (cmd !== "agent" ||
      !["add", "edit", "revoke"].includes(action) ||
      args.length !== 3 ||
      !name?.trim())
  )
    throw new ClientError(
      "Check the command and profile name.",
      2,
      "invalid_arguments",
      "whenkit " + cmd + " --help",
    )
  const label = setup ? "personal" : name.trim()
  if (
    label.length > 80 ||
    text(label) !== label ||
    label.startsWith("-") ||
    (!setup && action === "add" && label === "personal")
  )
    throw new ClientError(
      "Choose a valid profile name. The personal profile is reserved.",
      2,
      "invalid_profile",
      "whenkit agent --help",
    )
  const profile = config.profiles.find((p) => p.label === label)
  const creating = (setup && !profile) || action === "add"
  if ((creating && profile) || (!creating && !profile)) {
    throw new ClientError(
      profile ? "Profile already exists." : "Unknown profile.",
      2,
      "invalid_profile",
      "whenkit agent list",
    )
  }
  if (action === "revoke") return revokeProfile(config, label)
  if (!config.connections.length) {
    console.error("Connect a calendar first. Run whenkit setup.")
    return 2
  }
  const connections = subscription
    ? config.connections.filter((c) => c.id === subscription && c.provider === "ical")
    : config.connections
  const calendars = await inventory({ ...config, connections })
  const grants = await chooseGrants(
    calendars,
    profile?.grants ?? [],
    label,
    subscription !== undefined,
  )
  if (!grants) {
    console.error("No permissions saved. Connections remain available. Run whenkit connections.")
    return 2
  }
  if (!grants.length) return revokeProfile(config, label)
  if (profile) {
    profile.grants = grants
    save(config)
  } else {
    const token = saveAgent(config, label, grants, false)
    if (!setup) {
      console.error("Save this WHENKIT_TOKEN in the client's secret store. It is shown once.")
      console.log(token)
      console.error("Run whenkit serve for client access.")
    }
  }
  if (setup)
    console.error(
      config.paused ? "Saved. Run whenkit resume to enable reads." : "Saved. Run whenkit today.",
    )
  else if (profile) console.error("Access updated. Run whenkit agent list.")
  return 0
}

function accessLabel(g: Pick<Grant, "locations" | "access" | "details">) {
  return descriptions[accessMode(g)]
}
export function inspectProfiles(args: string[], json: boolean) {
  const config = newOrExisting()
  const [, action, name] = args
  const inspect = action === "inspect"
  if (args.length !== (inspect ? 3 : 2))
    throw new ClientError("Check the profile name.", 2, "invalid_arguments", "whenkit agent --help")
  const profiles = config.profiles
    .filter((p) => !inspect || p.label === name)
    .map((p) => ({
      label: p.label,
      grants: p.grants.map(publicGrant),
    }))
  if (inspect && !profiles.length)
    throw new ClientError("Unknown profile.", 2, "unknown_profile", "whenkit agent list")
  if (json)
    console.log(
      JSON.stringify(
        inspect ? { paused: config.paused, ...profiles[0] } : { paused: config.paused, profiles },
      ),
    )
  else {
    if (!profiles.length) console.log("No profiles. Run whenkit setup.")
    if (config.paused) console.log("Reads paused. Run whenkit resume.")
    for (const p of profiles) {
      console.log(
        text(p.label) +
          "  ·  " +
          p.grants.length +
          " calendar" +
          (p.grants.length === 1 ? "" : "s"),
      )
      if (inspect)
        for (const g of p.grants) console.log("  " + text(g.alias) + "  ·  " + accessLabel(g))
    }
  }
  return 0
}
