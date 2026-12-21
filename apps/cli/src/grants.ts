import { createHash, randomBytes, randomUUID } from "node:crypto"
import {
  lstatSync,
  rmdirSync,
  rmSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  existsSync,
} from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import * as Prompt from "effect/cli/Prompt"
import { z } from "zod"
import { calendarRef, Grant, type Calendar } from "@whenkit/core"
import { ClientError } from "./errors.js"
import { ask, choose, confirm } from "./prompt.js"
import { Schema } from "effect"

const grant = z
  .custom<Grant>(Schema.is(Grant))
  .refine((g) => (!g.locations || g.access === "agenda") && (!g.details || g.locations))
const Profile = z
  .strictObject({
    label: z.string().trim().min(1).max(80),
    credential: z.uuid().optional(),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    grants: z.array(grant).nonempty(),
  })
  .refine(
    (p) =>
      new Set(p.grants.map((g) => g.alias)).size === p.grants.length &&
      new Set(p.grants.map((g) => g.id)).size === p.grants.length,
  )
const Legacy = z.strictObject({
  version: z.literal(1),
  revision: z.int().positive(),
  paused: z.boolean(),
  tz: z.string(),
  profiles: z.array(Profile),
})
export const apple = { id: "apple", provider: "apple", name: "Apple Calendar" } as const
const Config = Legacy.extend({
  version: z.literal(2),
  connections: z.array(
    z.discriminatedUnion("provider", [
      z.strictObject({
        id: z.literal("apple"),
        provider: z.literal("apple"),
        name: z.string().min(1),
      }),
      z.strictObject({
        id: z.uuid(),
        provider: z.literal("ical"),
        name: z.string().min(1).max(80),
      }),
    ]),
  ),
}).refine((c) => new Set(c.connections.map((x) => x.id)).size === c.connections.length)
export type Config = z.infer<typeof Config>
export const digest = (token: string) => createHash("sha256").update(token).digest("hex")
const directory = join(homedir(), ".whenkit")
const file = join(directory, "grants.json")
function verifyOwner(path: string, kind: "directory" | "file" | "socket") {
  const stat = lstatSync(path)
  const valid =
    kind === "directory" ? stat.isDirectory() : kind === "file" ? stat.isFile() : stat.isSocket()
  if (
    !valid ||
    stat.uid !== process.getuid?.() ||
    (kind !== "socket" && (stat.mode & 0o077) !== 0)
  ) {
    throw Error("Unsafe local permissions")
  }
}

export function load() {
  verifyOwner(directory, "directory")
  verifyOwner(file, "file")
  const value = JSON.parse(readFileSync(file, "utf8"))
  if (value?.version !== 1) return Config.parse(value)
  const old = Legacy.parse(value)
  return Config.parse({
    ...old,
    version: 2,
    connections: [apple],
    profiles: old.profiles.map((p) => ({
      ...p,
      grants: p.grants.map((g) => ({ ...g, ref: calendarRef(apple, g.ref) })),
    })),
  })
}

export const socketPath = join(directory, "whenkit.sock")

export function clientSocket() {
  verifyOwner(directory, "directory")
  verifyOwner(socketPath, "socket")
  return socketPath
}

export function newOrExisting(): Config {
  return existsSync(file)
    ? load()
    : {
        version: 2,
        revision: 0,
        paused: false,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
        profiles: [],
        connections: [],
      }
}
export const secretFile = (id: string) => join(directory, z.uuid().parse(id) + ".url")
export function readSecret(id: string) {
  verifyOwner(directory, "directory")
  verifyOwner(secretFile(id), "file")
  return readFileSync(secretFile(id), "utf8")
}
export function saveSecret(id: string, value: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  verifyOwner(directory, "directory")
  writeFileSync(secretFile(id), value, { mode: 0o600, flag: "wx" })
}
const credentialPath = (id: string) => join(directory, z.uuid().parse(id) + ".token")

export function credentialProfile(config: Config, file: string) {
  const profile = config.profiles.find(
    (p) => p.credential && p.label !== "personal" && credentialPath(p.credential) === file,
  )
  if (profile) {
    try {
      verifyOwner(directory, "directory")
      verifyOwner(file, "file")
      if (digest(readFileSync(file, "utf8")) === profile.digest) return profile
    } catch {
      /* Missing or unsafe credentials must fail closed. */
    }
  }
  throw new ClientError(
    "Client credential unavailable or revoked.",
    3,
    "invalid_credential",
    "whenkit capabilities --json",
  )
}

export function saveAgent(config: Config, label: string, grants: Grant[], local: boolean) {
  const token = randomBytes(32).toString("base64url")
  const credential = local ? randomUUID() : undefined
  const file = credential && credentialPath(credential)
  config.profiles.push({ label, grants, digest: digest(token), credential })
  if (file) {
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    verifyOwner(directory, "directory")
    writeFileSync(file, token, { mode: 0o600, flag: "wx" })
  }
  try {
    save(config)
  } catch (error) {
    if (file) rmSync(file, { force: true })
    throw error
  }
  return file ?? token
}

export function save(config: Config) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  verifyOwner(directory, "directory")
  const lock = join(directory, "write.lock")
  const temp = join(directory, randomUUID())
  mkdirSync(lock)
  try {
    if ((existsSync(file) ? load().revision : 0) !== config.revision)
      throw Error("Configuration changed")
    const updated = Config.parse({ ...config, revision: config.revision + 1 })
    writeFileSync(temp, JSON.stringify(updated), { mode: 0o600, flag: "wx" })
    renameSync(temp, file)
  } finally {
    rmdirSync(lock)
  }
}

export function text(value: string) {
  return value.replace(/[\p{Cc}\p{Cf}]/gu, " ")
}

export function displayCalendar(c: Calendar) {
  return text(c.account && c.account !== c.name ? c.account + " — " + c.name : c.name)
}
export const accessModes = ["busy", "agenda", "travel", "details"] as const
const descriptions = {
  busy: "Busy times only",
  agenda: "Event times and titles",
  travel: "Event times, titles, locations and coordinates",
  details:
    "Travel plus organizer, invitees, emails, RSVP status, meeting links, event URLs and notes",
}
export function grantAccess(
  mode: (typeof accessModes)[number],
): Pick<Grant, "access" | "locations" | "details"> {
  return {
    access: mode === "busy" ? "busy" : "agenda",
    locations: mode === "travel" || mode === "details",
    ...(mode === "details" ? { details: true } : {}),
  }
}
export function accessMode(g: Pick<Grant, "locations" | "access" | "details">) {
  return g.details ? "details" : g.locations ? "travel" : g.access
}
export function publicGrant({ id, alias, access, locations, details }: Grant) {
  return { id, alias, access, locations, ...(details ? { details: true } : {}) }
}

export const accessQuestion = {
  title: "What can this agent read from this calendar?",
  options: [
    ...accessModes.map((access) => ({
      access,
      label: access[0].toUpperCase() + access.slice(1) + " — " + descriptions[access],
    })),
    { access: null, label: "Off — Skip this calendar" },
  ],
}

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
  const profile = config.profiles.find((p) => p.label === label)
  config.profiles = config.profiles.filter((p) => p.label !== label)
  save(config)
  if (profile?.credential) rmSync(credentialPath(profile.credential), { force: true })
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
