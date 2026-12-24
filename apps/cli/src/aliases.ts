import type { Calendar, Grant } from "@whenkit/core"
import type { AccessMode } from "./access.js"
import { text } from "./render.js"

export const generic = /^Calendar( \d+)?$/

export function realNames({ name, account }: Calendar) {
  const short = text(name).trim().slice(0, 64)
  const group = text(account?.split(" / ").at(-1) ?? "").trim()
  // Accounts can be named after an email address, which the owner did not agree to share.
  const full = group && group !== short && !group.includes("@") ? short + " (" + group + ")" : short
  return short ? [short, full] : []
}

// An agent that can read titles may know which calendar they come from. With busy times it may not,
// because a name such as "Oncology" says too much. Names the owner typed always stay.
export function nextAlias(
  calendar: Calendar,
  mode: AccessMode,
  taken: ReadonlySet<string>,
  current?: string,
  ambiguous = false,
) {
  const names = realNames(calendar)
  if (ambiguous) names.reverse()
  const automatic = current === undefined || generic.test(current) || names.includes(current)
  const candidates =
    mode === "busy" ? [] : names.filter((name) => !generic.test(name) && !taken.has(name))
  if (current && !taken.has(current)) {
    if (!automatic) return current
    if (mode === "busy" ? generic.test(current) : candidates.includes(current)) return current
  }
  if (candidates.length) return candidates[0]
  let alias = "Calendar"
  for (let n = 2; taken.has(alias); n++) alias = "Calendar " + n
  return alias
}

// Keeps names people already know. Only the rest are chosen around them.
export function assignAliases(
  items: readonly { calendar: Calendar; mode: AccessMode; old?: Grant }[],
) {
  const taken = new Set<string>()
  const named = items.filter((i) => i.mode !== "busy").map((i) => realNames(i.calendar)[0])
  const result = new Map<number, string>()
  const settle = (i: number) => {
    const { calendar, mode, old } = items[i]
    const [name] = realNames(calendar)
    const ambiguous = named.indexOf(name) !== named.lastIndexOf(name)
    const alias = nextAlias(calendar, mode, taken, old?.alias, ambiguous)
    taken.add(alias)
    result.set(i, alias)
  }
  const kept = items.flatMap(({ calendar, mode, old }, i) =>
    old && nextAlias(calendar, mode, new Set(), old.alias) === old.alias ? [i] : [],
  )
  for (const i of kept) settle(i)
  for (const i of items.keys()) if (!result.has(i)) settle(i)
  return items.map((_, i) => result.get(i)!)
}
