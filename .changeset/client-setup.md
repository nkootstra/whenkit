---
"whenkit": minor
---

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
