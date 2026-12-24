import { belongsTo, type Calendar, type Grant } from "@whenkit/core"
import { realNames, generic } from "./aliases.js"
import { ClientError } from "./errors.js"
import type { Config } from "./grants.js"
import { inventory } from "./providers.js"
import { text } from "./render.js"

// Undefined when the calendars cannot be listed. Then none is known to be gone.
export const listCalendars = (config: Config): Promise<readonly Calendar[] | undefined> =>
  inventory(config).catch(() => undefined)

// Shared calendars that no longer exist here. One of them stops every read that includes it.
export function missingGrants<T extends Pick<Grant, "ref">>(
  grants: readonly T[],
  items: readonly Calendar[],
) {
  const available = new Set(items.map((c) => c.ref))
  return grants.filter((g) => !available.has(g.ref))
}

// Removing an account and adding it again gives its calendars new identities. A name that fits
// exactly one calendar is a suggestion only. The owner confirms it.
export function returnedCalendars(items: readonly Calendar[], grants: readonly Grant[]) {
  const free = items.filter((c) => !grants.some((g) => g.ref === c.ref))
  const found = new Map<Grant, Calendar>()
  for (const grant of missingGrants(grants, items)) {
    if (generic.test(grant.alias)) continue
    const named = free.filter((c) => realNames(c).includes(grant.alias))
    if (named.length === 1) found.set(grant, named[0])
  }
  const claimed = [...found.values()]
  for (const [grant, calendar] of found)
    if (claimed.filter((c) => c === calendar).length > 1) found.delete(grant)
  return found
}

export const aliasList = (grants: readonly Pick<Grant, "alias">[]) =>
  grants.map((g) => "“" + text(g.alias) + "”").join(", ")

const shellWord = (value: string) =>
  /^[\w.-]+$/.test(value) ? value : "'" + value.replaceAll("'", "'\\''") + "'"
export const editCommand = (label: string) => "whenkit agent edit " + shellWord(label)
export const linkCommand = (name: string) => "whenkit connect ical " + shellWord(name)
const anywhere = (command: string) => "`" + command.replace(/^whenkit/, "npx whenkit@latest") + "`"

export function missingCalendar(grants: readonly Grant[], label: string) {
  const one = grants.length === 1
  const lost = "Whenkit can no longer find " + aliasList(grants) + ". Availability unknown."
  const cause = one ? "it was removed or merged, run " : "they were removed or merged, run "
  const account =
    ". Otherwise, turn " +
    (one ? "its" : "their") +
    " account back on in System Settings → Internet Accounts."
  return new ClientError(
    lost + "\nIf " + cause + "the command below" + account,
    4,
    "calendar_missing",
    editCommand(label),
    lost +
      " Tell the user: if " +
      cause +
      anywhere(editCommand(label)) +
      " in a terminal and save" +
      account,
  )
}

// Agents know a subscription by the alias they were given, not by the name its owner typed.
export function unreadable(
  connection: Config["connections"][number],
  grants: readonly Grant[],
  listed: boolean,
) {
  if (connection.provider === "ical") {
    const cause = " Availability unknown. The network may be down, or the link changed."
    const shared = grants.filter((g) => belongsTo(connection, g.ref))
    return new ClientError(
      "Cannot read “" + text(connection.name) + "”." + cause + " To replace the link:",
      4,
      "subscription_unavailable",
      linkCommand(connection.name),
      "Cannot read " +
        aliasList(shared) +
        "." +
        cause +
        " Try once more. If it keeps failing, tell the user to run `npx whenkit@latest doctor` in a terminal.",
    )
  }
  if (listed) return
  const fix = "open System Settings → Privacy & Security → Calendars and give Whenkit full access."
  return new ClientError(
    "Cannot read Apple Calendar. Availability unknown.\nIf this keeps happening, " + fix,
    4,
    "apple_unavailable",
    "whenkit doctor",
    "Cannot read Apple Calendar. Availability unknown. Try once more. If it keeps failing, tell the user to " +
      fix,
  )
}
