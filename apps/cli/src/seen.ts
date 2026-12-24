import { randomUUID } from "node:crypto"
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { Calendar } from "@whenkit/core"
import { z } from "zod"
import { directory, digest, verifyOwner, type Config } from "./grants.js"

// The calendars that existed when the owner last chose what a profile can see, as digests.
// Kept apart from grants.json, because older versions reject settings they do not know.
const file = join(directory, "seen.json")
const Seen = z.record(z.string(), z.array(z.string()))
type Profile = Config["profiles"][number]
const key = (profile: Profile) => profile.digest.slice(0, 16)
const mark = (ref: string) => digest(ref).slice(0, 16)

function read() {
  try {
    verifyOwner(file, "file")
    return Seen.parse(JSON.parse(readFileSync(file, "utf8")))
  } catch {
    return {}
  }
}

export function rememberCalendars(config: Config, profile: Profile, items: readonly Calendar[]) {
  const temp = join(directory, randomUUID())
  try {
    const current = new Set(config.profiles.map(key))
    const kept = Object.entries(read()).filter(([id]) => current.has(id))
    const seen = { ...Object.fromEntries(kept), [key(profile)]: items.map((c) => mark(c.ref)) }
    verifyOwner(directory, "directory")
    writeFileSync(temp, JSON.stringify(seen), { mode: 0o600, flag: "wx" })
    renameSync(temp, file)
  } catch {
    // Only the hint about new calendars depends on this.
    rmSync(temp, { force: true })
  }
}

// Calendars added since then. The first call for an older profile sets the starting point.
export function newCalendars(config: Config, profile: Profile, items: readonly Calendar[]) {
  const seen = read()[key(profile)]
  if (!seen) {
    rememberCalendars(config, profile, items)
    return []
  }
  const known = new Set(seen)
  const shared = new Set(profile.grants.map((g) => g.ref))
  return items.filter((c) => !shared.has(c.ref) && !known.has(mark(c.ref)))
}
