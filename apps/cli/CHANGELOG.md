# whenkit

## 0.2.0

- Connect Claude Code or Codex from `whenkit setup`, or with `whenkit connect claude` and `whenkit connect codex`. Scripts can use `whenkit mcp install NAME --client claude-code`. The approval window names the client. Whenkit replaces an existing `whenkit` entry only if that entry has no credential.
- Answer one short question to approve an agent for all your calendars, or tick the ones to share. Calendars show their account and color, the button shows how many you share, and one access level applies to all of them unless you set each one. Requests for Everything always open the list with nothing ticked.
- Rename the access levels to Busy times, Titles, Locations and Everything. Commands still accept `agenda`, `travel` and `details`. `whenkit capabilities --json` and install previews return the new names. The JSON result now lists `calendars` instead of a single `calendar`.
- Approve client setup in the terminal on Linux and Intel Macs, where the approval window is unavailable.
- Manage agents from one `whenkit setup` menu. See what each one can read, change it in the approval window or disconnect it.
- Suggest a first question to ask after connecting. Tell an agent that has no credential how its user can connect it.
- Show each agent's client, connection state and calendar access in `whenkit agent list`.
- Remove the client entry when you revoke its profile, unless it has changed since.
- Return an MCP entry that keeps working after npm clears its cache when you run Whenkit through `npx`.
- Run `whenkit demo` to see how Whenkit works with sample calendars, without permissions or setup.
- Update every Whenkit installation before you connect an agent. Earlier versions cannot read the configuration afterward.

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
