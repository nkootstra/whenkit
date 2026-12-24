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
import { calendarRef, Grant } from "@whenkit/core"
import { ClientError } from "./errors.js"
import { fromNpx } from "./invocation.js"
import { localZone } from "./zone.js"
import { clientIds, type ClientId } from "./access.js"
import { Schema } from "effect"

const grant = z
  .custom<Grant>(Schema.is(Grant))
  .refine((g) => (!g.locations || g.access === "agenda") && (!g.details || g.locations))
const Profile = z
  .strictObject({
    label: z.string().trim().min(1).max(80),
    credential: z.uuid().optional(),
    client: z.enum(clientIds).optional(),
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
export const directory = join(homedir(), ".whenkit")
const file = join(directory, "grants.json")
const settingsError = (message: string, code: string, fix: string) =>
  new ClientError(
    message,
    4,
    code,
    fix,
    message + " Availability unknown. Tell the user to run `" + fix + "` in a terminal.",
  )
export function verifyOwner(path: string, kind: "directory" | "file" | "socket") {
  const stat = lstatSync(path)
  const valid =
    kind === "directory" ? stat.isDirectory() : kind === "file" ? stat.isFile() : stat.isSocket()
  if (!valid || stat.uid !== process.getuid?.()) throw Error("Unsafe local permissions")
  if (kind !== "socket" && (stat.mode & 0o077) !== 0)
    throw settingsError(
      "Other users of this computer can open ~/.whenkit, so Whenkit does not use it. A restored backup can cause this.",
      "unsafe_permissions",
      "chmod -R go-rwx ~/.whenkit",
    )
}

// An entry made through npx is updated from setup.
const update = fromNpx(import.meta.dirname)
  ? "npx whenkit@latest setup"
  : "npm install -g whenkit@latest"
const damaged = () =>
  settingsError(
    "The Whenkit settings are damaged. Restore ~/.whenkit from a backup, or move the file away and set Whenkit up again.",
    "damaged_settings",
    "mv ~/.whenkit/grants.json ~/.whenkit/grants.damaged.json",
  )
export function load() {
  verifyOwner(directory, "directory")
  verifyOwner(file, "file")
  const raw = readFileSync(file, "utf8")
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    throw damaged()
  }
  if (value?.version > 2)
    throw settingsError(
      "A newer version of Whenkit saved these settings.",
      "newer_settings",
      update,
    )
  if (value?.version !== 1) {
    const current = Config.safeParse(value)
    // Valid JSON that does not fit is more likely newer than damaged, so never suggest moving it.
    if (!current.success)
      throw settingsError(
        "Whenkit cannot read these settings. A newer version may have saved them.",
        "unreadable_settings",
        update,
      )
    return current.data
  }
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
        tz: localZone(),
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
// Writes the new link first, so a failure never leaves the connection without one.
export function replaceSecret(id: string, value: string) {
  verifyOwner(directory, "directory")
  const next = secretFile(id) + "." + randomUUID()
  try {
    writeFileSync(next, value, { mode: 0o600, flag: "wx" })
    renameSync(next, secretFile(id))
  } catch (error) {
    rmSync(next, { force: true })
    throw error
  }
}
export const credentialPath = (id: string) => join(directory, z.uuid().parse(id) + ".token")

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
    "This app is no longer connected to Whenkit. To connect it again, the user runs `npx whenkit@latest setup` in a terminal and starts a new session.",
  )
}

export function saveAgent(
  config: Config,
  label: string,
  grants: Grant[],
  local: boolean,
  client?: ClientId,
) {
  const token = randomBytes(32).toString("base64url")
  const credential = local ? randomUUID() : undefined
  const file = credential && credentialPath(credential)
  config.profiles.push({ label, grants, digest: digest(token), credential, client })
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

// Saving takes milliseconds. A lock that stays was left by a crash.
export function acquire(lock: string) {
  const held = lstatSync(lock, { throwIfNoEntry: false })
  if (held && Date.now() - held.mtimeMs > 30_000) rmdirSync(lock)
  try {
    mkdirSync(lock)
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST")
      throw new ClientError(
        "Another Whenkit window is saving. Nothing was changed. Try again in a minute.",
        4,
        "settings_busy",
        "whenkit status",
      )
    throw error
  }
}

export function save(config: Config) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  verifyOwner(directory, "directory")
  const lock = join(directory, "write.lock")
  const temp = join(directory, randomUUID())
  acquire(lock)
  try {
    if ((existsSync(file) ? load().revision : 0) !== config.revision)
      throw new ClientError(
        "Your settings changed in another window. Nothing was saved. Try again.",
        4,
        "configuration_changed",
        "whenkit status",
      )
    const updated = Config.parse({ ...config, revision: config.revision + 1 })
    writeFileSync(temp, JSON.stringify(updated), { mode: 0o600, flag: "wx" })
    renameSync(temp, file)
  } finally {
    rmdirSync(lock)
  }
}

export function removeProfile(config: Config, label: string) {
  const profile = config.profiles.find((p) => p.label === label)
  config.profiles = config.profiles.filter((p) => p.label !== label)
  save(config)
  if (profile?.credential) rmSync(credentialPath(profile.credential), { force: true })
}
