import type { Grant } from "@whenkit/core"
import { z } from "zod"
import { nativeApproval } from "./access.js"
import { newId, readChanges, Times, updateAdded, type Change as Changed } from "./added.js"
import { ClientError, invalidOptions } from "./errors.js"
import {
  addEvent,
  addEvents,
  addingMode,
  askChange,
  calendarKey,
  caller,
  changeEvent,
  changeFields,
  day,
  forgetChanging,
  invalid,
  isApple,
  listAdded,
  notChanged,
  oneAtATime,
  outcome,
  prepareDetails,
  prepareRepeat,
  prepareTime,
  recordChange,
  removeEvent,
  send,
  shifted,
  silentNow,
  target,
  type Ask,
  type Change,
} from "./events.js"
import { credentialProfile, newOrExisting, save, type Config } from "./grants.js"
import { cli } from "./invocation.js"
import { forgetOwn, isOwn, recall } from "./own.js"
import { text } from "./render.js"
import { localZone } from "./zone.js"

type Profile = Config["profiles"][number]
const Change = z.strictObject(changeFields)
export const undoFields = {
  ids: z
    .array(z.string().max(40))
    .min(1)
    .max(100)
    .describe("Each undoId from change_event or list_changes."),
}
export const undoResult = {
  changes: z.array(
    z.object({
      id: z.string(),
      undone: z.boolean(),
      ...Times.partial().shape,
      problem: z.string().optional(),
    }),
  ),
}
export const changesResult = {
  changes: z.array(
    z.object({
      undoId: z.string().optional().describe("Missing if it cannot be undone."),
      was: Times,
      now: Times,
      later: z.boolean().optional().describe("That date and every later one."),
      calendar: z.string(),
      changedAt: z.string(),
      undone: z.boolean(),
      approvedInWindow: z.boolean(),
    }),
  ),
}

// The window and the answer show titles, so an agent that cannot see those cannot change events.
const editable = (grants: readonly Grant[]) =>
  grants.filter((g) => g.access === "agenda" && isApple(g))

const unknown = () =>
  new ClientError(
    "Unknown event ID. IDs from list_events work only in the session that read them. Read the event again.",
    2,
    "unknown_event",
  )

export const changeAny = (
  file: string,
  input: Change,
  signal?: AbortSignal,
  ask: Ask = askChange,
) => (isOwn(input.id) ? changeOwn(file, input, signal, ask) : changeEvent(file, input, signal, ask))

const changeOwn = (file: string, input: Change, signal: AbortSignal | undefined, ask: Ask) =>
  oneAtATime(async () => {
    const { id, start, end, repeat, date, later, ...rest } = Change.parse(input)
    const { profile, client, agent } = caller(file)
    const event = recall(id)
    const grant = event && editable(profile.grants).find((g) => g.ref === event.ref)
    if (!event || !grant) throw unknown()
    if (date) throw invalid("This ID already stands for one date. Leave date out.")
    if (repeat && !later)
      throw invalid("Only a series has a pattern. Use later to change it from this date on.")
    const details = prepareDetails(rest)
    const moving = start !== undefined || end !== undefined
    if (!moving && !repeat && !Object.keys(details).length) throw invalid("Say what to change.")
    const now = {
      title: details.title ?? event.title,
      start: start ?? event.start,
      end: end ?? (start ? shifted(event, start) : event.end),
    }
    const time = moving ? prepareTime(now.start, now.end, Date.now(), later) : {}
    const repeats = repeat && {
      repeats: prepareRepeat(repeat, now.start, Date.now(), undefined, true),
    }
    const answer = await send(
      ask,
      {
        action: "change",
        own: { ...JSON.parse(event.key), calendar: calendarKey(grant) },
        client,
        agent,
        ...details,
        ...time,
        ...repeats,
        ...(later ? { later } : {}),
        // The app knows whether the owner allowed this, and for which calendars.
        ...silentNow(true),
      },
      signal,
    )
    if (answer.status !== "changed") throw notChanged(answer.status)
    // It describes the event as it was.
    forgetOwn(id)
    const was = { title: event.title, start: event.start, end: event.end }
    const change: Changed = {
      id: newId("chg"),
      agent,
      label: profile.label,
      calendar: grant.alias,
      ref: grant.ref,
      at: Date.now(),
      was,
      now,
      ...(later ? { later } : {}),
      ...(answer.silent ? { silent: true } : {}),
      ...(answer.undo ? { undo: answer.undo } : {}),
    }
    const recorded = await recordChange((changes) => changes.push(change))
    if (answer.always) await rememberApproval(file, profile, grant)
    return {
      changed: true as const,
      ...now,
      was,
      ...(later ? { later } : {}),
      ...(recorded && change.undo ? { undoId: change.id } : {}),
      ...outcome(answer.silent, answer.limited, answer.partial),
    }
  })

// Setup shows this and can end it. An approval that nobody can see should not stay.
async function rememberApproval(file: string, profile: Profile, grant: Grant) {
  try {
    const config = newOrExisting()
    const { grants } = credentialProfile(config, file)
    const i = grants.findIndex((g) => g.ref === grant.ref)
    if (i < 0) throw Error("Calendar is no longer shared")
    grants[i] = { ...grants[i], edits: true }
    save(config)
  } catch {
    await forgetChanging(profile, [grant])
  }
}

// Puts one change back. Without a client, the owner asked for it in the terminal.
async function takeBack(
  change: Changed,
  request: { client?: string; agent?: string; silent?: true },
  ask: Ask,
  signal?: AbortSignal,
) {
  if (change.undone) throw invalid("That change was already undone.")
  if (!change.undo) throw invalid("Whenkit cannot undo that change.")
  const later = readChanges().filter(
    (c) => c.event && c.event === change.event && !c.undone && c.at > change.at,
  )
  if (later.some((c) => !c.undo))
    throw invalid("Whenkit cannot undo that change, because the whole series changed after it.")
  if (later.length) throw invalid("Undo the later changes to this event first.")
  const { status, receipt } = await send(
    ask,
    { action: "undo", undo: change.undo, ...request },
    signal,
  )
  if (status !== "undone") throw notChanged(status)
  await recordChange((changes) => {
    for (const c of changes) if (c.id === change.id) c.undone = Date.now()
  })
  const { event, entry } = change
  if (event && entry)
    await updateAdded((events) => {
      const saved = events.find((e) => e.id === event)
      if (!saved) return
      Object.assign(saved, entry, { dates: entry.dates })
      // The parts of a split series keep their own receipts.
      if (receipt && !saved.parts) saved.receipt = receipt
      saved.log.push({
        at: Date.now(),
        action: "changed",
        ...(request.client ? {} : { by: "owner" as const }),
      })
    })
}

const visible = (file: string) => {
  const found = caller(file)
  const refs = new Set(editable(found.profile.grants).map((g) => g.ref))
  const adding = target(found.profile)?.ref
  return {
    ...found,
    mine: (c: Changed) =>
      c.agent === found.agent && (refs.has(c.ref) || (c.event !== undefined && c.ref === adding)),
  }
}

export const undoChanges = (
  file: string,
  { ids }: { ids: string[] },
  signal?: AbortSignal,
  ask: Ask = askChange,
) =>
  oneAtATime(async () => {
    const { client, agent, mine } = visible(file)
    const wanted = new Set(ids)
    // The newest first, so two changes to one event come off in the right order.
    const found = readChanges()
      .filter((c) => wanted.has(c.id) && mine(c))
      .reverse()
    if (found.length !== wanted.size)
      throw new ClientError("Unknown undo ID. See list_changes.", 2, "unknown_change")
    const changes = []
    let stopped: string | undefined
    for (const change of found) {
      try {
        if (stopped) throw new ClientError(stopped, 3, "declined")
        await takeBack(change, { client, agent, ...silentNow(true) }, ask, signal)
        changes.push({ id: change.id, undone: true, ...change.was })
      } catch (error) {
        if (!(error instanceof ClientError) || found.length === 1) throw error
        // One refusal, or no answer, is enough. Do not open a window for each of the others.
        if (["declined", "unconfirmed"].includes(error.code)) stopped = "Stopped before this one."
        changes.push({ id: change.id, undone: false, problem: error.message })
      }
    }
    return { changes }
  })

export function listChanges(file: string) {
  const { mine } = visible(file)
  const changes = readChanges()
    .filter((c) => mine(c) && c.at > Date.now() - 7 * day)
    .slice(-50)
    .reverse()
    .map(({ id, was, now, later, calendar, at, undone, undo, silent }) => ({
      ...(undo && !undone ? { undoId: id } : {}),
      was,
      now,
      ...(later ? { later } : {}),
      calendar,
      changedAt: new Date(at).toISOString(),
      undone: undone !== undefined,
      approvedInWindow: !silent,
    }))
  return { changes }
}

// Without Titles on an Apple calendar and without adding, there is nothing to change.
export function agentTools(file: string) {
  const mode = addingMode(file)
  let own = false
  try {
    own = nativeApproval && editable(credentialProfile(newOrExisting(), file).grants).length > 0
  } catch {
    /* Every call explains what is wrong with the connection. */
  }
  if (mode === "off" && !own) return
  return {
    own,
    adding: mode !== "off",
    silent: mode === "silent",
    add: addEvent.bind(null, file),
    addAll: addEvents.bind(null, file),
    change: (input: Change, signal?: AbortSignal) => changeAny(file, input, signal),
    remove: removeEvent.bind(null, file),
    list: () => listAdded(file),
    undo: (input: { ids: string[] }, signal?: AbortSignal) => undoChanges(file, input, signal),
    changes: () => listChanges(file),
  }
}
export type AgentEvents = NonNullable<ReturnType<typeof agentTools>>

export async function changesCommand(
  args: string[],
  json: boolean,
  interactive: boolean,
  ask: Ask = askChange,
) {
  const [, action, id] = args
  if (action === "undo" && id && args.length === 3 && !json) {
    if (!interactive)
      throw new ClientError(
        "Run this command in an interactive terminal.",
        2,
        "interactive_required",
        "whenkit changes --help",
      )
    const change = readChanges().find((c) => c.id === id)
    if (!change) throw new ClientError("Unknown change.", 2, "unknown_change", "whenkit changes")
    console.error("Answer in the Whenkit window.")
    try {
      await takeBack(change, {}, ask)
    } catch (error) {
      if (!(error instanceof ClientError) || error.code !== "declined") throw error
      console.error("Kept " + text(change.now.title) + ". Nothing was changed.")
      return 3
    }
    console.error("Put back " + text(change.was.title) + ".")
    return 0
  }
  if (args.length !== 1) throw invalidOptions("changes")
  const changes = readChanges().slice(-50).reverse()
  if (json) {
    console.log(
      JSON.stringify({
        changes: changes.map(
          ({ id, label, calendar, at, was, now, later, silent, undo, undone }) => ({
            id,
            agent: label,
            calendar,
            changedAt: new Date(at).toISOString(),
            was,
            now,
            ...(later ? { later } : {}),
            asked: !silent,
            canUndo: Boolean(undo) && !undone,
            undone: undone !== undefined,
          }),
        ),
      }),
    )
    return 0
  }
  if (!changes.length) console.log("No agent has changed events.")
  const format = (options: Intl.DateTimeFormatOptions, timeZone = localZone()) =>
    new Intl.DateTimeFormat(undefined, { ...options, timeZone })
  const time = format({ dateStyle: "medium", timeStyle: "short" })
  const when = (start: string) =>
    start.includes("T")
      ? time.format(Date.parse(start))
      : format({ dateStyle: "medium" }, "UTC").format(Date.parse(start)) + ", all day"
  for (const { id, label, at, was, now, later, silent, undo, undone } of changes) {
    const moved = was.start !== now.start || was.end !== now.end
    const renamed = was.title !== now.title
    console.log(
      [id, text(now.title), ...(undone ? ["Put back"] : undo ? [] : ["Cannot be undone"])].join(
        "  ·  ",
      ),
    )
    console.log(
      "  Changed " +
        time.format(at) +
        " by " +
        text(label) +
        (silent ? ", without asking" : "") +
        (later ? ", with every later date" : ""),
    )
    if (moved) console.log("  From " + when(was.start) + " to " + when(now.start))
    if (renamed) console.log("  Was called “" + text(was.title) + "”")
    if (!moved && !renamed) console.log("  Other details, on " + when(now.start))
  }
  if (changes.some((c) => c.undo && !c.undone))
    console.error("\nTo put one back, run " + cli + " changes undo ID.")
  return 0
}
