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
import { z } from "zod"
import { calendarRef, Grant, type Calendar } from "@whenkit/core"
import { ClientError } from "./errors.js"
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
export const descriptions = {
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

export function removeProfile(config: Config, label: string) {
  const profile = config.profiles.find((p) => p.label === label)
  config.profiles = config.profiles.filter((p) => p.label !== label)
  save(config)
  if (profile?.credential) rmSync(credentialPath(profile.credential), { force: true })
}
