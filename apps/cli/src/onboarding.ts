import { randomUUID } from "node:crypto"
import { parseArgs } from "node:util"
import { belongsTo, type Calendar, type Grant } from "@whenkit/core"
import { launch } from "@whenkit/eventkit"
import { z } from "zod"
import {
  apple,
  digest,
  newOrExisting,
  removeProfile,
  save,
  saveAgent,
  credentialPath,
} from "./grants.js"
import {
  addToClient,
  checkClient,
  clientCommand,
  clientTitle,
  clientState,
  repairClient,
  serverCommand,
} from "./clients.js"
import {
  accessChoice,
  accessLabel,
  accessMode,
  accessModes,
  clientIds,
  currentMode,
  nativeApproval,
  grantAccess,
  keepWriting,
  publicGrant,
  type AccessMode,
  type ClientId,
} from "./access.js"
import { displayCalendar, text } from "./render.js"
import { aliasList, missingGrants, returnedCalendars } from "./missing.js"
import { rememberCalendars } from "./seen.js"
import { app, inventory } from "./providers.js"
import { chooseGrants, editGrants } from "./profiles.js"
import { forgetUnshared } from "./events.js"
import { ClientError } from "./errors.js"
import { assignAliases } from "./aliases.js"
import { cli, olderInstall } from "./invocation.js"

const name = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,47}$/)
  .refine((n) => n !== "personal")
const options = z
  .strictObject({
    access: z.preprocess(currentMode, z.enum(accessModes).default("busy")),
    alias: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .refine((s) => text(s) === s && !s.includes("://"))
      .optional(),
    calendar: z
      .string()
      .regex(/^src_[a-f0-9]{64}$/)
      .optional(),
    request: z.literal(true).optional(),
    "dry-run": z.literal(true).optional(),
    apple: z.literal(true).optional(),
    client: z.enum(clientIds).optional(),
  })
  .refine((v) => Boolean(v.request) !== Boolean(v["dry-run"]))
interface Consent {
  name: string
  alias: string
  access: AccessMode | "discover"
  calendars: string[]
  client?: ClientId
  current?: (AccessMode | null)[]
  note?: string
}
const reply = z.strictObject({
  v: z.literal(1),
  status: z.enum(["approved", "cancelled"]),
  index: z.int().nonnegative().optional(),
  grants: z
    .array(z.strictObject({ index: z.int().nonnegative(), access: z.enum(accessModes) }))
    .optional(),
})
interface Choice {
  index: number
  access?: AccessMode
  alias?: string
}
type Approve = (request: Consent, items: readonly Calendar[]) => Promise<Choice[] | null>

// Many people only use Google or Outlook in a browser. Whenkit cannot see those calendars, and a
// calendar it cannot see looks like free time. Account names vary, so ask unless one is there.
export function missingAccounts(items: readonly Calendar[]) {
  const apple = items.filter((c) => c.account?.startsWith("Apple Calendar / "))
  return (
    apple.length > 0 &&
    !apple.some((c) => /google|gmail|outlook|exchange|office|microsoft|@/i.test(c.account!))
  )
}

// The window lists calendars by account, so their names need no prefix there.
export function listRows(items: readonly Calendar[]) {
  const rows = items.map(({ account, name, color }) => ({
    group:
      !account || account === name
        ? "Subscriptions"
        : text(
            account.startsWith(apple.name + " / ") ? account.slice(apple.name.length + 3) : account,
          ),
    name: text(name),
    ...(color ? { color } : {}),
  }))
  return rows.map((row, i) => {
    const same = rows.filter((r) => r.group === row.group && r.name === row.name)
    return same.length === 1
      ? row
      : { ...row, name: row.name + " [" + digest(items[i].ref).slice(-8) + "]" }
  })
}

async function nativeConsent(
  prompt: Consent,
  items: readonly Calendar[],
): Promise<Choice[] | null> {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new ClientError(
      "Native approval requires Apple Silicon. Ask the owner to run this in a terminal.",
      3,
      "owner_required",
      prompt.client
        ? "whenkit mcp install " + prompt.name + " --client " + prompt.client + " --request"
        : "whenkit agent add " + prompt.name,
    )
  const result = reply.parse(
    JSON.parse(
      await launch(
        app,
        "consent",
        JSON.stringify({
          ...prompt,
          rows: listRows(items),
          ...(prompt.client ? { client: clientTitle(prompt.client) } : {}),
        }),
      ),
    ),
  )
  if (result.status !== "approved") return null
  return result.grants ?? (result.index === undefined ? null : [{ index: result.index }])
}

// For the owner's own terminal where the approval window is unavailable.
export const terminalConsent: Approve = async (prompt, items) => {
  if (prompt.client)
    console.error(
      "Saving will also add whenkit to your " + clientTitle(prompt.client) + " settings.",
    )
  const grants = await chooseGrants(items, [], prompt.name)
  return (
    grants?.map((g) => ({
      index: items.findIndex((c) => c.ref === g.ref),
      access: accessMode(g),
      alias: g.alias,
    })) ?? null
  )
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
        client: { type: "string" },
      },
    })
    const keys = Object.keys(values)
    if (
      keys.length !== tokens.length ||
      (discover && keys.some((k) => k !== "request" && k !== "apple")) ||
      (values.client !== undefined && args[0] !== "mcp")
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

function distinctLabels(items: readonly Calendar[]) {
  const labels = items.map(displayCalendar)
  return labels.map((label, i) =>
    labels.indexOf(label) === labels.lastIndexOf(label)
      ? label
      : label + " [" + digest(items[i].ref).slice(-8) + "]",
  )
}

export async function requestAccess(args: string[], approve: Approve = nativeConsent) {
  const input = parseRequest(args)
  const config = newOrExisting()
  if (!input.discover && config.profiles.some((p) => p.label === input.label))
    throw new ClientError(
      "That profile already exists. Choose another name, or change its access.",
      2,
      "profile_exists",
      "whenkit agent edit " + input.label,
    )
  const addApple = input.apple && !config.connections.some((c) => c.provider === "apple")
  const { client } = input
  if (input["dry-run"])
    return {
      outcome: "preview",
      name: input.label,
      access: input.access,
      alias: input.alias ?? "Calendar",
      calendar: input.calendar ?? "owner_selection",
      requiresApproval: true,
      connectApple: !!addApple,
      needsConnection: !config.connections.length && !addApple,
      ...(client ? { client, changes: ["Add whenkit to " + clientTitle(client)] } : {}),
    }
  // Find client problems before asking the owner for anything.
  if (client) await checkClient(client)
  if (addApple) {
    if (process.platform !== "darwin" || process.arch !== "arm64")
      throw new ClientError(
        "Apple Calendar requires Apple Silicon.",
        3,
        "unsupported_host",
        "whenkit setup",
      )
    const auth = JSON.parse(await launch(app, "auth"))
    // After a refusal macOS never asks again, so only System Settings can fix it.
    if (auth.v !== 1 || auth.status !== "fullAccess")
      throw new ClientError(
        "Whenkit cannot read your calendars yet." +
          (auth.status === "cancelled"
            ? ""
            : "\nOpen System Settings → Privacy & Security → Calendars and give Whenkit full access."),
        3,
        "permission_required",
        client ? "whenkit connect " + clientCommand(client) : "whenkit connect apple",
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
  const choices = await approve(
    {
      name: input.label,
      alias: input.alias ?? "Calendar",
      access: input.discover ? "discover" : input.access,
      calendars: distinctLabels(items),
      ...(client ? { client } : {}),
      ...(!input.discover && missingAccounts(items)
        ? {
            note: "No Google or Outlook calendar found. If you use one, add it in System Settings → Internet Accounts first. Otherwise its events look like free time.",
          }
        : {}),
    },
    items,
  )
  const valid =
    choices?.length &&
    new Set(choices.map((c) => c.index)).size === choices.length &&
    choices.every((c) => items[c.index] && (input.discover || c.access))
  if (!choices || !valid || (input.discover && choices.length !== 1))
    throw new ClientError("No access granted.", 3, "cancelled", "whenkit status --json")
  if (newOrExisting().revision !== config.revision)
    throw new ClientError(
      "Configuration changed during approval.",
      4,
      "configuration_changed",
      "whenkit status --json",
    )
  if (input.discover)
    return {
      calendars: choices.map(({ index }) => {
        const { id, name, account } = items[index]
        return { id, name, account }
      }),
    }
  const aliases = assignAliases(
    choices.map(({ index, access: mode = input.access }) => ({ calendar: items[index], mode })),
  )
  // A requested alias replaces every automatic name.
  const requested = (i: number) => input.alias && (i ? input.alias + " " + (i + 1) : input.alias)
  const grants = choices.map(({ index, access = input.access, alias }, i): Grant => ({
    id: "cal_" + randomUUID(),
    ref: items[index].ref,
    alias: alias ?? requested(i) ?? aliases[i],
    ...grantAccess(access),
  }))
  if (addApple && !grants.some((g) => belongsTo(apple, g.ref)))
    config.connections = config.connections.filter((c) => c.id !== apple.id)
  const file = saveAgent(config, input.label, grants, true, client)
  const server = {
    ...serverCommand(import.meta.dirname),
    env: { WHENKIT_TOKEN_FILE: file },
  }
  let replaced = false
  if (client) {
    try {
      replaced = await addToClient(client, server)
    } catch (error) {
      removeProfile(newOrExisting(), input.label)
      throw error
    }
  }
  if (!input.calendar) rememberCalendars(config, config.profiles.at(-1)!, items)
  return {
    outcome: "granted",
    name: input.label,
    calendars: grants.map(publicGrant),
    ...(client ? { client } : {}),
    ...(replaced ? { replaced } : {}),
    mcpServers: { whenkit: server },
  }
}

export function describeAccess(result: Awaited<ReturnType<typeof requestAccess>>) {
  if (!("client" in result) || !result.client) return JSON.stringify(result)
  const title = clientTitle(result.client)
  if ("changes" in result)
    return [
      "Preview. Nothing was changed.",
      "Profile  " + result.name,
      "Access   " + accessLabel(result.access),
      "Change   Add whenkit to your " + title + " settings",
      result.needsConnection
        ? "No calendar is connected. Add --apple, or run " + cli + " setup first."
        : "Run again with --request to ask for approval.",
    ].join("\n")
  if (!("mcpServers" in result)) return JSON.stringify(result)
  return [
    "Added whenkit to " + title + ".",
    "Profile  " + result.name,
    ...accessModes.flatMap((mode) => {
      const names = result.calendars.filter((c) => accessMode(c) === mode).map((c) => c.alias)
      return names.length ? [accessChoice(mode).title + "  ·  " + names.join(", ")] : []
    }),
    "Start a new " +
      title +
      " session to use it. To undo, run " +
      cli +
      " agent revoke " +
      result.name +
      ".",
  ].join("\n")
}

// The short path for people: no flags, and busy times unless they choose otherwise.
export async function connectClient(id: ClientId, approve?: Approve) {
  const { profiles, connections } = newOrExisting()
  const title = clientTitle(id)
  const existing = profiles.find((p) => p.client === id)
  if (existing)
    throw new ClientError(title + " is already connected.", 2, "client_configured", "whenkit setup")
  const base = clientCommand(id)
  let label = base
  for (let n = 2; profiles.some((p) => p.label === label); n++) label = base + "-" + n
  const args = ["mcp", "install", label, "--client", id, "--request"]
  if (!connections.length && nativeApproval) args.push("--apple")
  if (nativeApproval) console.error("Answer in the Whenkit window to connect " + title + ".")
  const ask = approve ?? (nativeApproval ? nativeConsent : terminalConsent)
  let shared: Shared[] = []
  let missing = false
  const result = await requestAccess(args, async (prompt, items) => {
    missing = prompt.note !== undefined
    const choices = await ask(prompt, items)
    if (!choices?.length)
      throw new ClientError("Nothing was shared.", 3, "cancelled", "whenkit connect " + base)
    shared = choices.map(({ index, access }) => ({ calendar: items[index], access }))
    console.error("Adding Whenkit to " + title + "…")
    return choices
  })
  if ("replaced" in result && result.replaced)
    console.error("Replaced the whenkit entry that was already in " + title + ".")
  console.error("Connected. " + title + " can see:")
  showShared(shared)
  if (missing)
    console.error(
      "\nUse Google or Outlook? Add it in System Settings → Internet Accounts,\nthen run " +
        cli +
        " setup and change access.",
    )
  const old = await olderInstall()
  if (old)
    console.error(
      "\nYour installed whenkit is version " +
        old +
        " and cannot read these settings. Update it:\n  npm install -g whenkit@latest",
    )
  console.error("\nTry it. Open a new " + title + " session and ask:")
  console.error("  When am I free tomorrow afternoon?")
  console.error("\nRun " + cli + " setup to change or stop this.")
  return 0
}

interface Shared {
  calendar?: Calendar
  access?: AccessMode
}
// Agents only get aliases. The owner needs the real names to see what was shared.
function showShared(shared: Shared[]) {
  for (const mode of accessModes) {
    const names = shared.flatMap(({ calendar, access }) =>
      calendar && access === mode ? [displayCalendar(calendar)] : [],
    )
    if (names.length) console.error("  " + accessChoice(mode).title + "  ·  " + names.join(", "))
  }
}

export async function changeAccess(label: string, approve?: Approve) {
  const config = newOrExisting()
  const profile = config.profiles.find((p) => p.label === label)
  if (!profile?.client)
    throw new ClientError("Unknown agent.", 2, "invalid_profile", "whenkit setup")
  const title = clientTitle(profile.client)
  const items = await inventory(config)
  const returned = returnedCalendars(items, profile.grants)
  const again = new Map([...returned].map(([g, c]) => [c.ref, g]))
  const previous = items.map((c) => profile.grants.find((g) => g.ref === c.ref) ?? again.get(c.ref))
  const gone = missingGrants(profile.grants, items).filter((g) => !returned.has(g))
  let grants: Grant[] | undefined
  if (!approve && !nativeApproval) grants = await editGrants(items, profile.grants, label)
  else {
    if (gone.length)
      console.error(
        "Whenkit can no longer find " +
          aliasList(gone) +
          ". Saving removes it from the list. If its events moved, tick the new calendar.",
      )
    if (returned.size)
      console.error(
        "Found " + aliasList([...returned.keys()]) + " again. Check the ticks, then save.",
      )
    if (!approve) console.error("Choose what " + title + " can see in the Whenkit window.")
    const choices = await (approve ?? nativeConsent)(
      {
        name: label,
        alias: "Calendar",
        access: "busy",
        calendars: distinctLabels(items),
        client: profile.client,
        current: previous.map((g) => (g ? accessMode(g) : null)),
      },
      items,
    )
    const chosen = choices?.flatMap(({ index, access }) =>
      items[index] && access
        ? [{ calendar: items[index], mode: access, old: previous[index] }]
        : [],
    )
    const aliases = assignAliases(chosen ?? [])
    // Kept calendars keep their ID, so the agent still recognizes them.
    grants = chosen?.map(({ calendar, mode, old }, i) => ({
      id: old?.id ?? "cal_" + randomUUID(),
      ref: calendar.ref,
      alias: aliases[i],
      ...grantAccess(mode),
      ...keepWriting(calendar.ref, old, grantAccess(mode).access),
    }))
  }
  if (!grants?.length)
    throw new ClientError(
      "Nothing changed. To stop sharing, choose Disconnect.",
      3,
      "cancelled",
      "whenkit setup",
    )
  // Saving fails if anything else changed the configuration in the meantime.
  const before = profile.grants
  profile.grants = grants as typeof profile.grants
  save(config)
  await forgetUnshared(before, profile)
  rememberCalendars(config, profile, items)
  console.error("Saved. " + title + " can now see:")
  showShared(
    grants.map((g) => ({
      calendar: items.find((c) => c.ref === g.ref),
      access: accessMode(g),
    })),
  )
  if (profile.credential) {
    const file = credentialPath(profile.credential)
    const state = await clientState(profile.client, file)
    // Someone may have removed the entry on purpose, so only setup adds it back.
    if (state === "missing")
      console.error(
        title + " has no whenkit entry. To add it, run " + cli + " setup and choose " + title + ".",
      )
    else
      await repairConnection(profile.client, file).catch(() =>
        console.error("Access is saved, but the whenkit entry in " + title + " needs an update."),
      )
  }
  return 0
}

export async function repairConnection(client: ClientId, file: string) {
  if (await repairClient(client, file))
    console.error(
      "Updated the Whenkit connection. Start a new " + clientTitle(client) + " session to use it.",
    )
}
