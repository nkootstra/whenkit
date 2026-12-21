import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem"
import * as NodePath from "@effect/platform-node-shared/NodePath"
import * as NodeTerminal from "@effect/platform-node-shared/NodeTerminal"
import { Effect, Layer, Result, Terminal } from "effect"
import * as Prompt from "effect/cli/Prompt"
import { createInterface, type Interface } from "node:readline/promises"
import { ClientError } from "./errors.js"

// Keep prompt redraws away from stdout, which can carry a new agent's token.
const terminal = Layer.effect(
  Terminal.Terminal,
  NodeTerminal.make().pipe(
    Effect.map((service) =>
      Terminal.make({
        ...service,
        columns: Effect.sync(() => process.stderr.columns || 80),
        rows: Effect.sync(() => process.stderr.rows || 24),
        display: (frame) =>
          Effect.sync(() => {
            process.stderr.write(frame)
          }),
      }),
    ),
  ),
)
const services = Layer.mergeAll(terminal, NodeFileSystem.layer, NodePath.layer)

export async function choose<A>(prompt: Prompt.Prompt<A>) {
  const result = await Effect.runPromise(
    Prompt.run(prompt).pipe(Effect.provide(services), Effect.result),
  )
  if (Result.isFailure(result)) {
    console.error()
    throw new ClientError("Cancelled.", 2, "cancelled", "whenkit status")
  }
  return result.success
}

export async function question(ui: Interface, prompt: string) {
  try {
    return await ui.question(prompt)
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError")
      throw new ClientError("Cancelled.", 2, "cancelled", "whenkit status")
    throw error
  }
}

export async function ask(prompt: string) {
  const ui = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return (await question(ui, prompt + " ")).trim()
  } finally {
    ui.close()
  }
}
export async function confirm(prompt: string) {
  return /^y(es)?$/i.test(await ask(prompt + " [y/N]"))
}
