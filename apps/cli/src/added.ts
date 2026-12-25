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
  on: z
    .array(Weekday)
    .nonempty()
    .optional()
    .describe("Days of the week. With month, one day together with nth."),
  nth: z
    .enum(["first", "second", "third", "fourth", "last"])
    .optional()
    .describe("Only with month and on, such as last with fri for the last Friday."),
  until: z.iso.date().optional().describe("Last day."),
  times: z.int().min(1).max(365).optional(),
})

export const DateChange = z.object({
  date: z.string(),
  later: z.boolean().optional().describe("This date and every later one."),
  removed: z.boolean().optional(),
  title: z.string().optional(),
  start: z.string().optional(),
  end: z.string().optional(),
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
  // Later parts of a series that changed from some date on.
  parts: z.array(z.unknown()).optional(),
  title: z.string(),
  start: z.string(),
  end: z.string(),
  repeat: Repeat.optional(),
  timeZone: z.string().optional(),
  // What changed for one date of a series, or from that date on.
  dates: z.array(DateChange).optional(),
  removed: z.enum(["agent", "owner"]).optional(),
  log: z.array(
    z.object({
      at: z.number(),
      action: z.enum(["added", "changed", "removed"]),
      silent: z.boolean().optional(),
      by: z.literal("owner").optional(),
    }),
  ),
})
export type Entry = z.infer<typeof Entry>
const File = z.object({ version: z.literal(1), events: z.array(Entry) })

function parse<A>(name: string, read: (value: unknown) => A[]): A[] {
  const file = join(directory, name + ".json")
  if (!existsSync(file)) return []
  verifyOwner(file, "file")
  try {
    return read(JSON.parse(readFileSync(file, "utf8")))
  } catch {
    throw new ClientError(
      "Cannot read the list of " +
        (name === "added" ? "added events" : "changes") +
        ". Move ~/.whenkit/" +
        name +
        ".json away to start a new one. Your calendar stays as it is.",
      4,
      "unreadable_history",
      "whenkit " + name + " --help",
    )
  }
}

export const readAdded = () => parse("added", (value) => File.parse(value).events)
export const updateAdded = (change: (events: Entry[]) => void) =>
  update("added", readAdded, change, (events) => ({ version: 1, events: events.slice(-1000) }))

// Two sessions can save at the same time, so wait for the other one.
async function update<A>(
  name: string,
  read: () => A[],
  change: (items: A[]) => void,
  content: (items: A[]) => object,
) {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  verifyOwner(directory, "directory")
  const lock = join(directory, name + ".lock")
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
    const items = read()
    change(items)
    const temp = join(directory, randomUUID())
    writeFileSync(temp, JSON.stringify(content(items)), { mode: 0o600, flag: "wx" })
    renameSync(temp, join(directory, name + ".json"))
  } finally {
    rmdirSync(lock)
  }
}

const times = { title: z.string(), start: z.string(), end: z.string() }
export const Times = z.object(times)
// Changes that agents made, in their own file, because older versions refuse one they do not know.
const Change = z.object({
  id: z.string(),
  agent: z.string(),
  label: z.string(),
  calendar: z.string(),
  ref: z.string(),
  at: z.number(),
  was: Times,
  now: Times,
  later: z.boolean().optional(),
  silent: z.boolean().optional(),
  // Encrypted by the app. Without it, Whenkit cannot take the change back.
  undo: z.string().optional(),
  undone: z.number().optional(),
  // For an event Whenkit added, its ID and what added.json said before.
  event: z.string().optional(),
  entry: Entry.pick({ title: true, start: true, end: true, dates: true }).optional(),
})
export type Change = z.infer<typeof Change>
const Changes = z.object({ version: z.literal(1), changes: z.array(Change) })
export const readChanges = () => parse("changes", (value) => Changes.parse(value).changes)
export const updateChanges = (change: (changes: Change[]) => void) =>
  update("changes", readChanges, change, (changes) => ({
    version: 1,
    // The window promised an undo, so those stay for a week even if there are many.
    changes: changes
      .filter(
        (c, i) =>
          i >= changes.length - 500 || (c.undo && !c.undone && c.at > Date.now() - 7 * 86400000),
      )
      .slice(-5000),
  }))

export const newId = (kind = "evt") => kind + "_" + randomBytes(4).toString("hex")
