import { parseArgs } from "node:util"
import { invalidOptions } from "./errors.js"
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

export const readCommands = {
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

export function parseFlags(command: keyof typeof readCommands, args: string[]) {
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
