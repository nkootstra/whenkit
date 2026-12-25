import { Worker } from "node:worker_threads"
import {
  CalendarReader,
  ReadError,
  type Occurrence,
  type Selection,
  type Window,
} from "@whenkit/core"
import { Effect, Exit, Layer, Semaphore } from "effect"
import { maxBytes } from "./transport.js"
export { download, keepDownloads, subscriptionUrl } from "./transport.js"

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
// A kept worker still has the feed, so it only needs the text when that changed.
export type Question = Omit<Job, "text"> & { text?: string }
const incomplete = () => new ReadError({ code: "coverage_incomplete" })

const tooBig = (job: Job) => typeof job.text !== "string" || Buffer.byteLength(job.text) > maxBytes
const start = (workerData?: Job) =>
  Effect.try({
    try: () =>
      new Worker(new URL("./worker.js", import.meta.url), {
        workerData,
        env: {},
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 64 },
      }),
    catch: incomplete,
  })
type Answer = Occurrence[] | "too_large"
const answer = (worker: Worker) =>
  Effect.callback<Answer, ReadError>((resume) => {
    const done = (result: Effect.Effect<Answer, ReadError>) => {
      worker.off("error", fail).off("exit", fail).off("message", receive)
      resume(result)
    }
    const fail = () => done(Effect.fail(incomplete()))
    const receive = (result: Answer) => done(Effect.succeed(result))
    worker.on("error", fail).on("exit", fail).on("message", receive)
  })
const checked = Effect.flatMap((result: Answer) =>
  result === "too_large"
    ? Effect.fail(new ReadError({ code: "too_large" }))
    : Effect.succeed(result),
)

type Parse = (job: Job) => Effect.Effect<Occurrence[], ReadError>
const parse: Parse = (job) =>
  tooBig(job)
    ? Effect.fail(incomplete())
    : Effect.acquireUseRelease(start(job), answer, (worker) =>
        Effect.promise(() => worker.terminate()),
      ).pipe(checked)

// For a session with several reads. Keeps one worker with the parsed feed until it is idle.
export function keepParser(idle = 300_000): Parse {
  let kept: { worker: Worker; text: string; zone: string } | undefined
  let quiet: NodeJS.Timeout | undefined
  const stop = () => {
    const { worker } = kept ?? {}
    kept = undefined
    return worker?.terminate()
  }
  const serial = Semaphore.makeUnsafe(1)
  return (job) =>
    Effect.gen(function* () {
      if (tooBig(job)) return yield* incomplete()
      clearTimeout(quiet)
      const { text, ...question } = job
      const known = kept?.text === text && kept.zone === job.zone
      const worker = kept?.worker ?? (yield* start())
      if (!kept) {
        worker.on("error", () => {})
        worker.once("exit", () => {
          if (kept?.worker === worker) kept = undefined
        })
      }
      worker.ref()
      kept = { worker, text, zone: job.zone }
      worker.postMessage(known ? question : job)
      const result = yield* answer(worker)
      worker.unref()
      quiet = setTimeout(stop, idle).unref()
      return result
    }).pipe(
      Effect.onExit((exit) =>
        Exit.isSuccess(exit) ? Effect.void : Effect.promise(async () => void (await stop())),
      ),
      serial.withPermits(1),
      checked,
    )
}

export function ical(feed: Feed, read: Parse = parse) {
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
          const occurrences = yield* read({ text, zone: feed.zone, window, selection })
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
