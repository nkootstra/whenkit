import { parseArgs } from "node:util"
import { Temporal } from "@js-temporal/polyfill"
import { inCalendarZone } from "@whenkit/core"
import { ClientError, invalidOptions } from "./errors.js"
import type { Endpoint } from "./protocol.js"

const options = {
  json: { type: "boolean" },
  tomorrow: { type: "boolean" },
  between: { type: "string", placeholder: "HH:MM-HH:MM" },
  buffer: { type: "string", placeholder: "TIME" },
  duration: { type: "string", placeholder: "TIME" },
  tz: { type: "string", placeholder: "ZONE" },
  calendars: { type: "string", placeholder: "ID,ID" },
} as const

type Flag = keyof typeof options
const dates = ["tz", "calendars", "json"] as const
const hours = ["tomorrow", "between", ...dates] as const

const readCommands = {
  today: { route: "events", flags: dates, description: "Show today's schedule.", example: "today" },
  tomorrow: {
    route: "events",
    flags: dates,
    description: "Show tomorrow's schedule.",
    example: "tomorrow --tz Europe/Amsterdam",
  },
  next: {
    route: "events",
    flags: dates,
    description: "Find the next timed entry in seven days.",
    example: "next",
  },
  week: {
    route: "events",
    flags: dates,
    description: "Show this week from Monday to Sunday.",
    example: "week --json",
  },
  busy: {
    route: "busy",
    flags: hours,
    description: "Show occupied times.",
    example: "busy --tomorrow",
  },
  free: {
    route: "free",
    flags: ["duration", "buffer", ...hours],
    description: "Find available time. Use 30m or 1h. Buffer adds space around busy times.",
    example: "free --duration 30m --between 09:00-17:00",
  },
  calendars: {
    route: "calendars",
    flags: ["json"],
    description: "List granted calendar IDs and aliases.",
    example: "calendars",
  },
} as const satisfies Record<
  string,
  { route: Endpoint; flags: readonly Flag[]; description: string; example: string }
>

export function isReadCommand(command: string): command is keyof typeof readCommands {
  return Object.hasOwn(readCommands, command)
}

function usage(flag: Flag) {
  const option = options[flag]
  const label = "--" + flag + (option.type === "string" ? " " + option.placeholder : "")
  return flag === "duration" ? label : "[" + label + "]"
}

export const readHelp = Object.fromEntries(
  Object.entries(readCommands).map(([name, { flags, description, example }]) => [
    name,
    [flags.map(usage).join(" "), description, example] satisfies [string, string, string],
  ]),
)

function parseFlags(command: keyof typeof readCommands, args: string[]) {
  const allowed: readonly string[] = readCommands[command].flags
  let parsed
  try {
    parsed = parseArgs({ tokens: true, args, options })
  } catch {
    throw invalidOptions(command)
  }
  const { values, tokens } = parsed
  const keys = Object.keys(values)
  if (
    tokens.filter((t) => t.kind === "option").length !== keys.length ||
    keys.some((key) => !allowed.includes(key))
  )
    throw invalidOptions(command)
  return values
}

export function readInput(args: string[], now = Temporal.Now.instant()) {
  const [command, ...flags] = args
  if (!isReadCommand(command)) throw invalidOptions(command)
  const { route } = readCommands[command]
  const values = parseFlags(command, flags)
  if (route === "calendars")
    return { command, route, query: new URLSearchParams(), json: values.json }
  const tz = values.tz ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  let local
  try {
    local = inCalendarZone(now, tz)
  } catch {
    throw new ClientError(
      "Use a named time zone, such as Europe/Amsterdam.",
      2,
      "invalid_timezone",
      "whenkit today --tz Europe/Amsterdam",
    )
  }
  const tomorrow = values.tomorrow || command === "tomorrow"
  let date = (tomorrow ? local.add({ days: 1 }) : local).toPlainDate()
  if (command === "week") date = date.subtract({ days: date.dayOfWeek - 1 })
  // Resolve each boundary independently because a local day can start after midnight.
  let from = command === "next" ? local : date.toZonedDateTime(tz)
  let to =
    command === "next"
      ? local.add({ days: 7 })
      : date.add({ days: command === "week" ? 7 : 1 }).toZonedDateTime(tz)
  if (values.between !== undefined) {
    try {
      const match = /^(\d\d:\d\d)-(\d\d:\d\d)$/.exec(values.between)
      if (!match) throw new RangeError()
      const time = (t: string) =>
        date.toPlainDateTime(t).toZonedDateTime(tz, { disambiguation: "reject" })
      to = time(match[2])
      from = time(match[1])
      if (from.epochMilliseconds >= to.epochMilliseconds) throw new RangeError()
    } catch {
      throw new ClientError(
        "Choose a valid time range with the start before the end.",
        2,
        "invalid_range",
        "whenkit " +
          command +
          (command === "free" ? " --duration 30m" : "") +
          " --between 09:00-17:00",
      )
    }
  }
  const iso = (t: typeof from) => t.toInstant().toString({ smallestUnit: "millisecond" })
  const query = new URLSearchParams({ from: iso(from), to: iso(to), tz })
  if (values.calendars !== undefined) query.set("calendars", values.calendars)
  let buffer = 0
  if (command === "free") {
    const duration = (key: "buffer" | "duration") => {
      const match = /^([1-9]\d*)(m|h)$/.exec(values[key] ?? "")
      const minutes = match ? Number(match[1]) * (match[2] === "h" ? 60 : 1) : NaN
      if (!Number.isSafeInteger(minutes) || minutes > 1440)
        throw new ClientError(
          "Specify --" + key + " in minutes or hours, up to 24h.",
          2,
          values[key] === undefined ? "missing_" + key : "invalid_" + key,
          "whenkit free --duration 30m",
        )
      return minutes
    }
    query.set("durationMinutes", String(duration("duration")))
    if (values.buffer !== undefined) buffer = duration("buffer")
  }
  return { command, route, query, json: values.json, buffer }
}
