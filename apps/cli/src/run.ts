import { Effect, Schema } from "effect"

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const Reply = Schema.Struct({
  v: Schema.Literal(1),
  status: Schema.Literals([
    "fullAccess",
    "notDetermined",
    "restricted",
    "writeOnly",
    "denied",
    "cancelled",
    "incomplete",
    "unavailable",
  ]),
  counts: Schema.optionalKey(Schema.Tuple([count, count])),
})
const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Reply))

interface Host {
  platform: string
  arch: string
  major: number
  interactive: boolean
}

export type Mode = "status" | "auth" | "probe"

const unavailable = {
  code: 4,
  message: "Cannot verify the Whenkit companion or its reply. Check the installation.",
}

export async function run(args: string[], host: Host, launch: (mode: Mode) => Promise<string>) {
  const [command] = args
  if (args.length !== 1 || !(command === "doctor" || command === "auth" || command === "probe")) {
    return { code: 2, message: "Usage: whenkit doctor | auth | probe" }
  }
  if (host.platform !== "darwin" || host.arch !== "arm64" || !(host.major >= 14)) {
    return {
      code: 4,
      message:
        "Apple Calendar requires macOS 14 or later on Apple Silicon. Use whenkit connect ical NAME for subscriptions.",
    }
  }
  if (command !== "doctor" && !host.interactive) {
    return { code: 2, message: "Run this command in an interactive terminal." }
  }
  const mode = command === "doctor" ? "status" : command
  return Effect.runPromise(
    Effect.gen(function* () {
      const raw = yield* Effect.tryPromise(() => launch(mode))
      const reply = yield* decode(raw, { onExcessProperty: "error" })
      if (reply.status === "unavailable") return unavailable
      if (reply.status === "incomplete") {
        return { code: 4, message: "Select two different available calendars." }
      }
      if (reply.status === "cancelled") return { code: 3, message: "Cancelled." }
      if (reply.status !== "fullAccess") {
        const action =
          reply.status === "notDetermined"
            ? "Run whenkit auth."
            : "Check System Settings → Privacy & Security → Calendars → Whenkit."
        return { code: 3, message: `Calendar access: ${reply.status}. ${action}` }
      }
      if (mode === "probe") {
        return reply.counts ? { code: 0, message: JSON.stringify(reply.counts) } : unavailable
      }
      return { code: 0, message: "Whenkit v1 protocol. Calendar access: fullAccess." }
    }).pipe(Effect.catch(() => Effect.succeed(unavailable))),
  )
}
