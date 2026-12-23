import { cli } from "./invocation.js"

export class ClientError extends Error {
  constructor(
    message: string,
    readonly exit: number,
    readonly code = exit === 2 ? "invalid_arguments" : exit === 3 ? "access_denied" : "unavailable",
    readonly suggestion = exit === 2 ? "whenkit --help" : "whenkit doctor",
  ) {
    super(message)
  }
}

export function invalidOptions(command: string) {
  return new ClientError(
    "Check the options for this command.",
    2,
    "invalid_arguments",
    "whenkit " + command + " --help",
  )
}

export function report(error: unknown, json: boolean) {
  const failure =
    error instanceof ClientError
      ? error
      : new ClientError("Whenkit unavailable. Availability unknown.", 4)
  const { message, code } = failure
  const suggestion = failure.suggestion.replace(/^whenkit /, cli + " ")
  console.error(
    json
      ? JSON.stringify({ error: { code, message, suggestion } })
      : message + "\nTry " + suggestion,
  )
  return failure.exit
}

// Reaches the agent as a tool error, so it tells the person what to do.
export async function notConnected(): Promise<never> {
  throw new ClientError(
    "Whenkit is not connected to this app yet. Ask the user to run `npx whenkit@latest setup` in a terminal, connect this app, then start a new session.",
    3,
    "not_connected",
    "npx whenkit@latest setup",
  )
}
