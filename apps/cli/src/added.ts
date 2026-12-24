import { randomBytes, randomUUID } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { z } from "zod"
import { ClientError } from "./errors.js"
import { acquire, directory, verifyOwner } from "./grants.js"

const Weekday = z.enum(["sun", "mon", "tue", "wed", "thu", "fri", "sat"])
export const weekdays = Weekday.options
export const Repeat = z.strictObject({
  every: z.enum(["day", "week", "month", "year"]),
  interval: z.int().min(1).max(99).optional().describe("2 with week means every other week."),
  on: z.array(Weekday).nonempty().optional().describe("Only with week."),
  until: z.iso.date().optional().describe("Last day."),
  times: z.int().min(1).max(365).optional(),
})

// What Whenkit added, for the owner's list and for changes later. It stays on this computer.
const Entry = z.object({
  id: z.string(),
  agent: z.string(),
  label: z.string(),
  calendar: z.string(),
  ref: z.string(),
  // The request it came from, so a repeated run finds it again.
  key: z.string(),
  receipt: z.unknown().optional(),
  title: z.string(),
  start: z.string(),
  end: z.string(),
  repeat: Repeat.optional(),
  removed: z.enum(["agent", "owner"]).optional(),
  log: z.array(
    z.object({
      at: z.number(),
      action: z.enum(["added", "changed", "removed"]),
      silent: z.boolean().optional(),
    }),
  ),
})
export type Entry = z.infer<typeof Entry>
const File = z.object({ version: z.literal(1), events: z.array(Entry) })

const file = join(directory, "added.json")
const kept = 1000

export function readAdded(): Entry[] {
  if (!existsSync(file)) return []
  verifyOwner(file, "file")
  try {
    return File.parse(JSON.parse(readFileSync(file, "utf8"))).events
  } catch {
    throw new ClientError(
      "Cannot read the list of added events. Move ~/.whenkit/added.json away to start a new one. Your calendar stays as it is.",
      4,
      "unreadable_history",
      "whenkit added --help",
    )
  }
}

// Two sessions can add at the same time, so wait for the other one.
export async function updateAdded(change: (events: Entry[]) => void) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  verifyOwner(directory, "directory")
  const lock = join(directory, "added.lock")
  for (let tries = 0; ; tries++) {
    try {
      acquire(lock)
      break
    } catch (error) {
      if (tries === 20) throw error
      await sleep(50)
    }
  }
  try {
    const events = readAdded()
    change(events)
    const temp = join(directory, randomUUID())
    writeFileSync(temp, JSON.stringify({ version: 1, events: events.slice(-kept) }), {
      mode: 0o600,
      flag: "wx",
    })
    renameSync(temp, file)
  } finally {
    rmdirSync(lock)
  }
}

export const newId = () => "evt_" + randomBytes(4).toString("hex")

export function silentCount(events: readonly Entry[], agent: string, now = Date.now()) {
  return events
    .filter((e) => e.agent === agent)
    .flatMap((e) => e.log)
    .filter((l) => l.silent && l.at > now - 3600000).length
}
