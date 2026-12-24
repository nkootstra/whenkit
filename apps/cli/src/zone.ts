import { readlinkSync } from "node:fs"

const known = (tz: string) => {
  try {
    return Boolean(new Intl.DateTimeFormat("en", { timeZone: tz }))
  } catch {
    return false
  }
}

// Node keeps the zone it started with, and an agent session can outlast a flight.
export function localZone(path = "/etc/localtime") {
  if (!process.env.TZ) {
    try {
      const [, tz] = /zoneinfo\/(?:posix\/|right\/)?(.+)$/.exec(readlinkSync(path)) ?? []
      if (tz && known(tz)) return tz
    } catch {
      /* Some systems copy the file instead of linking it. */
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}
