import { Worker } from "node:worker_threads"
import {
  CalendarReader,
  ReadError,
  type Occurrence,
  type Selection,
  type Window,
} from "@whenkit/core"
import { Effect, Layer, Semaphore } from "effect"
import { maxBytes } from "./transport.js"
export { download, subscriptionUrl } from "./transport.js"

const capacity = Semaphore.makeUnsafe(4)
interface Feed {
  readonly name: string
  readonly zone: string
  readonly load: (signal: AbortSignal) => Promise<string>
}
export interface Job {
  text: string
  zone: string
  window: Window
  selection: Selection
}
const incomplete = () => new ReadError({ code: "coverage_incomplete" })

function parse(job: Job) {
  if (typeof job.text !== "string" || Buffer.byteLength(job.text) > maxBytes)
    return Effect.fail(incomplete())
  return Effect.acquireUseRelease(
    Effect.try({
      try: () =>
        new Worker(new URL("./worker.js", import.meta.url), {
          workerData: job,
          env: {},
          execArgv: [],
          resourceLimits: { maxOldGenerationSizeMb: 64 },
        }),
      catch: incomplete,
    }),
    (worker) =>
      Effect.callback<Occurrence[], ReadError>((resume) => {
        const fail = () => resume(Effect.fail(incomplete()))
        worker.once("error", fail)
        worker.once("exit", fail)
        worker.once("message", (result: Occurrence[] | "too_large") =>
          resume(
            result === "too_large"
              ? Effect.fail(new ReadError({ code: "too_large" }))
              : Effect.succeed(result),
          ),
        )
      }),
    (worker) => Effect.promise(() => worker.terminate()),
  )
}

export function ical(feed: Feed) {
  return Layer.succeed(
    CalendarReader,
    CalendarReader.of({
      inventory: Effect.succeed([{ ref: "feed", name: feed.name }]),
      query: Effect.fn("ICal.query")(
        function* (window, selections) {
          const [selection] = selections
          if (selections.length !== 1 || selection.ref !== "feed") return yield* incomplete()
          const text = yield* Effect.tryPromise({
            try: (signal) => feed.load(signal),
            catch: incomplete,
          })
          const occurrences = yield* parse({ text, zone: feed.zone, window, selection })
          return [{ calendarId: selection.id, occurrences }]
        },
        capacity.withPermits(1),
        Effect.timeoutOrElse({
          duration: "8 seconds",
          orElse: () => Effect.fail(incomplete()),
        }),
      ),
    }),
  )
}
