import { CalendarReader } from "@whenkit/core"
import { Effect, Result } from "effect"
import type { Endpoint } from "./protocol.js"
import { ClientError } from "./errors.js"
import { load, newOrExisting, credentialProfile } from "./grants.js"
import {
  editCommand,
  listCalendars,
  missingCalendar,
  missingGrants,
  unreadable,
} from "./missing.js"
import { remember } from "./own.js"
import { prepareProviders, quickChange, runWithProviders } from "./providers.js"
import { newCalendars } from "./seen.js"
import { readProfile } from "./server.js"
import { localZone } from "./zone.js"

export async function directRead(
  file: string | undefined,
  route: Endpoint,
  params: URLSearchParams,
  signal?: AbortSignal,
) {
  const config = newOrExisting()
  const profile =
    file !== undefined
      ? credentialProfile(config, file)
      : config.profiles.find((p) => p.label === "personal")
  if (!profile)
    throw new ClientError(
      "Choose which calendars to show in the terminal first. Agents have their own list." +
        "\nIn setup, open Calendars and more… and choose your calendars.",
      3,
      "setup_required",
      "whenkit setup",
    )
  if (config.paused)
    throw new ClientError(
      "Calendar reads are paused.",
      3,
      "paused",
      "whenkit resume",
      "The user paused calendar reads. Availability unknown. They can allow them again with `npx whenkit@latest resume` in a terminal.",
    )
  if (route === "calendars") prepareProviders(config, profile.grants)
  const [result, items] = await runWithProviders(
    config,
    Effect.gen(function* () {
      const result = yield* readProfile(
        profile,
        route,
        params,
        localZone(),
        // Only a session of an agent can use the IDs.
        file !== undefined && quickChange()
          ? (key, event) => remember(profile.grants, key, event)
          : undefined,
      )
      if (result.error || route === "calendars") return [result, undefined] as const
      const listed = yield* Effect.result(CalendarReader.use((r) => r.inventory))
      return [result, Result.isSuccess(listed) ? listed.success : undefined] as const
    }),
    signal,
  )
  if (result.error) {
    if (result.error === "forbidden")
      throw new ClientError(
        "Choose an ID from your granted calendars.",
        3,
        "forbidden",
        "whenkit calendars",
        "Unknown calendar ID. Use the IDs from list_calendars, or leave calendars out to read all of them.",
      )
    if (result.error === "invalid_request")
      throw new ClientError("Invalid calendar query.", 2, "invalid_request", "whenkit --help")
    if (result.error === "too_large")
      throw new ClientError(
        "Too many results. Select fewer calendars.",
        4,
        "too_large",
        "whenkit calendars",
        "Too many results. Ask for fewer days or fewer calendars at a time.",
      )
    const requested = params.get("calendars")?.split(",")
    const grants = profile.grants.filter((g) => !requested || requested.includes(g.id))
    const available = await listCalendars(config)
    const missing = available ? missingGrants(grants, available) : []
    if (missing.length) throw missingCalendar(missing, profile.label)
    const { connection } = result
    const failed = config.connections.find((c) => c.id === connection)
    throw (
      (failed && unreadable(failed, grants, available !== undefined)) ??
      new ClientError("Calendar read failed. Availability unknown.", 4, "coverage_incomplete")
    )
  }
  const current = load()
  if (current.paused || current.revision !== config.revision)
    throw new ClientError(
      "Access changed during this read. Try again.",
      4,
      "access_changed",
      "whenkit calendars",
    )
  const added = items ? newCalendars(config, profile, items).length : 0
  if (!added || "calendars" in result.data) return result.data
  const subject = added === 1 ? "1 calendar" : added + " calendars"
  const events = added === 1 ? "Its events are" : "Their events are"
  return {
    ...result.data,
    notes: [
      file === undefined
        ? subject +
          " added since you chose what to show. " +
          events +
          " missing here. Run " +
          editCommand(profile.label) +
          " to choose again."
        : "The user added " +
          subject +
          " that you cannot see. " +
          events +
          " missing here. Tell them they can share it, or stop this note, with `npx whenkit@latest setup`.",
    ],
  }
}
