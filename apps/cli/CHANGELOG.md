# whenkit

## 0.1.1

- Start `--help`, `--version` and `capabilities` faster by loading calendar providers only when needed.
- Stop reading additional Apple calendars when Whenkit detects that access was revoked. Reject damaged companion replies.
- Keep day and week queries and tomorrow’s event counts within the correct local dates when daylight saving time skips midnight.
- Report unsupported fixed UTC offsets before checking credentials. Use a named time zone such as `Europe/Amsterdam`.
- Accept `--json` between a command and its subcommand, as in `whenkit agent --json list`. Report repeated `--json` flags and unknown help topics as errors.
- Report incomplete reads when a subscription returns invalid data or Apple Calendar omits a requested calendar.
- Release parser workers and local service sockets on shutdown.

## 0.1.0

- Read Apple Calendar and iCalendar subscriptions together. Find free time across selected calendars.
- Choose Busy, Agenda, Travel or Details for each calendar and each agent.
- Connect local clients through the CLI, HTTP or MCP. Review and revoke access in the terminal.
- Use the signed and notarized Apple Silicon companion on macOS 14 or later.

## 0.0.1

- Preview Calendar access with doctor, auth and probe.
