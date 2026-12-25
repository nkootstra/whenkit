import { createHash } from "node:crypto"
import type { Grant } from "@whenkit/core"

export interface Known {
  key: string
  ref: string
  title: string
  start: string
  end: string
}

// Events this session has read, so an agent can point to one. An ID stays the same between reads.
const known = new Map<string, Known>()
const most = 5000

interface Listed {
  calendarId: string
  title: string
  // All-day events have dates and the others have times.
  startDate?: string
  endDate?: string
  start?: string
  end?: string
}

const dayBefore = (date: string) => new Date(Date.parse(date) - 86400000).toISOString().slice(0, 10)

export function remember(grants: readonly Grant[], key: string, event: Listed) {
  const ref = grants.find((g) => g.id === event.calendarId)?.ref ?? ""
  // The key also holds a fingerprint of the event, which changes with every edit.
  const { event: name, start } = JSON.parse(key)
  const hash = createHash("sha256").update(JSON.stringify([ref, name, start]))
  const id = "own_" + hash.digest("hex").slice(0, 12)
  known.delete(id)
  known.set(id, {
    key,
    ref,
    title: event.title,
    // Agents write the last day of an all-day event, while a read gives the day after it.
    start: event.startDate ?? event.start ?? "",
    end: event.endDate ? dayBefore(event.endDate) : (event.end ?? ""),
  })
  for (const old of known.keys()) {
    if (known.size <= most) break
    known.delete(old)
  }
  return id
}
export const isOwn = (id: string) => id.startsWith("own_")
export const recall = (id: string) => known.get(id)
export const forgetOwn = (id: string) => known.delete(id)
