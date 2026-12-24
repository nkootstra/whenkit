import { join } from "node:path"
import { belongsTo, CalendarReader, combine, type Grant } from "@whenkit/core"
import { eventKit, keepEventKit } from "@whenkit/eventkit"
import { ical, download, keepDownloads, keepParser } from "@whenkit/ical"
import { Effect } from "effect"
import { type Config, readSecret } from "./grants.js"
import { ClientError } from "./errors.js"
import { localZone } from "./zone.js"

export const app = join(import.meta.dirname, "Whenkit.app")

// One agent session keeps its reader and recent downloads. Settings are still read on every call.
let session:
  | {
      apple: ReturnType<typeof keepEventKit>
      load: ReturnType<typeof keepDownloads>
      parsers: Map<string, ReturnType<typeof keepParser>>
    }
  | undefined
export function keepProviders() {
  session ??= { apple: keepEventKit(app), load: keepDownloads(), parsers: new Map() }
}
export const quickChange = () => session?.apple.change
function parser(id: string) {
  const parsers = session?.parsers
  if (parsers && !parsers.has(id)) parsers.set(id, keepParser())
  return parsers?.get(id)
}

// Agents list the calendars before they read one, so start opening them while the agent thinks.
export function prepareProviders(config: Config, grants: readonly Grant[]) {
  if (!session) return
  const used = config.connections.filter((c) => grants.some((g) => belongsTo(c, g.ref)))
  if (used.some((c) => c.provider === "apple"))
    Effect.runPromise(
      CalendarReader.use((r) => r.inventory).pipe(Effect.provide(session.apple.layer)),
    ).catch(() => {})
  for (const c of used)
    if (c.provider === "ical")
      Promise.resolve()
        .then(() => session?.load(readSecret(c.id)))
        .catch(() => {})
}

export function runWithProviders<A, E>(
  config: Config,
  operation: Effect.Effect<A, E, CalendarReader>,
  signal?: AbortSignal,
) {
  const layer = combine(
    config.connections.map((c) => ({
      ...c,
      layer:
        c.provider === "apple"
          ? (session?.apple.layer ?? eventKit(app))
          : ical(
              {
                name: c.name,
                zone: localZone(),
                load: (signal) => (session?.load ?? download)(readSecret(c.id), signal),
              },
              parser(c.id),
            ),
    })),
  )
  return Effect.runPromise(operation.pipe(Effect.provide(layer)), { signal })
}

export const inventory = (config: Config) =>
  runWithProviders(
    config,
    CalendarReader.use((r) => r.inventory),
  )

export async function checkFeed(url: string, zone: string) {
  const from = Date.now()
  const layer = ical({ name: "Subscription", zone, load: (signal) => download(url, signal) })
  await Effect.runPromise(
    CalendarReader.use((r) =>
      Effect.flatMap(r.inventory, ([calendar]) =>
        r.query({ from, to: from + 86400000, tz: zone }, [
          { id: "check", ref: calendar.ref, agenda: false, locations: false },
        ]),
      ),
    ).pipe(Effect.provide(layer)),
  ).catch(() => {
    throw new ClientError(
      "Cannot verify subscription. Check the link, calendar format and network.",
      4,
    )
  })
}
