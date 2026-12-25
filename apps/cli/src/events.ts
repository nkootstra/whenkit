import { type Calendar, type Grant } from "@whenkit/core"
import { launch } from "@whenkit/eventkit"
import { Temporal } from "@js-temporal/polyfill"
import * as Prompt from "effect/cli/Prompt"
import { z } from "zod"
import { nativeApproval } from "./access.js"
import { clientTitle } from "./clients.js"
import {
  DateChange,
  newId,
  readAdded,
  readChanges,
  Repeat,
  Times,
  updateChanges,
  type Change as Changed,
  updateAdded,
  weekdays,
  type Entry,
} from "./added.js"
import { ClientError, invalidOptions } from "./errors.js"
import { cli } from "./invocation.js"
import { localZone } from "./zone.js"
import { credentialProfile, load, newOrExisting, save, type Config } from "./grants.js"
import { choose } from "./prompt.js"
import { app, inventory, quickChange } from "./providers.js"
import { displayCalendar, text } from "./render.js"

const instant = z.iso.datetime({ offset: true })
const when = z.union([instant, z.iso.date()])
const optionalFields = {
  location: z.string().max(200).optional(),
  notes: z
    .string()
    .max(1000)
    .optional()
    .describe(
      "Saved in the user's calendar. Only what they need during the event, such as a code or what to bring. Never your own remarks, assumptions or progress. Tell those in chat.",
    ),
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
  timeZone: z
    .string()
    .max(60)
    .optional()
    .describe(
      "Only for an event that follows the clock of another place, such as America/New_York for a weekly call at 9:00 in New York. Without it, the event follows the user's own time zone.",
    ),
}
const mostEvents = 20
export const batchFields = { events: z.array(z.strictObject(eventFields)).min(1).max(mostEvents) }
const dateFields = {
  date: z.iso
    .date()
    .optional()
    .describe(
      "Only for an event you added: one date of the series, as list_events shows it. The other dates stay.",
    ),
  later: z
    .boolean()
    .optional()
    .describe("With date, or an ID from list_events: this date and every later one."),
}
export const changeFields = {
  id: z.string().max(40).describe("From list_events, add_event or list_added_events."),
  title: eventFields.title.optional(),
  start: when.optional().describe(startText + " Without end, the length stays the same."),
  end: when.optional().describe(endText),
  ...optionalFields,
  repeat: Repeat.optional().describe("A new pattern or end for the series. Replaces the old one."),
  ...dateFields,
}
export const removeFields = {
  id: z.string().max(40).describe("From add_event or list_added_events."),
  ...dateFields,
}
const Suggestion = z.strictObject(eventFields)
const Change = z.strictObject(changeFields)
const Removal = z.strictObject(removeFields)
type Removal = z.infer<typeof Removal>
export type Suggestion = z.infer<typeof Suggestion>
export type Change = z.infer<typeof Change>
const summary = { id: z.string(), title: z.string(), start: z.string(), end: z.string() }
const how = {
  approvedInWindow: z.boolean().optional().describe("False if the user was not asked."),
  note: z.string().optional().describe("Tell the user."),
}
export const eventResult = {
  added: z.literal(true),
  id: z.string().optional(),
  alreadyAdded: z.literal(true).optional(),
  calendar: z.string(),
  start: z.string(),
  end: z.string(),
  ...how,
}
export const batchResult = {
  calendar: z.string(),
  events: z.array(
    z.object({
      title: z.string(),
      added: z.boolean().describe("False if the user left this one out."),
      id: z.string().optional(),
      alreadyAdded: z.literal(true).optional(),
      start: z.string(),
      end: z.string(),
    }),
  ),
  ...how,
}
const scope = {
  date: z.string().optional(),
  later: z.boolean().optional().describe("The date and every later one."),
}
const undoId = z.string().optional().describe("For undo_changes. Missing if it cannot be undone.")
export const changeResult = {
  changed: z.literal(true),
  ...summary,
  id: z.string().optional().describe("Only for an event you added. Others get a new ID."),
  was: Times.optional().describe("Before the change."),
  undoId,
  ...scope,
  ...how,
}
export const removeResult = { removed: z.literal(true), id: z.string(), ...scope, ...how }
export const listResult = {
  events: z.array(
    z.object({
      ...summary,
      calendar: z.string(),
      repeat: Repeat.optional(),
      timeZone: z.string().optional(),
      changedDates: z.array(DateChange).optional(),
      addedAt: z.string().optional(),
      changedAt: z.string().optional(),
      removedAt: z.string().optional(),
      removedBy: z.enum(["you", "user"]).optional(),
    }),
  ),
}

type Profile = Config["profiles"][number]
export const calendarKey = (grant: Grant) => JSON.parse(JSON.parse(grant.ref)[2])
export const isApple = (grant: Grant) => {
  try {
    return typeof calendarKey(grant)?.source === "string"
  } catch {
    return false
  }
}
export const target = (profile: Profile) => profile.grants.find((g) => g.write)

export function addingMode(file: string): "off" | "ask" | "silent" {
  try {
    const grant = target(credentialProfile(newOrExisting(), file))
    return !nativeApproval || !grant ? "off" : grant.silent ? "silent" : "ask"
  } catch {
    return "off"
  }
}
export const agentId = (profile: Profile) => profile.digest.slice(0, 32)

export const invalid = (message: string) => new ClientError(message, 2, "invalid_event")
const clean = (value?: string) => value && text(value).replace(/\s+/g, " ").trim()
export const day = 86400000
const isDay = (value: string) => !value.includes("T")
const today = (now: number, zone = localZone()) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(now)

export function prepareTime(start: string, end: string, now: number, repeating = false) {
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

export function prepareDetails({
  title,
  location,
  notes,
  reminder,
}: Omit<Partial<Suggestion>, "repeat" | "timeZone">) {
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

const ordinals = { first: 1, second: 2, third: 3, fourth: 4, last: -1 }
export function prepareRepeat(
  repeat: z.infer<typeof Repeat>,
  start: string,
  now: number,
  zone?: string,
  begun = false,
) {
  const { every, interval, on, nth, until, times } = repeat
  const first = isDay(start) ? start : today(Date.parse(start), zone)
  if (until && times) throw invalid("Set either until or times, not both.")
  if (until && (until < first || (!begun && until < today(now))))
    throw invalid("The last day of the repeat must be later.")
  if (nth ? every !== "month" || on?.length !== 1 : on && every !== "week")
    throw invalid("Use on with every week. With every month, give one day and nth.")
  const days = on && [...new Set(on)].map((d) => weekdays.indexOf(d)).sort()
  const date = new Date(first)
  // Calendars show the first event even if its day is not in the list.
  if (days && !days.includes(date.getUTCDay()))
    throw invalid("Start on one of the days it repeats.")
  if (nth) {
    const week = Math.ceil(date.getUTCDate() / 7)
    const last = new Date(date.getTime() + 7 * day).getUTCMonth() !== date.getUTCMonth()
    if (nth === "last" ? !last : week !== ordinals[nth])
      throw invalid("Start on the " + nth + " " + on?.[0] + " of a month.")
  }
  return {
    every,
    ...(interval ? { interval } : {}),
    ...(days ? { on: days.map((d) => d + 1) } : {}),
    ...(nth ? { nth: ordinals[nth] } : {}),
    ...(until ? { until } : {}),
    ...(times ? { times } : {}),
  }
}

function prepareZone(zone: string | undefined, start: string) {
  if (!zone) return {}
  if (isDay(start)) throw invalid("A whole day has no time zone. Leave timeZone out.")
  try {
    if (/^[+-]/.test(zone)) throw Error()
    return { zone: new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone }
  } catch {
    throw invalid("Use a named time zone, such as America/New_York.")
  }
}

// What the owner reads is exactly what gets saved, so hidden characters go first.
export function prepare(input: Suggestion, now = Date.now()) {
  const { start, end, repeat, timeZone, ...details } = Suggestion.parse(input)
  const zone = prepareZone(timeZone, start)
  return {
    ...prepareDetails(details),
    ...prepareTime(start, end, now),
    ...zone,
    ...(repeat ? { repeats: prepareRepeat(repeat, start, now, zone.zone) } : {}),
  }
}

const reply = z.object({
  v: z.literal(1),
  status: z.enum([
    "added",
    "changed",
    "removed",
    "undone",
    "present",
    "missing",
    "no_date",
    "split",
    "unknown",
    "stale",
    "guests",
    "detached",
    "cancelled",
    "denied",
    "unavailable",
    "failed",
  ]),
  receipt: z.unknown().optional(),
  // The app says whether it skipped the window. Asking for that is no guarantee.
  silent: z.boolean().optional(),
  results: z.array(z.object({ added: z.boolean(), receipt: z.unknown().optional() })).optional(),
  parts: z.array(z.unknown()).optional(),
  gone: z.boolean().optional(),
  partial: z.boolean().optional(),
  undo: z.string().optional(),
  always: z.boolean().optional(),
  limited: z.boolean().optional(),
})
export type Ask = (request: string, signal?: AbortSignal) => Promise<string>
// The open reader can do what needs no window. Everything else gets a process of its own.
const askApp =
  (mode: "add" | "change"): Ask =>
  async (request, signal) => {
    const quick = quickChange()
    const input = JSON.parse(request)
    if (quick && (input.silent || input.action === "check")) {
      const answer = await quick(mode, input, signal)
      if (JSON.parse(answer).status !== "ask") return answer
    }
    return launch(app, mode, request, signal)
  }
const askOwner = askApp("add")
export const askChange = askApp("change")
export async function send(ask: Ask, request: object, signal?: AbortSignal) {
  try {
    return reply.parse(JSON.parse(await ask(JSON.stringify(request), signal)))
  } catch {
    throw new ClientError(
      "Whenkit got no clear answer from its Mac app, so it cannot tell whether the calendar changed. Look at the calendar before you try again.",
      4,
      "unconfirmed",
    )
  }
}

// Without a record there is no limit and no way back, so the window decides from then on.
let unrecorded = false
export function silentNow(wanted?: boolean): { silent?: true } {
  try {
    if (!wanted || unrecorded) return {}
    readAdded()
    readChanges()
    return { silent: true }
  } catch {
    return {}
  }
}
export const outcome = (
  silent: boolean | undefined,
  limited: boolean | undefined,
  partial?: boolean,
) => ({
  approvedInWindow: !silent,
  ...(partial
    ? {
        note: "The change is saved, but Apple Calendar did not update every date of the series. Check the dates with list_events and tell the user which ones are wrong.",
      }
    : limited
      ? {
          note: "Whenkit asked the user, because you reached the hourly limit for changes without asking. They can change it with `npx whenkit@latest setup`.",
        }
      : {}),
})
async function saved(save: () => Promise<void>) {
  try {
    await save()
    return true
  } catch {
    unrecorded = true
    return false
  }
}

const record = (change: (events: Entry[]) => void) => saved(() => updateAdded(change))
export const recordChange = (change: (changes: Changed[]) => void) =>
  saved(() => updateChanges(change))

export function caller(file: string) {
  const config = newOrExisting()
  const profile = credentialProfile(config, file)
  if (config.paused)
    throw new ClientError(
      "The user paused Whenkit. Nothing was changed. They can turn it on again with `npx whenkit@latest resume`.",
      3,
      "paused",
    )
  const client = profile.client ? clientTitle(profile.client) : "“" + text(profile.label) + "”"
  return { profile, client, agent: agentId(profile) }
}
function allowed(file: string) {
  const found = caller(file)
  const grant = target(found.profile)
  if (!grant)
    throw new ClientError(
      "The user has not allowed this app to add events. They can turn it on with `npx whenkit@latest setup`.",
      3,
      "events_off",
    )
  return { ...found, grant }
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
export async function oneAtATime<A>(run: () => Promise<A>) {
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

const cannotAdd = (status: string) =>
  status === "cancelled"
    ? new ClientError(
        "The user did not add this. Do not suggest it again unless they ask.",
        3,
        "declined",
      )
    : new ClientError(
        status === "failed"
          ? "Apple Calendar did not save it. Nothing was added."
          : "Whenkit can no longer add to that calendar. Nothing was added. The user can check it with `npx whenkit@latest setup`.",
        4,
        "not_added",
      )

export const addEvents = (
  file: string,
  { events: inputs }: { events: Suggestion[] },
  signal?: AbortSignal,
  ask: Ask = askOwner,
  change: Ask = askChange,
) =>
  oneAtATime(async () => {
    const { profile, grant, client, agent } = allowed(file)
    if (!inputs.length || inputs.length > mostEvents)
      throw invalid("Add 1 to " + mostEvents + " events at a time.")
    const items = inputs.map((input, i) => {
      try {
        const event = prepare(input)
        const title = event.title ?? input.title
        return { input, event, title, key: eventKey({ ...input, title, ref: grant.ref }) }
      } catch (error) {
        if (inputs.length === 1 || !(error instanceof ClientError)) throw error
        throw invalid("Event " + (i + 1) + ": " + error.message + " Nothing was added.")
      }
    })
    if (new Set(items.map((i) => i.key)).size !== items.length)
      throw invalid("The list has the same event twice. Nothing was added.")

    let returned = false
    const found = new Map<string, Entry>()
    for (const { key } of items) {
      const known = await alreadyAdded(key, agent, change, signal)
      if (known === "removed") returned = true
      else if (known) found.set(key, known)
    }
    const fresh = items.filter((i) => !found.has(i.key))
    const saved = new Map<string, string | undefined>()
    let how = {}
    if (fresh.length) {
      // Someone who deleted an event should not see it return on the next run.
      const mode = returned ? {} : silentNow(grant.silent)
      const answer = await send(
        ask,
        {
          client,
          calendar: calendarKey(grant),
          agent,
          ...mode,
          events: fresh.map((i) => i.event),
        },
        signal,
      )
      if (answer.status !== "added") throw cannotAdd(answer.status)
      const results = answer.results ?? [{ added: true, receipt: answer.receipt }]
      const added = fresh.flatMap(({ input, title, key }, i) => {
        if (!results[i]?.added) return []
        const { receipt } = results[i]
        const { start, end, repeat, timeZone } = input
        const entry: Entry = {
          id: newId(),
          agent,
          label: profile.label,
          calendar: grant.alias,
          ref: grant.ref,
          key,
          receipt,
          title,
          start,
          end,
          ...(repeat ? { repeat } : {}),
          ...(timeZone ? { timeZone } : {}),
          log: [{ at: Date.now(), action: "added", ...(answer.silent ? { silent: true } : {}) }],
        }
        return [entry]
      })
      const recorded = await record((events) => events.push(...added))
      for (const { key, id, receipt } of added) saved.set(key, recorded && receipt ? id : undefined)
      how = outcome(answer.silent, answer.limited)
    }
    return {
      calendar: found.values().next().value?.calendar ?? grant.alias,
      events: items.map(({ input, title, key }) => {
        const known = found.get(key)
        const id = known?.id ?? saved.get(key)
        return {
          title: known?.title ?? title,
          added: Boolean(known) || saved.has(key),
          ...(id ? { id } : {}),
          ...(known ? { alreadyAdded: true as const } : {}),
          start: known?.start ?? input.start,
          end: known?.end ?? input.end,
        }
      }),
      ...how,
    }
  })

export async function addEvent(
  file: string,
  input: Suggestion,
  signal?: AbortSignal,
  ask?: Ask,
  change?: Ask,
) {
  const { events, calendar, ...how } = await addEvents(
    file,
    { events: [input] },
    signal,
    ask,
    change,
  )
  const { title: _, ...event } = events[0]
  return { ...event, added: true as const, calendar, ...how }
}

// Finds the event of an earlier run. "removed" means the owner deleted it since.
async function alreadyAdded(key: string, agent: string, change: Ask, signal?: AbortSignal) {
  let known: Entry | undefined
  try {
    known = readAdded().findLast((e) => e.agent === agent && (e.key === key || eventKey(e) === key))
  } catch {
    /* The window decides, because silentNow fails too. */
  }
  if (!known) return
  if (known.removed) return known.removed === "owner" ? "removed" : undefined
  const { id, receipt, parts } = known
  const { status } = await send(change, { action: "check", receipt, parts, agent }, signal)
  if (status === "present") return known
  // Anything else means Whenkit cannot tell, so the window decides.
  if (status === "missing")
    await record((events) => {
      for (const e of events) if (e.id === id) e.removed = "owner"
    })
  return "removed"
}

export function notChanged(status: string) {
  if (status === "cancelled")
    return new ClientError(
      "The user kept the event as it is. Do not ask again unless they do.",
      3,
      "declined",
    )
  if (status === "missing")
    return new ClientError("That event is no longer in the calendar.", 4, "event_missing")
  if (status === "no_date")
    return new ClientError(
      "The series has no event on that date. Check its dates with list_events.",
      2,
      "no_date",
    )
  if (status === "split")
    return new ClientError(
      "Later dates of this series already have their own time or pattern. Say which dates to change with date and later.",
      2,
      "split_series",
    )
  if (status === "stale")
    return new ClientError(
      "That event changed since you read it, so nothing was changed. Read it again with list_events.",
      4,
      "event_changed",
    )
  if (status === "detached")
    return new ClientError(
      "That date was changed on its own before, so it does not lead to the later ones. Use the ID of the next date of the series.",
      2,
      "changed_date",
    )
  if (status === "guests")
    return new ClientError(
      "That event has guests. Whenkit leaves those alone, because a change could send them messages. The user can change it in their calendar.",
      3,
      "has_guests",
    )
  return new ClientError(
    status === "unknown"
      ? "Whenkit cannot confirm where this came from, so it left the event alone."
      : "Apple Calendar did not change the event. A series that repeats on several days cannot move to another day.",
    4,
    "not_changed",
  )
}

function find(id: string, mine: (event: Entry) => boolean) {
  const event = readAdded().find((e) => e.id === id && mine(e))
  if (!event)
    throw new ClientError(
      "Whenkit did not add an event with that ID. To change another event, use its ID from list_events.",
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
  update: (entry: Entry) => void,
  by: "agent" | "owner",
  ask: Ask,
  signal?: AbortSignal,
  // What the owner sees change, if that is not the whole series.
  seen?: Pick<Changed, "was" | "now">,
) {
  const { status, receipt, parts, silent, gone, partial, undo, limited } = await send(
    ask,
    { ...request, receipt: entry.receipt, parts: entry.parts },
    signal,
  )
  const done = request.action === "remove" ? "removed" : "changed"
  if (status !== done && status !== "missing") throw notChanged(status)
  // Without a date, removing takes the whole event. If that stopped halfway, the rest can still go.
  const all = done === "removed" && (gone || (!request.date && !partial))
  const removed = status === "missing" ? "owner" : all ? by : undefined
  let now: Entry | undefined
  const recorded = await record((events) => {
    const saved = events.find((e) => e.id === entry.id)
    if (!saved) return
    now = saved
    if (removed) saved.removed = removed
    if (status === "missing") return
    update(saved)
    if (receipt) Object.assign(saved, { receipt, parts })
    saved.log.push({
      at: Date.now(),
      action: all || done === "changed" ? done : "changed",
      ...(silent ? { silent } : {}),
      ...(by === "owner" ? { by } : {}),
    })
  })
  if (status === "missing") throw notChanged(status)
  let undoId: string | undefined
  if (done === "changed" && now) {
    const { title, start, end, dates } = entry
    const { was = { title, start, end } } = seen ?? {}
    const change: Changed = {
      id: newId("chg"),
      agent: entry.agent,
      label: entry.label,
      calendar: entry.calendar,
      ref: entry.ref,
      at: Date.now(),
      was,
      now: seen?.now ?? { title: now.title, start: now.start, end: now.end },
      ...(request.later ? { later: true } : {}),
      ...(silent ? { silent } : {}),
      ...(undo && recorded ? { undo } : {}),
      event: entry.id,
      entry: { title, start, end, ...(dates ? { dates } : {}) },
    }
    if ((await recordChange((changes) => changes.push(change))) && change.undo) undoId = change.id
  }
  return { silent, partial, limited, undoId }
}

const previousDay = (date: string) => new Date(Date.parse(date) - day).toISOString().slice(0, 10)
function noteDate(entry: Entry, change: z.infer<typeof DateChange>) {
  // From this date on, the new state replaces what was noted before.
  const kept = (entry.dates ?? []).filter((d) =>
    change.later ? d.date < change.date : d.date !== change.date || d.later,
  )
  entry.dates = [...kept, change].slice(-60)
}
// How one date of a series looks now, as far as the list knows.
function onDate(entry: Entry, date: string) {
  const zone = entry.timeZone ?? localZone()
  const local = (t: string) => (isDay(t) ? t : today(Date.parse(t), zone))
  const dates = entry.dates ?? []
  const own = dates.findLast((d) => !d.later && (d.start ? local(d.start) : d.date) === date)
  const later = dates.findLast((d) => d.later && d.date <= date)
  const title = own?.title ?? later?.title ?? entry.title
  if (own?.start && own.end) return { title, start: own.start, end: own.end }
  const usual = {
    start: later?.start ?? entry.start,
    end: later?.end ?? entry.end,
  }
  const { year, month, day: dayOfMonth } = Temporal.PlainDate.from(date)
  const start = isDay(usual.start)
    ? date
    : Temporal.Instant.from(usual.start)
        .toZonedDateTimeISO(zone)
        .with({ year, month, day: dayOfMonth })
        .toString({ timeZoneName: "never" })
  return { title, start, end: shifted(usual, start) }
}
function checkDate(entry: Entry, date?: string, later?: boolean) {
  if (later && !date) throw invalid("Give the date from which this applies.")
  if (date && !entry.repeat) throw invalid("This event does not repeat. Leave date out.")
}

export const changeEvent = (
  file: string,
  input: Change,
  signal?: AbortSignal,
  ask: Ask = askChange,
) =>
  oneAtATime(async () => {
    const { id, start, end, repeat, date, later, ...rest } = Change.parse(input)
    const { grant, client, agent } = allowed(file)
    const entry = find(id, (e) => e.agent === agent && e.ref === grant.ref)
    const details = prepareDetails(rest)
    const moving = start !== undefined || end !== undefined
    if (!moving && !repeat && !Object.keys(details).length) throw invalid("Say what to change.")
    checkDate(entry, date, later)
    if (repeat && date && !later)
      throw invalid("One date has no pattern of its own. Use later, or leave date out.")
    if (date && end !== undefined && start === undefined)
      throw invalid("Give the new start too when you change one date.")
    // One date starts at the usual time, unless it was moved before.
    const was = date ? onDate(entry, date) : entry
    const from = start ?? was.start
    const to = end ?? (start ? shifted(was, start) : was.end)
    const local = (t: string) => (isDay(t) ? t : today(Date.parse(t), entry.timeZone))
    // Otherwise the dates before the new start would disappear from the series.
    if (entry.repeat && moving && !date && local(from) !== local(entry.start))
      throw invalid(
        "Without date, start has to stay on " +
          local(entry.start) +
          ", the first date of the series. To move one date, set date. To move the series from some date on, set date and later.",
      )
    const now = Date.now()
    const time = moving ? prepareTime(from, to, now, Boolean(entry.repeat && (!date || later))) : {}
    const repeats = repeat && {
      repeats: prepareRepeat(repeat, start ?? date ?? entry.start, now, entry.timeZone, true),
    }
    const mode = silentNow(grant.silent)
    const title = details.title ?? was.title
    const { silent, partial, limited, undoId } = await apply(
      entry,
      {
        action: "change",
        client,
        agent,
        ...details,
        ...time,
        ...repeats,
        ...(date ? { date } : {}),
        ...(later ? { later } : {}),
        ...mode,
      },
      (saved) => {
        if (date)
          noteDate(saved, {
            date,
            ...(later ? { later } : {}),
            ...(details.title ? { title } : {}),
            ...(moving ? { start: from, end: to } : {}),
          })
        else Object.assign(saved, { title, start: from, end: to })
        if (repeat) saved.repeat = repeat
      },
      "agent",
      ask,
      signal,
      date
        ? {
            was: { title: was.title, start: was.start, end: was.end },
            now: { title, start: from, end: to },
          }
        : undefined,
    )
    return {
      changed: true as const,
      id,
      title,
      start: from,
      end: to,
      ...(date ? { date } : {}),
      ...(later ? { later } : {}),
      ...(undoId ? { undoId } : {}),
      ...outcome(silent, limited, partial),
    }
  })

// Keeps the length when only the start moves.
export function shifted(entry: Pick<Entry, "start" | "end">, start: string) {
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
  input: Removal,
  signal?: AbortSignal,
  ask: Ask = askChange,
) =>
  oneAtATime(async () => {
    const { id, date, later } = Removal.parse(input)
    const { grant, client, agent } = allowed(file)
    const entry = find(id, (e) => e.agent === agent && e.ref === grant.ref)
    checkDate(entry, date, later)
    const mode = silentNow(grant.silent)
    const { silent, partial, limited, undoId } = await apply(
      entry,
      {
        action: "remove",
        client,
        agent,
        ...(date ? { date } : {}),
        ...(later ? { later } : {}),
        ...mode,
      },
      (saved) => {
        if (!date) return
        if (!later) return noteDate(saved, { date, removed: true })
        const { times: _, ...repeat } = saved.repeat ?? { every: "week" as const }
        saved.repeat = { ...repeat, until: previousDay(date) }
        saved.dates = saved.dates?.filter((d) => d.date < date)
      },
      "agent",
      ask,
      signal,
    )
    return {
      removed: true as const,
      id,
      ...(date ? { date } : {}),
      ...(later ? { later } : {}),
      ...(undoId ? { undoId } : {}),
      ...outcome(silent, limited, partial),
    }
  })

function over({ repeat, end }: Entry, now: number) {
  if (repeat) return repeat.until !== undefined && repeat.until < today(now)
  return isDay(end) ? end < today(now) : Date.parse(end) <= now
}

// Recent changes stay in the list for a week, so an agent can say what it did.
export function listAdded(file: string) {
  const { grant, agent } = allowed(file)
  const now = Date.now()
  const at = (entry: Entry, action: string) => {
    const time = entry.log.findLast((l) => l.action === action)?.at
    return time === undefined ? undefined : new Date(time).toISOString()
  }
  const events = readAdded()
    .filter((e) => e.agent === agent && e.ref === grant.ref)
    .filter((e) => (!e.removed && !over(e, now)) || (e.log.at(-1)?.at ?? 0) > now - 7 * day)
    .slice(-50)
    .map((e) => {
      const { id, title, start, end, calendar, repeat, timeZone, dates, removed } = e
      const changedAt = at(e, "changed")
      const removedAt = at(e, "removed")
      return {
        id,
        title,
        start,
        end,
        calendar,
        ...(repeat ? { repeat } : {}),
        ...(timeZone ? { timeZone } : {}),
        ...(dates?.length ? { changedDates: dates } : {}),
        addedAt: at(e, "added"),
        ...(changedAt ? { changedAt } : {}),
        ...(removedAt ? { removedAt } : {}),
        ...(removed
          ? { removedBy: removed === "agent" ? ("you" as const) : ("user" as const) }
          : {}),
      }
    })
  return { events }
}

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
    try {
      const { partial } = await apply(entry, { action: "remove" }, () => {}, "owner", ask)
      if (partial) {
        console.error("Some dates of " + text(entry.title) + " are still there. Try again.")
        return 4
      }
    } catch (error) {
      if (!(error instanceof ClientError) || error.code !== "declined") throw error
      console.error("Kept " + text(entry.title) + ". Nothing was removed.")
      return 3
    }
    console.error("Removed " + text(entry.title) + ".")
    return 0
  }
  if (args.length !== 1) throw invalidOptions("added")
  const events = readAdded().slice(-50).reverse()
  if (json) {
    console.log(
      JSON.stringify({
        events: events.map(({ id, label, title, start, end, repeat, dates, removed, log }) => ({
          id,
          agent: label,
          title,
          start,
          end,
          ...(repeat ? { repeat } : {}),
          ...(dates?.length ? { changedDates: dates } : {}),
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
  const onDay = (date: string) => format({ dateStyle: "medium" }, "UTC").format(Date.parse(date))
  const when = (start: string) =>
    isDay(start) ? onDay(start) + ", all day" : time.format(Date.parse(start))
  for (const { id, label, title, start, repeat, dates, removed, log } of events) {
    console.log(
      [
        id,
        when(start) + (repeat ? ", repeats" : ""),
        text(title),
        ...(removed
          ? [log.some((l) => l.action === "removed") ? "Removed" : "Deleted in Calendar"]
          : []),
      ].join("  ·  "),
    )
    for (const l of log)
      console.log(
        "  " +
          (l.action[0].toUpperCase() + l.action.slice(1)) +
          " " +
          time.format(l.at) +
          (l.by === "owner" ? " by you" : " by " + text(label)) +
          (l.silent ? ", without asking" : ""),
      )
    if (removed) continue
    for (const d of dates ?? []) {
      const now = [d.start && when(d.start), d.title && "“" + text(d.title) + "”"]
      console.log(
        "  " +
          (d.later ? "From " : "") +
          onDay(d.date) +
          ": " +
          (d.removed ? "cancelled" : "now " + now.filter(Boolean).join(", ")),
      )
    }
  }
  if (events.some((e) => !e.removed))
    console.error("\nTo remove one, run " + cli + " added remove ID.")
  return 0
}

const permission = z.object({
  v: z.literal(1),
  status: z.enum(["approved", "cancelled", "denied", "unavailable", "failed"]),
})
const askLimit: Ask = (request, signal) => launch(app, "limit", request, signal)
const askSilent: Ask = (request, signal) => launch(app, "silent", request, signal)

// The owner decides in a window, so an agent with a terminal cannot turn this on.
export async function allowSilent(label: string, ask: Ask = askSilent, forgetting?: Ask) {
  const config = newOrExisting()
  const profile = config.profiles.find((p) => p.label === label)
  const grant = profile && target(profile)
  if (!grant) throw new ClientError("Let it add events first.", 2, "events_off", "whenkit setup")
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
export async function forgetSilent(
  profile?: Profile,
  ask: Ask = forget,
  // Changes to the owner's own events too.
  everything = false,
) {
  const known = profile?.grants.some((g) => g.silent || (everything && g.edits))
  // The settings can miss an approval, and only the app knows. So ask it when the agent leaves.
  const possible = everything && nativeApproval && profile?.grants.some(isApple)
  if (profile && (known || possible))
    await forgetApproval(profile, everything ? { everything } : {}, ask, known)
}
export const forgetChanging = (profile: Profile, grants: readonly Grant[], ask: Ask = forget) =>
  forgetApproval(profile, { changing: grants.map(calendarKey) }, ask)
async function forgetApproval(profile: Profile, request: object, ask: Ask, known = true) {
  try {
    const { status } = JSON.parse(
      await ask(JSON.stringify({ agent: agentId(profile), ...request })),
    )
    if (status === "removed") return
  } catch {
    /* Say how to finish by hand. */
  }
  if (!known) return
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
  const kept = new Set(
    after.grants.filter((g) => g.edits && g.access === "agenda").map((g) => g.ref),
  )
  const gone = before.filter((g) => g.edits && !kept.has(g.ref))
  if (gone.length) await forgetChanging(after, gone, ask)
}

export async function askAgainToChange(label: string, ask?: Ask) {
  const config = load()
  const profile = config.profiles.find((p) => p.label === label)
  if (!profile) throw new ClientError("Unknown agent.", 2, "invalid_profile", "whenkit setup")
  const edits = profile.grants.filter((g) => g.edits)
  await forgetChanging(profile, edits, ask)
  for (const [i, { edits: _, ...grant }] of profile.grants.entries()) profile.grants[i] = grant
  save(config)
  console.error("Whenkit asks again before it changes your events.")
}

type PickLimit = () => Promise<number | undefined>
const pickLimit: PickLimit = () =>
  choose(
    Prompt.Select<number | undefined>({
      message: "How many changes an hour may it make without asking?",
      choices: [
        { title: "10", value: 10 },
        { title: "50 (standard)", value: 50 },
        { title: "No limit", value: 0 },
        { title: "Back", value: undefined },
      ],
    }),
  )
// The window decides here too, so an agent with a terminal cannot raise its own limit.
export async function setLimit(label: string, pick = pickLimit, ask: Ask = askLimit) {
  const profile = load().profiles.find((p) => p.label === label)
  if (!profile) throw new ClientError("Unknown agent.", 2, "invalid_profile", "whenkit setup")
  const most = await pick()
  if (most === undefined) return false
  const client = profile.client ? clientTitle(profile.client) : text(label)
  console.error("Answer in the Whenkit window.")
  const { status } = permission.parse(
    JSON.parse(await ask(JSON.stringify({ agent: agentId(profile), client, most }))),
  )
  if (status !== "approved")
    throw new ClientError(
      status === "cancelled" ? "The limit stays as it was." : "Whenkit could not save the limit.",
      status === "cancelled" ? 3 : 4,
      status === "cancelled" ? "cancelled" : "not_saved",
      "whenkit setup",
    )
  console.error(
    most
      ? client + " can make " + most + " changes an hour without asking."
      : client + " has no hourly limit.",
  )
  return true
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
      " can add events to " +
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
  console.error(
    "It can no longer add events. The ones it added stay in your calendar. To remove one, run " +
      cli +
      " added.",
  )
}

function setTarget(grants: Grant[], ref?: string) {
  for (const [i, { write: _, silent: __, ...grant }] of grants.entries())
    grants[i] = grant.ref === ref ? { ...grant, write: true } : grant
}
