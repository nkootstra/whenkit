import { Effect } from "effect"
import { ClientError, type fetchLocal } from "./client.js"
import { load, newOrExisting, credentialProfile } from "./grants.js"
import { providers } from "./providers.js"
import { readProfile } from "./server.js"

export const directRead: typeof fetchLocal = async (route, params, signal) => {
  const file = process.env.WHENKIT_TOKEN_FILE
  const config = newOrExisting()
  const profile =
    file !== undefined
      ? credentialProfile(config, file)
      : config.profiles.find((p) => p.label === "personal")
  if (!profile)
    throw new ClientError(
      "Choose your personal calendars first.",
      3,
      "setup_required",
      "whenkit setup",
    )
  if (config.paused)
    throw new ClientError("Calendar reads are paused.", 3, "paused", "whenkit resume")
  const result = await Effect.runPromise(
    readProfile(profile, route, params, config.tz).pipe(Effect.provide(providers(config))),
    { signal },
  )
  if (result.error) {
    if (result.error === "forbidden")
      throw new ClientError(
        "Choose an ID from your granted calendars.",
        3,
        "forbidden",
        "whenkit calendars",
      )
    if (result.error === "invalid_request")
      throw new ClientError("Invalid calendar query.", 2, "invalid_request", "whenkit --help")
    if (result.error === "too_large")
      throw new ClientError(
        "Too many results. Select fewer calendars.",
        4,
        "too_large",
        "whenkit calendars",
      )
    throw new ClientError("Calendar read failed. Availability unknown.", 4, "coverage_incomplete")
  }
  const current = load()
  if (current.paused || current.revision !== config.revision)
    throw new ClientError(
      "Access changed during this read. Try again.",
      4,
      "access_changed",
      "whenkit calendars",
    )
  return result.data
}
