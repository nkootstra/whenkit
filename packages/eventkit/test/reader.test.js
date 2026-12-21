import test from "node:test"
import assert from "node:assert/strict"
import { CalendarReader } from "@whenkit/core"
import { Effect } from "effect"
import { eventKit } from "@whenkit/eventkit"

test("missing companion returns a typed error without native diagnostics", async () => {
  const result = await Effect.runPromise(
    CalendarReader.use((r) => r.inventory).pipe(
      Effect.provide(eventKit("/missing/Whenkit.app")),
      Effect.catchTag("ReadError", (error) => Effect.succeed(error.code)),
    ),
  )
  assert.equal(result, "coverage_incomplete")
})
