import type { Grant } from "@whenkit/core"

export const nativeApproval = process.platform === "darwin" && process.arch === "arm64"
export const accessModes = ["busy", "titles", "locations", "everything"] as const
export type AccessMode = (typeof accessModes)[number]
// Names used before 0.2.0.
const formerModes = new Map<unknown, AccessMode>([
  ["agenda", "titles"],
  ["travel", "locations"],
  ["details", "everything"],
])
export const currentMode = (value: unknown) => formerModes.get(value) ?? value
export const clientIds = ["claude-code", "codex"] as const
export type ClientId = (typeof clientIds)[number]
const descriptions = {
  busy: "No titles or other details",
  titles: "Event times and titles, with the calendar's name",
  locations: "Event times, titles, locations and coordinates",
  everything:
    "Locations plus organizer, invitees, emails, RSVP status, meeting links, event URLs and notes",
}
export function grantAccess(mode: AccessMode): Pick<Grant, "access" | "locations" | "details"> {
  return {
    access: mode === "busy" ? "busy" : "agenda",
    locations: mode === "locations" || mode === "everything",
    ...(mode === "everything" ? { details: true } : {}),
  }
}
export function accessMode(
  g: Pick<Grant, "locations" | "details"> & { access: Grant["access"] | AccessMode },
): AccessMode {
  return g.details
    ? "everything"
    : g.locations
      ? "locations"
      : g.access === "busy"
        ? "busy"
        : "titles"
}
// Changing what an agent can see leaves what it may add alone.
// The approval to skip the window is for one exact calendar.
export const keepWriting = (ref: string, old?: Grant, access?: Grant["access"]) => ({
  ...(old?.write ? { write: true } : {}),
  ...(old?.silent && old.ref === ref ? { silent: true } : {}),
  // Changing the owner's own events needs titles.
  ...(old?.edits && old.ref === ref && access === "agenda" ? { edits: true } : {}),
})
export function publicGrant(grant: Grant) {
  const { id, alias, locations, details, write } = grant
  return {
    id,
    alias,
    access: accessMode(grant),
    locations,
    ...(details ? { details: true } : {}),
    ...(write ? { addEvents: true } : {}),
  }
}

export function accessChoice(value: AccessMode | null) {
  if (value === null) return { value, title: "Off", description: "Skip this calendar" }
  return {
    value,
    title: value === "busy" ? "Busy times" : value[0].toUpperCase() + value.slice(1),
    description: descriptions[value],
  }
}

export function accessLabel(mode: AccessMode | null) {
  const { title, description } = accessChoice(mode)
  return title + " — " + description
}

export const accessQuestion = {
  title: "What can this agent read from this calendar?",
  options: [...accessModes, null].map((access) => ({ access, label: accessLabel(access) })),
}
