import { join } from "node:path"
import { CalendarReader, combine } from "@whenkit/core"
import { eventKit } from "@whenkit/eventkit"
import { ical, download } from "@whenkit/ical"
import { Effect } from "effect"
import { type Config, readSecret } from "./grants.js"
import { ClientError } from "./errors.js"
import { localZone } from "./zone.js"

export const app = join(import.meta.dirname, "Whenkit.app")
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
          ? eventKit(app)
          : ical({
              name: c.name,
              zone: localZone(),
              load: (signal) => download(readSecret(c.id), signal),
            }),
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
