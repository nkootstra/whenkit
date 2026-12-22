import type { Grant } from "@whenkit/core"

export const nativeApproval = process.platform === "darwin" && process.arch === "arm64"
export const accessModes = ["busy", "agenda", "travel", "details"] as const
export type AccessMode = (typeof accessModes)[number]
const descriptions = {
  busy: "Busy times only",
  agenda: "Event times and titles",
  travel: "Event times, titles, locations and coordinates",
  details:
    "Travel plus organizer, invitees, emails, RSVP status, meeting links, event URLs and notes",
}
export function grantAccess(mode: AccessMode): Pick<Grant, "access" | "locations" | "details"> {
  return {
    access: mode === "busy" ? "busy" : "agenda",
    locations: mode === "travel" || mode === "details",
    ...(mode === "details" ? { details: true } : {}),
  }
}
export function accessMode(g: Pick<Grant, "locations" | "access" | "details">) {
  return g.details ? "details" : g.locations ? "travel" : g.access
}
export function publicGrant({ id, alias, access, locations, details }: Grant) {
  return { id, alias, access, locations, ...(details ? { details: true } : {}) }
}

export function accessChoice(value: AccessMode | null) {
  if (value === null) return { value, title: "Off", description: "Skip this calendar" }
  return {
    value,
    title: value[0].toUpperCase() + value.slice(1),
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
