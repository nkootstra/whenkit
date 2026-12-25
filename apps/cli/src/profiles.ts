import { randomUUID } from "node:crypto"
import * as Prompt from "effect/cli/Prompt"
import type { Calendar, Grant } from "@whenkit/core"
import { inventory } from "./providers.js"
import { ClientError } from "./errors.js"
import { ask, choose, confirm } from "./prompt.js"
import {
  credentialPath,
  newOrExisting,
  removeProfile,
  save,
  saveAgent,
  type Config,
} from "./grants.js"
import {
  clientState,
  clientStates,
  clientTitle,
  removeCommand,
  removeFromClient,
  repairable,
} from "./clients.js"
import {
  accessModes,
  accessMode,
  accessChoice,
  accessLabel,
  grantAccess,
  keepWriting,
  publicGrant,
} from "./access.js"
import { displayCalendar, text } from "./render.js"
import { nextAlias } from "./aliases.js"
import { forgetSilent, forgetUnshared } from "./events.js"
import { cli } from "./invocation.js"
import { missingGrants, returnedCalendars } from "./missing.js"
import { rememberCalendars } from "./seen.js"

export async function chooseGrants(
  items: readonly Calendar[],
  previous: Grant[],
  label: string,
  adding = false,
) {
  const calendars = items.toSorted(
    (a, b) => (a.account ?? "").localeCompare(b.account ?? "") || a.name.localeCompare(b.name),
  )
  if (!calendars.length) throw new ClientError("No calendars available.", 4)
  const previousByRef = new Map<string, Grant>()
  for (const grant of previous)
    if (!previousByRef.has(grant.ref)) previousByRef.set(grant.ref, grant)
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
          selected: previousByRef.has(c.ref),
        })),
        min: previous.length ? 0 : 1,
        maxPerPage: Math.max(3, Math.min(12, (process.stderr.rows || 24) - 5)),
        selectAll: "Select all calendars",
        selectNone: "Clear selection",
        inverseSelection: "Invert selection",
      }),
    )
  }
  const aliases = new Set(adding ? previous.map((g) => g.alias) : [])
  const grants: Grant[] = []
  const review: string[] = []
  for (const [step, calendar] of selection.entries()) {
    const { name, ref } = calendar
    const old = previousByRef.get(ref)
    console.error(
      "\nCalendar " + (step + 1) + " of " + selection.length + " · " + displayCalendar(calendar),
    )
    const mode = await choose(
      Prompt.Select({
        message: "Choose access",
        choices: [
          accessChoice(null),
          ...accessModes.map((value) => ({
            ...accessChoice(value),
            selected: !!old && accessMode(old) === value,
          })),
        ],
      }),
    )
    if (!mode) continue
    const fallback =
      label === "personal"
        ? (old?.alias ?? text(name))
        : nextAlias(calendar, mode, aliases, old?.alias)
    let alias = ""
    do {
      alias =
        (await ask("Visible alias" + (fallback ? " [" + text(fallback) + "]" : "") + ":")) ||
        fallback
      if (alias && text(alias) === alias && !aliases.has(alias)) break
      console.error("Choose a unique, nonempty alias.")
    } while (true)
    aliases.add(alias)
    const grant = {
      ref,
      alias,
      id: old?.id ?? "cal_" + randomUUID(),
      ...grantAccess(mode),
      ...keepWriting(ref, old, grantAccess(mode).access),
    }
    grants.push(grant)
    review.push(reviewChange(displayCalendar(calendar), grant, old))
  }
  if (!grants.length && (adding || !previous.length)) return
  console.error("Access for " + text(label))
  for (const line of review) console.error(line)
  if (!adding) {
    const kept = new Set(grants.map((g) => g.ref))
    for (const old of previous)
      if (!kept.has(old.ref)) console.error("Remove · " + reviewGrant(old))
  }
  if (!grants.length) return grants
  if (await confirm("Save these permissions?")) return adding ? [...previous, ...grants] : grants
}

// After a merge or removal, only ask about the calendars that are gone.
// Returns "all" when the owner prefers to choose everything again.
export async function replaceGone(
  items: readonly Calendar[],
  previous: readonly Grant[],
  label: string,
) {
  const gone = new Set(missingGrants(previous, items))
  const result = previous.filter((g) => !gone.has(g))
  const review: string[] = []
  const returned = returnedCalendars(items, previous)
  if (returned.size) {
    console.error("These look like calendars you shared before:")
    for (const [old, calendar] of returned)
      console.error("  " + displayCalendar(calendar) + " · " + reviewGrant(old))
    if (await confirm("Share them again with the same access?")) {
      for (const [old, calendar] of returned) {
        gone.delete(old)
        const { silent: _, edits: __, ...grant } = old
        result.push({ ...grant, ref: calendar.ref })
      }
      if (!gone.size) return result
    }
  }
  for (const old of gone) {
    const free = items.filter((c) => !result.some((g) => g.ref === c.ref))
    const choice = await choose(
      Prompt.Select<Calendar | "remove" | "all">({
        message: text(old.alias) + " is gone. Did its events move to another calendar?",
        choices: [
          {
            title: "No, or to one already shared",
            description: "Remove " + text(old.alias),
            value: "remove",
          },
          ...free.map((c) => ({
            title: displayCalendar(c),
            description: "Share it instead, with the same access",
            value: c,
          })),
          { title: "Choose all calendars again", value: "all" },
        ],
        maxPerPage: Math.max(3, Math.min(12, (process.stderr.rows || 24) - 5)),
      }),
    )
    if (choice === "all") return "all"
    review.push("Remove · " + reviewGrant(old))
    if (choice === "remove") continue
    const taken = new Set(result.map((g) => g.alias))
    let alias = label === "personal" ? text(choice.name) : nextAlias(choice, accessMode(old), taken)
    for (let n = 2; !alias || taken.has(alias); n++)
      alias = (text(choice.name) || "Calendar") + " " + n
    // A different calendar gets a new ID.
    const grant = {
      id: "cal_" + randomUUID(),
      ref: choice.ref,
      alias,
      ...grantAccess(accessMode(old)),
    }
    result.push(grant)
    review.push(reviewChange(displayCalendar(choice), grant))
  }
  for (const line of review) console.error(line)
  if (result.length) console.error("Other calendars stay the same.")
  if (!result.length || (await confirm("Save these permissions?"))) return result
}

// The terminal flow for changing a profile that exists.
export async function editGrants(
  items: readonly Calendar[],
  previous: Grant[],
  label: string,
  adding = false,
) {
  if (!adding && missingGrants(previous, items).length) {
    const result = await replaceGone(items, previous, label)
    if (result !== "all") return result
  }
  return chooseGrants(items, previous, label, adding)
}

function reviewChange(name: string, grant: Grant, old?: Grant) {
  const current = reviewGrant(grant, name)
  if (!old) return "Add · " + name + " · " + current
  if (old.alias !== grant.alias || accessMode(old) !== accessMode(grant))
    return "Change · " + name + " · " + reviewGrant(old, name) + " → " + current
  return "Keep · " + name + " · " + current
}

function reviewGrant(g: Grant, name?: string) {
  const alias = name === text(g.alias) ? "" : text(g.alias) + " · "
  return alias + accessLabel(accessMode(g))
}

export async function revokeProfile(config: Config, label: string) {
  const client = config.profiles.find((p) => p.label === label)?.client
  const warning = label === "personal" ? "" : " and invalidate its token"
  const prompt = client
    ? "Stop sharing your calendars with " + clientTitle(client) + "?"
    : "Remove all calendar access for " + text(label) + warning + "?"
  if (!(await confirm(prompt)))
    throw new ClientError("No changes saved.", 2, "cancelled", "whenkit agent list")
  const profile = config.profiles.find((p) => p.label === label)
  await forgetSilent(profile, undefined, true)
  removeProfile(config, label)
  console.error(
    client
      ? clientTitle(client) + " can no longer see your calendars."
      : "Revoked access for " + text(label) + ". Connections remain available.",
  )
  if (profile?.client && profile.credential) {
    const title = clientTitle(profile.client)
    try {
      if (await removeFromClient(profile.client, credentialPath(profile.credential)))
        console.error("Removed whenkit from " + title + ".")
    } catch {
      console.error(
        "Could not update " +
          title +
          ". To remove the unused entry, run " +
          removeCommand(profile.client),
      )
    }
  }
  return 0
}

export async function administer(args: string[], subscription?: string) {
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
    console.error("Connect a calendar first. Run " + cli + " setup.")
    return 2
  }
  const connections = subscription
    ? config.connections.filter((c) => c.id === subscription && c.provider === "ical")
    : config.connections
  const calendars = await inventory({ ...config, connections })
  const grants = await editGrants(
    calendars,
    profile?.grants ?? [],
    label,
    subscription !== undefined,
  )
  if (!grants) {
    console.error(
      "No permissions saved. Connections remain available. Run " + cli + " connections.",
    )
    return 2
  }
  if (!grants.length) return revokeProfile(config, label)
  if (profile) {
    const before = profile.grants
    profile.grants = grants
    save(config)
    await forgetUnshared(before, profile)
  } else {
    const token = saveAgent(config, label, grants, false)
    if (!setup) {
      console.error("Save this WHENKIT_TOKEN in the client's secret store. It is shown once.")
      console.log(token)
      console.error("Run " + cli + " serve for client access.")
    }
  }
  if (!subscription) rememberCalendars(config, profile ?? config.profiles.at(-1)!, calendars)
  if (setup)
    console.error(
      config.paused
        ? "Saved. Run " + cli + " resume to enable reads."
        : "Saved. Run " + cli + " today.",
    )
  else if (profile) console.error("Access updated. Run " + cli + " agent list.")
  return 0
}

// Real names are for the owner's terminal only. Without them, the list still shows aliases.
async function calendarNames(config: Config) {
  try {
    return new Map((await inventory(config)).map((c) => [c.ref, displayCalendar(c)]))
  } catch {
    return new Map<string, string>()
  }
}

export async function inspectProfiles(args: string[], json: boolean, owner = false) {
  const config = newOrExisting()
  const [, action, name] = args
  const inspect = action === "inspect"
  if (args.length !== (inspect ? 3 : 2))
    throw new ClientError("Check the profile name.", 2, "invalid_arguments", "whenkit agent --help")
  const profiles = await Promise.all(
    config.profiles
      .filter((p) => !inspect || p.label === name)
      .map(async ({ label, grants, client, credential }) => ({
        label,
        grants: grants.map(publicGrant),
        ...(client && credential
          ? { client, clientStatus: await clientState(client, credentialPath(credential)) }
          : {}),
      })),
  )
  if (inspect && !profiles.length)
    throw new ClientError("Unknown profile.", 2, "unknown_profile", "whenkit agent list")
  if (json)
    console.log(
      JSON.stringify(
        inspect ? { paused: config.paused, ...profiles[0] } : { paused: config.paused, profiles },
      ),
    )
  else {
    if (!profiles.length) console.log("No profiles. Run " + cli + " setup.")
    if (config.paused) console.log("Reads paused. Run " + cli + " resume.")
    const named = owner && profiles.some((p) => p.label !== "personal")
    const names = named ? await calendarNames(config) : new Map<string, string>()
    const silent = new Set(
      config.profiles.flatMap((p) => p.grants.flatMap((g) => (g.silent ? [g.id] : []))),
    )
    const edits = new Set(
      config.profiles.flatMap((p) => p.grants.flatMap((g) => (g.edits ? [g.id] : []))),
    )
    const refs = new Map(config.profiles.flatMap((p) => p.grants.map((g) => [g.id, g.ref])))
    for (const p of profiles) {
      console.log(
        text(p.label) +
          "  ·  " +
          p.grants.length +
          " calendar" +
          (p.grants.length === 1 ? "" : "s") +
          (p.client && p.clientStatus
            ? "  ·  " + clientTitle(p.client) + " (" + clientStates[p.clientStatus] + ")"
            : ""),
      )
      if (p.clientStatus && repairable(p.clientStatus))
        console.log("  To fix this, run " + cli + " setup and choose it.")
      for (const g of p.grants) {
        const name = names.get(refs.get(g.id) ?? "")
        const alias = text(g.alias)
        const shown = name && name !== alias ? name + " (shown as " + alias + ")" : alias
        const mode = accessMode(g)
        console.log(
          "  " +
            shown +
            "  ·  " +
            (inspect ? accessLabel(mode) : accessChoice(mode).title) +
            (silent.has(g.id)
              ? "  ·  Adds events without asking"
              : g.addEvents
                ? "  ·  Can add events"
                : "") +
            (edits.has(g.id) ? "  ·  Changes your events without asking" : ""),
        )
      }
    }
  }
  return 0
}
