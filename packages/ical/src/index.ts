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
function parse(job: Job, signal: AbortSignal) {
  signal.throwIfAborted()
  if (Buffer.byteLength(job.text) > maxBytes) throw Error()
  return new Promise<Occurrence[] | "too_large">((resolve, reject) => {
    const worker = new Worker(new URL("./worker.js", import.meta.url), {
      workerData: job,
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    })
    const stop = () => void worker.terminate()
    signal.addEventListener("abort", stop, { once: true })
    worker.once("error", reject)
    worker.once("message", resolve)
    worker.once("exit", () => {
      signal.removeEventListener("abort", stop)
      reject(Error())
    })
  })
}
const incomplete = () => new ReadError({ code: "coverage_incomplete" })
export function ical(feed: Feed) {
  return Layer.succeed(
    CalendarReader,
    CalendarReader.of({
      inventory: Effect.succeed([{ ref: "feed", name: feed.name }]),
      query: (window, selections) => {
        const [selection] = selections
        if (selections.length !== 1 || selection.ref !== "feed") return Effect.fail(incomplete())
        return Effect.tryPromise({
          try: async (signal) => {
            const text = await feed.load(signal)
            return parse({ text, zone: feed.zone, window, selection }, signal)
          },
          catch: incomplete,
        }).pipe(
          capacity.withPermits(1),
          Effect.timeout("8 seconds"),
          Effect.mapError(incomplete),
          Effect.flatMap((occurrences) =>
            occurrences === "too_large"
              ? Effect.fail(new ReadError({ code: "too_large" }))
              : Effect.succeed([{ calendarId: selection.id, occurrences }]),
          ),
        )
      },
    }),
  )
}
