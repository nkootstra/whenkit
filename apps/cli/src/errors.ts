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
  const { message, code, suggestion } = failure
  console.error(
    json
      ? JSON.stringify({ error: { code, message, suggestion } })
      : message + "\nTry " + suggestion,
  )
  return failure.exit
}
