import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { parseArgs } from "node:util"
import { Effect } from "effect"
import { CalendarReader, belongsTo, type Grant } from "@whenkit/core"
import { launch } from "@whenkit/eventkit"
import { z } from "zod"
import {
  accessModes,
  grantAccess,
  apple,
  digest,
  displayCalendar,
  newOrExisting,
  saveAgent,
  text,
  type Config,
} from "./grants.js"
import { app, providers } from "./providers.js"
import { ClientError } from "./errors.js"

export const inventory = (config: Config) =>
  Effect.runPromise(CalendarReader.use((r) => r.inventory).pipe(Effect.provide(providers(config))))
const name = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/)
  .refine((n) => n !== "personal")
const options = z
  .strictObject({
    access: z.enum(accessModes).default("busy"),
    alias: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine((s) => text(s) === s && !s.includes("://"))
      .default("Calendar"),
    calendar: z
      .string()
      .regex(/^src_[a-f0-9]{64}$/)
      .optional(),
    request: z.literal(true).optional(),
    "dry-run": z.literal(true).optional(),
    apple: z.literal(true).optional(),
  })
  .refine((v) => Boolean(v.request) !== Boolean(v["dry-run"]))
interface Consent {
  name: string
  alias: string
  access: (typeof accessModes)[number] | "discover"
  calendars: string[]
}
const reply = z.strictObject({
  v: z.literal(1),
  status: z.enum(["approved", "cancelled"]),
  index: z.int().nonnegative().optional(),
})
async function nativeConsent(prompt: Consent) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new ClientError(
      "Native approval requires Apple Silicon. Ask the owner to create a client in a terminal.",
      3,
      "owner_required",
      "whenkit agent add " + prompt.name,
    )
  const result = reply.parse(JSON.parse(await launch(app, "consent", JSON.stringify(prompt))))
  return result.status === "approved" ? (result.index ?? null) : null
}

function parseRequest(args: string[]) {
  const discover = args[0] === "discover"
  const label = discover ? "discovery" : args[2]
  try {
    const { values, tokens } = parseArgs({
      args: args.slice(discover ? 1 : 3),
      tokens: true,
      options: {
        calendar: { type: "string" },
        access: { type: "string" },
        alias: { type: "string" },
        request: { type: "boolean" },
        "dry-run": { type: "boolean" },
        apple: { type: "boolean" },
      },
    })
    const keys = Object.keys(values)
    if (
      keys.length !== tokens.length ||
      (discover && keys.some((k) => k !== "request" && k !== "apple"))
    )
      throw Error()
    return { discover, label: name.parse(label), ...options.parse(values) }
  } catch {
    throw new ClientError(
      "Specify a valid request. Preview with --dry-run or ask the owner with --request.",
      2,
      "invalid_request",
      discover ? "whenkit discover --help" : "whenkit mcp install --help",
    )
  }
}

export async function requestAccess(
  args: string[],
  approve: (request: Consent) => Promise<number | null> = nativeConsent,
) {
  const input = parseRequest(args)
  const config = newOrExisting()
  if (!input.discover && config.profiles.some((p) => p.label === input.label))
    throw new ClientError(
      "That profile already exists. Choose another name.",
      2,
      "profile_exists",
      "whenkit agent list",
    )
  const addApple = input.apple && !config.connections.some((c) => c.provider === "apple")
  if (input["dry-run"])
    return {
      outcome: "preview",
      name: input.label,
      access: input.access,
      alias: input.alias,
      calendar: input.calendar ?? "owner_selection",
      requiresApproval: true,
      connectApple: !!addApple,
      needsConnection: !config.connections.length && !addApple,
    }
  if (addApple) {
    if (process.platform !== "darwin" || process.arch !== "arm64")
      throw new ClientError(
        "Apple Calendar requires Apple Silicon.",
        3,
        "unsupported_host",
        "whenkit setup",
      )
    const auth = JSON.parse(await launch(app, "auth"))
    if (auth.v !== 1 || auth.status !== "fullAccess")
      throw new ClientError(
        "Apple Calendar access was not approved.",
        3,
        "permission_required",
        "whenkit connect apple",
      )
    config.connections.push(apple)
  }
  if (!config.connections.length)
    throw new ClientError(
      "Connect a calendar first or request Apple Calendar with --apple.",
      3,
      "connection_required",
      "whenkit setup",
    )
  const items = (await inventory(config))
    .map((c) => ({ ...c, id: "src_" + digest(c.ref) }))
    .filter((c) => !input.calendar || input.calendar === c.id)
  if (!items.length || (input.calendar && items.length !== 1))
    throw new ClientError(
      "No matching calendar.",
      2,
      "unknown_calendar",
      "whenkit discover --request --json",
    )
  const labels = items.map(displayCalendar)
  const counts = new Map<string, number>()
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1)
  const index = await approve({
    name: input.label,
    alias: input.alias,
    access: input.discover ? "discover" : input.access,
    calendars: labels.map((label, i) =>
      counts.get(label) === 1 ? label : label + " [" + items[i].id.slice(-8) + "]",
    ),
  })
  if (index === null || !items[index])
    throw new ClientError("No access granted.", 3, "cancelled", "whenkit status --json")
  const selected = items[index]
  if (newOrExisting().revision !== config.revision)
    throw new ClientError(
      "Configuration changed during approval.",
      4,
      "configuration_changed",
      "whenkit status --json",
    )
  if (input.discover)
    return { calendars: [{ id: selected.id, name: selected.name, account: selected.account }] }
  if (addApple && !belongsTo(apple, selected.ref))
    config.connections = config.connections.filter((c) => c.id !== apple.id)
  const calendar: Omit<Grant, "ref"> = {
    id: "cal_" + randomUUID(),
    alias: input.alias,
    ...grantAccess(input.access),
  }
  const file = saveAgent(config, input.label, [{ ...calendar, ref: selected.ref }], true)
  return {
    outcome: "granted",
    name: input.label,
    calendar,
    mcpServers: {
      whenkit: {
        command: process.execPath,
        args: [join(import.meta.dirname, "cli.js"), "mcp"],
        env: { WHENKIT_TOKEN_FILE: file },
      },
    },
  }
}
