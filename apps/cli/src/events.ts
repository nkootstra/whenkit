import { type Calendar, type Grant } from "@whenkit/core"
import { launch } from "@whenkit/eventkit"
import * as Prompt from "effect/cli/Prompt"
import { z } from "zod"
import { nativeApproval } from "./access.js"
import { clientTitle } from "./clients.js"
import {
  newId,
  readAdded,
  Repeat,
  silentCount,
  updateAdded,
  weekdays,
  type Entry,
} from "./added.js"
import { ClientError, invalidOptions } from "./errors.js"
import { cli } from "./invocation.js"
import { localZone } from "./zone.js"
import { credentialProfile, load, newOrExisting, save, type Config } from "./grants.js"
import { choose } from "./prompt.js"
import { app, inventory } from "./providers.js"
import { displayCalendar, text } from "./render.js"

const instant = z.iso.datetime({ offset: true })
const when = z.union([instant, z.iso.date()])
const optionalFields = {
  location: z.string().max(200).optional(),
  notes: z.string().max(1000).optional().describe("Shown to the user before they decide."),
  reminder: z.int().min(0).max(40320).optional().describe("Minutes before the start."),
}
const startText = "RFC 3339 with offset, or a date such as 2026-12-30 for an all-day event."
const endText = "Same form as start. For an all-day event, the last day."
export const eventFields = {
  title: z.string().min(1).max(200),
  start: when.describe(startText),
  end: when.describe(endText),
  ...optionalFields,
  repeat: Repeat.optional().describe("Set until or times unless the user wants no end."),
}
export const changeFields = {
  id: z.string().max(40).describe("From add_event or list_added_events."),
  title: eventFields.title.optional(),
  start: when.optional().describe(startText + " Without end, the length stays the same."),
  end: when.optional().describe(endText),
  ...optionalFields,
}
export const removeFields = { id: changeFields.id }
const Suggestion = z.strictObject(eventFields)
const Change = z.strictObject(changeFields)
export type Suggestion = z.infer<typeof Suggestion>
export type Change = z.infer<typeof Change>
const summary = { id: z.string(), title: z.string(), start: z.string(), end: z.string() }
export const eventResult = {
  added: z.literal(true),
  id: z.string().optional(),
  alreadyAdded: z.literal(true).optional(),
  calendar: z.string(),
  start: z.string(),
  end: z.string(),
}
export const changeResult = { changed: z.literal(true), ...summary }
export const removeResult = { removed: z.literal(true), id: z.string() }
export const listResult = {
  events: z.array(z.object({ ...summary, calendar: z.string(), repeat: Repeat.optional() })),
}

type Profile = Config["profiles"][number]
const calendarKey = (grant: Grant) => JSON.parse(JSON.parse(grant.ref)[2])
const target = (profile: Profile) => profile.grants.find((g) => g.write)

export function addingMode(file: string): "off" | "ask" | "silent" {
  try {
    const grant = target(credentialProfile(newOrExisting(), file))
    return !nativeApproval || !grant ? "off" : grant.silent ? "silent" : "ask"
  } catch {
    return "off"
  }
}
const agentId = (profile: Profile) => profile.digest.slice(0, 32)

const invalid = (message: string) => new ClientError(message, 2, "invalid_event")
const clean = (value?: string) => value && text(value).replace(/\s+/g, " ").trim()
const day = 86400000
const isDay = (value: string) => !value.includes("T")
const today = (now: number) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: localZone() }).format(now)

function prepareTime(start: string, end: string, now: number, repeating = false) {
  if (isDay(start) !== isDay(end)) throw invalid("Use dates for both start and end, or times.")
  const [from, to] = [Date.parse(start), Date.parse(end)]
  if (isDay(start)) {
    if (to < from) throw invalid("The last day must not be before the first.")
    if (to - from > 30 * day) throw invalid("An all-day event can last at most 31 days.")
    if (!repeating && end < today(now))
      throw invalid("That day has passed. Check the date and the year.")
    return { days: [start, end] }
  }
  if (to <= from) throw invalid("The end must be later than the start.")
  if (!repeating && to <= now) throw invalid("That time has passed. Check the date and the year.")
  if (to - from > 7 * day) throw invalid("An event can last at most 7 days.")
  return { start: from, end: to }
}

function prepareDetails({ title, location, notes, reminder }: Omit<Partial<Suggestion>, "repeat">) {
  const name = clean(title)
  if (title !== undefined && !name) throw invalid("Give the event a title.")
  const place = clean(location)
  const memo = notes?.split(/\r?\n/).map(text).join("\n").trim()
  return {
    ...(name ? { title: name } : {}),
    ...(place ? { location: place } : {}),
    ...(memo ? { notes: memo } : {}),
    ...(reminder === undefined ? {} : { reminder }),
  }
}

function prepareRepeat(repeat: z.infer<typeof Repeat>, start: string, now: number) {
  const { every, interval, on, until, times } = repeat
  const first = isDay(start) ? start : today(Date.parse(start))
  if (until && times) throw invalid("Set either until or times, not both.")
  if (until && (until < first || until < today(now)))
    throw invalid("The last day of the repeat must be later.")
  if (on && every !== "week") throw invalid("Use on only with every week.")
  const days = on && [...new Set(on)].map((d) => weekdays.indexOf(d)).sort()
  // Calendars show the first event even if its day is not in the list.
  if (days && !days.includes(new Date(first).getUTCDay()))
    throw invalid("Start on one of the days it repeats.")
  return {
    every,
    ...(interval ? { interval } : {}),
    ...(days ? { on: days.map((d) => d + 1) } : {}),
    ...(until ? { until } : {}),
    ...(times ? { times } : {}),
  }
}

// What the owner reads is exactly what gets saved, so hidden characters go first.
export function prepare(input: Suggestion, now = Date.now()) {
  const { start, end, repeat, ...details } = Suggestion.parse(input)
  return {
    ...prepareDetails(details),
    ...prepareTime(start, end, now),
    ...(repeat ? { repeats: prepareRepeat(repeat, start, now) } : {}),
  }
}

const reply = z.object({
  v: z.literal(1),
  status: z.enum([
    "added",
    "changed",
    "removed",
    "present",
    "missing",
    "unknown",
    "cancelled",
    "denied",
    "unavailable",
    "failed",
  ]),
  receipt: z.unknown().optional(),
  // The app says whether it skipped the window. Asking for that is no guarantee.
  silent: z.boolean().optional(),
})
type Ask = (request: string, signal?: AbortSignal) => Promise<string>
const askOwner: Ask = (request, signal) => launch(app, "add", request, signal)
const askChange: Ask = (request, signal) => launch(app, "change", request, signal)
const send = async (ask: Ask, request: object, signal?: AbortSignal) =>
  reply.parse(JSON.parse(await ask(JSON.stringify(request), signal)))

// A confused agent should not fill a calendar. Past this, the window comes back.
const hourly = 10
// Without a record there is no limit and no way back, so the window decides from then on.
let unrecorded = false
function silentNow(grant: Grant, agent: string) {
  try {
    return grant.silent === true && !unrecorded && silentCount(readAdded(), agent) < hourly
  } catch {
    return false
  }
}
async function record(change: (events: Entry[]) => void) {
  try {
    await updateAdded(change)
    return true
  } catch {
    unrecorded = true
    return false
  }
}

function allowed(file: string) {
  const config = newOrExisting()
  const profile = credentialProfile(config, file)
  const grant = target(profile)
  if (!grant)
    throw new ClientError(
      "The user has not allowed this app to suggest events. They can turn it on with `npx whenkit@latest setup`.",
      3,
      "events_off",
    )
  if (config.paused)
    throw new ClientError(
      "The user paused Whenkit. Nothing was changed. They can turn it on again with `npx whenkit@latest resume`.",
      3,
      "paused",
    )
  const client = profile.client ? clientTitle(profile.client) : "“" + text(profile.label) + "”"
  return { profile, grant, client, agent: agentId(profile) }
}

// Finds an event by its first form or its current one, so a moved event is not added twice.
const eventKey = ({
  ref,
  title,
  start,
  end,
  repeat,
}: Pick<Entry, "ref" | "title" | "start" | "end" | "repeat">) =>
  JSON.stringify([
    ref,
    title,
    ...[start, end].map((t) => (isDay(t) ? t : Date.parse(t))),
    repeat && { ...repeat, ...(repeat.on ? { on: [...new Set(repeat.on)].sort() } : {}) },
  ])

let waiting = false
async function oneAtATime<A>(run: () => Promise<A>) {
  if (waiting)
    throw new ClientError(
      "Another event is still waiting for the user's answer. Suggest one at a time.",
      4,
      "event_pending",
    )
  waiting = true
  try {
    return await run()
  } finally {
    waiting = false
  }
}

export const addEvent = (
  file: string,
  input: Suggestion,
  signal?: AbortSignal,
  ask: Ask = askOwner,
  change: Ask = askChange,
) =>
  oneAtATime(async () => {
    const event = prepare(input)
    const { profile, grant, client, agent } = allowed(file)
    const title = event.title ?? input.title
    const key = eventKey({ ...input, title, ref: grant.ref })
    const result = (id?: string) => ({
      added: true as const,
      ...(id ? { id } : {}),
      calendar: grant.alias,
      start: input.start,
      end: input.end,
    })

    let known: Entry | undefined
    try {
      known = readAdded().findLast(
        (e) => e.agent === agent && (e.key === key || eventKey(e) === key),
      )
    } catch {
      /* The window decides, because silentNow fails too. */
    }
    if (known && !known.removed) {
      const { status } = await send(
        change,
        { action: "check", receipt: known.receipt, agent },
        signal,
      )
      const { id, calendar } = known
      if (status === "present")
        return {
          ...result(id),
          alreadyAdded: true as const,
          calendar,
          start: known.start,
          end: known.end,
        }
      // Anything else means Whenkit cannot tell, so the window decides.
      known.removed = "owner"
      if (status === "missing")
        await record((events) => {
          for (const e of events) if (e.id === id) e.removed = "owner"
        })
    }
    // Someone who deleted an event should not see it return on the next run.
    const silent = known?.removed !== "owner" && silentNow(grant, agent)
    const {
      status,
      receipt,
      silent: unasked,
    } = await send(
      ask,
      { ...event, client, calendar: calendarKey(grant), agent, ...(silent ? { silent } : {}) },
      signal,
    )
    if (status === "added") {
      const id = newId()
      const saved = await record((events) => {
        events.push({
          id,
          agent,
          label: profile.label,
          calendar: grant.alias,
          ref: grant.ref,
          key,
          receipt,
          title,
          start: input.start,
          end: input.end,
          ...(input.repeat ? { repeat: input.repeat } : {}),
          log: [{ at: Date.now(), action: "added", ...(unasked ? { silent: true } : {}) }],
        })
      })
      return result(saved && receipt ? id : undefined)
    }
    if (status === "cancelled")
      throw new ClientError(
        "The user did not add this event. Do not suggest it again unless they ask.",
        3,
        "declined",
      )
    throw new ClientError(
      status === "failed"
        ? "Apple Calendar did not save the event. Nothing was added."
        : "Whenkit can no longer add to that calendar. Nothing was added. The user can check it with `npx whenkit@latest setup`.",
      4,
      "not_added",
    )
  })

function notChanged(status: string) {
  if (status === "cancelled")
    return new ClientError(
      "The user kept the event as it is. Do not ask again unless they do.",
      3,
      "declined",
    )
  if (status === "missing")
    return new ClientError("That event is no longer in the calendar.", 4, "event_missing")
  return new ClientError(
    status === "unknown"
      ? "Whenkit cannot confirm that it added this event, so it left it alone."
      : "Apple Calendar did not change the event.",
    4,
    "not_changed",
  )
}

function find(id: string, mine: (event: Entry) => boolean) {
  const event = readAdded().find((e) => e.id === id && mine(e))
  if (!event)
    throw new ClientError(
      "Whenkit did not add an event with that ID. It can change only events it added.",
      2,
      "unknown_event",
      "whenkit added",
    )
  if (event.removed)
    throw new ClientError("That event was already removed.", 2, "event_missing", "whenkit added")
  return event
}

async function apply(
  entry: Entry,
  request: { action: "change" | "remove"; silent?: true; [field: string]: unknown },
  update: Partial<Entry>,
  by: "agent" | "owner",
  ask: Ask,
  signal?: AbortSignal,
) {
  const { status, receipt, silent } = await send(
    ask,
    { ...request, receipt: entry.receipt },
    signal,
  )
  const done = request.action === "remove" ? "removed" : "changed"
  if (status !== done && status !== "missing") throw notChanged(status)
  const removed = status === "missing" ? "owner" : done === "removed" ? by : undefined
  await record((events) => {
    const saved = events.find((e) => e.id === entry.id)
    if (!saved) return
    if (removed) saved.removed = removed
    if (status === "missing") return
    Object.assign(saved, update, receipt ? { receipt } : {})
    saved.log.push({
      at: Date.now(),
      action: done,
      ...(silent ? { silent } : {}),
    })
  })
  if (status === "missing") throw notChanged(status)
}

export const changeEvent = (
  file: string,
  input: Change,
  signal?: AbortSignal,
  ask: Ask = askChange,
) =>
  oneAtATime(async () => {
    const { id, start, end, ...rest } = Change.parse(input)
    const { grant, client, agent } = allowed(file)
    const entry = find(id, (e) => e.agent === agent && e.ref === grant.ref)
    const details = prepareDetails(rest)
    const moving = start !== undefined || end !== undefined
    if (!moving && !Object.keys(details).length) throw invalid("Say what to change.")
    if (moving && entry.repeat)
      throw invalid("To move a repeating event, remove it and add a new one.")
    const from = start ?? entry.start
    const to = end ?? (start ? shifted(entry, start) : entry.end)
    const time = moving ? prepareTime(from, to, Date.now()) : {}
    const silent = silentNow(grant, agent)
    const title = details.title ?? entry.title
    await apply(
      entry,
      { action: "change", client, agent, ...details, ...time, ...(silent ? { silent } : {}) },
      { title, start: from, end: to },
      "agent",
      ask,
      signal,
    )
    return { changed: true as const, id, title, start: from, end: to }
  })

// Keeps the length when only the start moves.
function shifted(entry: Entry, start: string) {
  if (isDay(start) !== isDay(entry.start))
    throw invalid("Give both start and end to switch between times and whole days.")
  const end = Date.parse(start) + Date.parse(entry.end) - Date.parse(entry.start)
  if (isDay(start)) return new Date(end).toISOString().slice(0, 10)
  const [offset] = /Z$|[+-]\d\d:\d\d$/.exec(start) ?? ["Z"]
  if (offset === "Z") return new Date(end).toISOString()
  const [hours, minutes] = offset.slice(1).split(":").map(Number)
  const ahead = (offset[0] === "-" ? -1 : 1) * (hours * 60 + minutes) * 60000
  return new Date(end + ahead).toISOString().slice(0, 19) + offset
}

export const removeEvent = (
  file: string,
  { id }: { id: string },
  signal?: AbortSignal,
  ask: Ask = askChange,
) =>
  oneAtATime(async () => {
    const { grant, client, agent } = allowed(file)
    const entry = find(id, (e) => e.agent === agent && e.ref === grant.ref)
    const silent = silentNow(grant, agent)
    await apply(
      entry,
      { action: "remove", client, agent, ...(silent ? { silent } : {}) },
      {},
      "agent",
      ask,
      signal,
    )
    return { removed: true as const, id }
  })

const over = (event: Entry, now: number) =>
  !event.repeat && (isDay(event.end) ? event.end < today(now) : Date.parse(event.end) <= now)

export function listAdded(file: string) {
  const { grant, agent } = allowed(file)
  const events = readAdded()
    .filter((e) => e.agent === agent && e.ref === grant.ref && !e.removed && !over(e, Date.now()))
    .slice(-50)
    .map(({ id, title, start, end, calendar, repeat }) => ({
      id,
      title,
      start,
      end,
      calendar,
      ...(repeat ? { repeat } : {}),
    }))
  return { events }
}

export const agentEvents = (file: string) => ({
  silent: addingMode(file) === "silent",
  add: addEvent.bind(null, file),
  change: changeEvent.bind(null, file),
  remove: removeEvent.bind(null, file),
  list: () => listAdded(file),
})
export type AgentEvents = ReturnType<typeof agentEvents>

// For the owner. The window asks here too, so an agent with a terminal cannot answer.
export async function addedCommand(
  args: string[],
  json: boolean,
  interactive: boolean,
  ask: Ask = askChange,
) {
  const [, action, id] = args
  if (action === "remove" && id && args.length === 3 && !json) {
    if (!interactive)
      throw new ClientError(
        "Run this command in an interactive terminal.",
        2,
        "interactive_required",
        "whenkit added --help",
      )
    const entry = find(id, () => true)
    console.error("Answer in the Whenkit window.")
    await apply(entry, { action: "remove" }, {}, "owner", ask)
    console.error("Removed " + text(entry.title) + ".")
    return 0
  }
  if (args.length !== 1) throw invalidOptions("added")
  const events = readAdded().slice(-50).reverse()
  if (json) {
    console.log(
      JSON.stringify({
        events: events.map(({ id, label, title, start, end, repeat, removed, log }) => ({
          id,
          agent: label,
          title,
          start,
          end,
          ...(repeat ? { repeat } : {}),
          removed: Boolean(removed),
          log,
        })),
      }),
    )
    return 0
  }
  if (!events.length) console.log("No agent has added events.")
  const format = (options: Intl.DateTimeFormatOptions, zone = localZone()) =>
    new Intl.DateTimeFormat(undefined, { ...options, timeZone: zone })
  const time = format({ dateStyle: "medium", timeStyle: "short" })
  for (const { id, label, title, start, repeat, removed, log } of events) {
    const at = isDay(start)
      ? format({ dateStyle: "medium" }, "UTC").format(Date.parse(start)) + ", all day"
      : time.format(Date.parse(start))
    console.log(
      [id, at + (repeat ? ", repeats" : ""), text(title), ...(removed ? ["Removed"] : [])].join(
        "  ·  ",
      ),
    )
    for (const l of log)
      console.log(
        "  " +
          (l.action[0].toUpperCase() + l.action.slice(1)) +
          " " +
          time.format(l.at) +
          (l.action === "added" ? " by " + text(label) : "") +
          (l.silent ? ", without asking" : ""),
      )
  }
  if (events.some((e) => !e.removed))
    console.error("\nTo remove one, run " + cli + " added remove ID.")
  return 0
}

const permission = z.object({
  v: z.literal(1),
  status: z.enum(["approved", "cancelled", "denied", "unavailable", "failed"]),
})
const askSilent: Ask = (request, signal) => launch(app, "silent", request, signal)

// The owner decides in a window, so an agent with a terminal cannot turn this on.
export async function allowSilent(label: string, ask: Ask = askSilent, forgetting?: Ask) {
  const config = newOrExisting()
  const profile = config.profiles.find((p) => p.label === label)
  const grant = profile && target(profile)
  if (!grant)
    throw new ClientError("Let it suggest events first.", 2, "events_off", "whenkit setup")
  const client = profile.client ? clientTitle(profile.client) : text(label)
  console.error("Answer in the Whenkit window.")
  const { status } = permission.parse(
    JSON.parse(
      await ask(JSON.stringify({ agent: agentId(profile), client, calendar: calendarKey(grant) })),
    ),
  )
  if (status !== "approved")
    throw new ClientError(
      status === "cancelled"
        ? "Whenkit keeps asking before it adds an event."
        : "Whenkit could not save this choice, so it keeps asking.",
      status === "cancelled" ? 3 : 4,
      status === "cancelled" ? "cancelled" : "not_saved",
      "whenkit setup",
    )
  profile.grants[profile.grants.indexOf(grant)] = { ...grant, silent: true }
  try {
    save(config)
  } catch (error) {
    await forgetSilent(profile, forgetting)
    throw error
  }
  console.error(client + " can now add events without asking. Start a new session to use it.")
}

const forget: Ask = (request) => launch(app, "ask-again", request)
// The app keeps its own record. While that exists, an edited settings file could bring this back.
export async function forgetSilent(profile?: Config["profiles"][number], ask: Ask = forget) {
  if (!profile?.grants.some((g) => g.silent)) return
  try {
    const { status } = JSON.parse(await ask(JSON.stringify({ agent: agentId(profile) })))
    if (status === "removed") return
  } catch {
    /* Say how to finish by hand. */
  }
  console.error(
    "Could not remove the saved approval. Open Keychain Access and delete the item that starts with “Whenkit:”.",
  )
}

// Unsharing the calendar ends the approval too. Sharing it again later starts with asking.
export async function forgetUnshared(
  before: readonly Grant[],
  after: Config["profiles"][number],
  ask?: Ask,
) {
  if (!after.grants.some((g) => g.silent))
    await forgetSilent({ ...after, grants: [...before] }, ask)
}

export async function askAgain(label: string, ask?: Ask) {
  const config = load()
  await forgetSilent(
    config.profiles.find((p) => p.label === label),
    ask,
  )
  const grants: Grant[] = config.profiles.find((p) => p.label === label)?.grants ?? []
  for (const [i, { silent: _, ...grant }] of grants.entries()) grants[i] = grant
  save(config)
  console.error("Whenkit asks again before it adds an event.")
}

type PickCalendar = (items: readonly Calendar[]) => Promise<Calendar | undefined>
const pickCalendar: PickCalendar = (items) =>
  choose(
    Prompt.Select<Calendar | undefined>({
      message: "Where may it add events? You approve each one in a window.",
      choices: [
        ...items.map((c) => ({ title: displayCalendar(c), value: c })),
        { title: "Back", value: undefined },
      ],
    }),
  )

// One calendar per agent, so the agent never has to choose and the owner knows where to look.
export async function allowEvents(label: string, pick: PickCalendar = pickCalendar) {
  const config = newOrExisting()
  const profile = config.profiles.find((p) => p.label === label)
  if (!profile) throw new ClientError("Unknown agent.", 2, "invalid_profile", "whenkit setup")
  const shared = new Set(profile.grants.map((g) => g.ref))
  const items = (await inventory(config)).filter((c) => c.writable && shared.has(c.ref))
  if (!items.length)
    throw new ClientError(
      "None of the calendars you share can be added to. Subscriptions and links are read-only. Share one of your own calendars first.",
      3,
      "no_writable_calendar",
      "whenkit setup",
    )
  const chosen = await pick(items)
  if (!chosen) return false
  setTarget(profile.grants, chosen.ref)
  save(config)
  console.error(
    (profile.client ? clientTitle(profile.client) : text(label)) +
      " can suggest events for " +
      displayCalendar(chosen) +
      ". Nothing is added until you click Add Event. Start a new session to use it.",
  )
  return true
}

export async function stopEvents(label: string, ask?: Ask) {
  const config = load()
  const profile = config.profiles.find((p) => p.label === label)
  if (!profile) throw new ClientError("Unknown agent.", 2, "invalid_profile", "whenkit setup")
  await forgetSilent(profile, ask)
  setTarget(profile.grants)
  save(config)
  console.error("It can no longer suggest events. Events you added stay in your calendar.")
}

function setTarget(grants: Grant[], ref?: string) {
  for (const [i, { write: _, silent: __, ...grant }] of grants.entries())
    grants[i] = grant.ref === ref ? { ...grant, write: true } : grant
}
