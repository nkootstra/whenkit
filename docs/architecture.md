# Calendar reads

## Where policy lives

Interactive personal reads and the local service share the same profile reader. A personal read requires a terminal on all three streams and neither WHENKIT_TOKEN nor WHENKIT_TOKEN_FILE. It opens the configured providers for one command and checks the grant revision again before returning data. Setup preserves older profile digests. New personal profiles do not expose a token.

The HTTP handler authenticates token clients, including MCP and scripted CLI reads, and loads their grants. The core validates the entire selection before invoking the reader. Each selection tells the reader exactly which fields to return. Busy and Free request times only. Event reads require a Titles grant, stored as `agenda`. Locations adds locations. Everything also requires an explicit `details: true` on that calendar. An absent flag never grants access.

The native reader and subscription worker include participant fields, URLs and notes only for Everything. The core projects a fixed set of fields and identifies HTTPS meeting links. The CLI, HTTP and MCP expose the same nested `details` object. The owner and each client have independent grants.

The core checks coverage and projects an allowlist of public fields. The handler validates the response and checks the grant revision again before sending data. If a grant changes during a read, the client must retry. Nothing read from a calendar is written to disk.

## Adding a provider

Implement the `CalendarReader` Effect service in a separate package. Provide its Layer at the application entry point. The core has no dependency on Apple, Node, transports or the local configuration file.

1. Inventory returns a stable opaque reference, an optional account label and a calendar name. Only the owner sees these values. The client receives a random selection ID and the approved alias.
2. Resolve references exactly. Never match by display name. Fail with `coverage_incomplete` if a reference disappears or authorization fails. Local reads then list the calendars and report `calendar_missing` if a shared one is gone. A calendar with a matching name is only a suggestion that the owner confirms. The owner can relink with `agent edit`.
3. Query a half-open interval in epoch milliseconds. Resolve recurrence, moved exceptions, cancellations and declined invitations in the provider. Mark free events and zero-duration occurrences as nonblocking. Also mark all-day events in EventKit birthday and subscription calendars as nonblocking, and set `ignored` so the reply can report them. Include exclusive end dates for all-day Agenda entries.
4. Return one result per selected ID. Return an explicit empty occurrence list for a calendar with no events. Fail on partial reads. A missing result can never indicate free time.
5. Test the provider with the same cases as the core. Keep credentials, pagination and source-specific metadata in the provider.

## Connections and coverage

A connection selects one instance of a provider. The CLI supplies the configured layers to `combine`. The core wraps each private calendar reference with the provider and connection ID. Two subscriptions can have the same local reference. Each client still sees only its approved alias and selection ID.

The reader groups authorized selections by connection and checks each result against that group. Only selected connections receive queries. If one fails, the whole query fails. No partial result can indicate free time. Owner setup needs the inventory of all connections. Use `doctor` to check them individually. Restart the service after changes to connections. Profile edits apply on the next request.

Version 1 grants refer to the Apple connection. Loading them preserves the client IDs, aliases, digests and pause state. The next owner change saves version 2. Each subscription has its own random ID. The URL lives in a separate owner-only `<id>.url` file. Disconnecting deletes that file.

## Subscription limits

Each command and each service read gets a new HTTPS request with cache revalidation. An MCP session reuses a finished download for up to 60 seconds, because many publishers send no ETag and a series of questions would fetch the same file each time. Listing the calendars already starts the download, because agents usually read right after. The feed stays in memory only. A failed download is never kept and there is no fallback to an older one. The transport checks DNS results and connects to one checked public address. It rejects redirects, IP literals and responses over 2 MiB. Fetch and expansion have an eight-second budget per subscription. Up to four run at a time. A worker expands up to 50,000 recurrence steps. A read can return up to 1,000 occurrences.

Use a UTF-8 iCalendar 2.0 feed with VEVENT entries. Floating times and all-day dates use the current time zone of the computer. The `tz` in `grants.json` is kept for older versions and is not read. A requested display zone does not change those instants. The reader handles cancellations, moved occurrences and transparent events. It leaves out tasks, journals and free/busy blocks, drops exact copies of an event and understands Windows time zone names. It rejects range exceptions and period-valued recurrence dates. An event it cannot read stops the query, unless its dates are at least two days outside the window and it does not repeat. It treats an invitation as declined only if the feed is named after the address that declined. Otherwise it cannot infer an attendee's identity. It cannot detect events omitted by a publisher. A successful response describes the supplied snapshot. It does not certify upstream synchronization.

## Local transport and access

Clients using WHENKIT_TOKEN send HTTP over an owner-only Unix socket. A process occupying the TCP port cannot collect their bearer tokens. Other local clients can use `http://127.0.0.1:47831`. Only send credentials when the owner has started the service. Never expose the port to the network. All routes require a bearer token. No route changes grants or calendar data.

| GET route | Result |
| --- | --- |
| /v1/calendars | Granted IDs, aliases, access and location flags |
| /v1/events | Agenda entries and merged busy-only intervals |
| /v1/busy | Union of blocking intervals |
| /v1/free | Maximal gaps at least durationMinutes long |

Time routes require RFC 3339 from and to values with offsets. Supply an optional IANA tz and comma-separated calendars. Free also requires a positive integer durationMinutes. Use windows of at most 31 days plus one hour. Split requests after a 422 response. Treat a 503 response as unknown availability.

Setup writes versioned grants and token digests to `~/.whenkit/grants.json`. The file is owner-only. Plain tokens are displayed once. The service accepts at most 60 requests per credential per minute. Pausing persists across restarts. A pause prevents delivery of outstanding results. It does not interrupt a synchronous EventKit query already in progress.

The signed app owns Calendar permission. Launch Services starts the reader. The reader connects to a temporary owner-only socket and checks the peer user ID. One request runs at a time. The reader resets its store between queries. A timeout or malformed response fails the query. The next request can start a new reader.

An MCP session keeps one reader open and closes it after five minutes without a request. Starting the app takes most of the time of a read. Settings and grants are still loaded for every call, and the signature is checked before every start. If the reader went away while idle, a read is sent once more to a new one. A change is never sent twice, because the first one may have been saved. The caller then gets an error that says so.

Effect limits the bridge to one active exchange and 32 requests including queued work. A disconnected HTTP client or cancelled MCP call interrupts the read. Queued work releases its place. An active exchange closes its socket so a late reply cannot reach another client. Swift can finish an EventKit operation already in progress.

The operating system account is the trust boundary. A process with unrestricted access as that user can access local configuration and invoke the companion. For mutually untrusted agents, isolate execution and expose only a scoped client. Do not mount the owner's home directory in an agent sandbox.

## Agent enrollment

Native approval runs in the signed companion. Discovery shares one calendar label and a reference digest after approval. An access request binds each selected calendar to a new profile, alias and the access level the owner chose. The requested level is a suggestion. A request can select calendars inside the approval window without giving the caller an inventory. Declined requests, an invalid selection and changes to the configuration revision prevent issuance.

A local MCP profile uses a random file name and a random credential. Only the digest and file ID enter the profile. Each tool call checks the file path against that profile, verifies ownership and permissions, checks the digest and reads through the shared profile reader. HTTP rejects these file credentials. Revocation removes the grant before deleting its file.

With `--client`, the profile also records which client was configured. Whenkit checks the client before native approval and again before adding the entry, because `codex mcp add` overwrites without warning. It writes through each client's own command. It reads Claude Code's user settings directly because `claude mcp get` hides environment values and can start servers. A failed addition removes the grant. Revocation removes the grant first, then removes the client entry only if it still points to that profile's credential file.

Legacy bearer tokens still require the local service.

## Adding events

Reading stays the default. A grant with `write` lets one local MCP profile add events to that calendar. HTTP has no route for it. These flags live on the grant because older versions ignore unknown grant fields but reject unknown profile fields.

The CLI validates and cleans the text, then starts the signed app with the request in an owner-only file. The app shows the same values it saves. It closes without saving after five minutes, or when the request file disappears because the caller cancelled. Overlaps appear in the window and never in the reply. One request waits at a time per server. A request can hold up to 20 events. The app saves the ticked ones in a single commit, so either all of them are added or none.

With `silent`, the request first goes to the open reader. It saves the change if the approval below covers it. Otherwise it answers `ask` and the CLI starts a separate process for the window.

After saving, the app returns a receipt with the identifiers, title and times of the event, signed with a key that only the app can read from the keychain. The CLI stores it in `added.json`. A change or removal must bring a valid receipt for the same agent. The app finds the event by its local identifier, then by the identifier from the calendar server. Without a keychain key, events are still added, but agents cannot change them.

Changing one date of a series detaches that date. Changing a date and every later one splits the series, and the second half gets its own receipt under `parts` of the same entry. When a series moves to another time, macOS brings back dates that were removed. The app removes them again.

`added.json` also holds the request behind each event, so a repeated request finds the existing event instead of adding another. This compares only with events the same agent added, because a match with other events would reveal them. If the file cannot be read, every event needs a click.

With `silent`, the app skips the window only if its own keychain item names the same agent and calendar. Only the approval window creates that item, so a changed `grants.json` falls back to asking. The app refuses an item made by another program and never lets macOS offer to unlock one. The event must also match its receipt and have no guests. Turning it off, unsharing the calendar or disconnecting the agent empties the item and then deletes it. macOS lets a newer build change an item from an older one but not delete it, so an empty item can stay. A process with a shell under the same account can start the app with a known agent ID while the approval exists. This follows from the operating system account being the trust boundary.

The app counts silent actions per agent in the keychain and asks again after 50 in an hour. The owner can change that limit in a window. Two sessions of one agent that act at the same moment can be counted once.

## Changing the owner's events

An MCP session asks the reader for a key with each event of a calendar shared with titles. The key holds the event's identifier, its start and a fingerprint of its content. Events with guests and read-only calendars get none. The session keeps the keys in memory and gives the agent short IDs. HTTP and terminal output have no IDs.

A change sends the key back. The app looks for one event with that identifier, start and fingerprint, and otherwise refuses. It never returns a receipt for such an event, because a receipt would let the agent remove it under the permission for added events. Changing without asking has its own keychain item with a list of calendars per agent. The `edits` flag on a grant only lets setup show and end it.

The app skips the window only for a change it can take back. That excludes splitting a series, and reminders tied to a place, which EventKit cannot recreate.

Before saving, the app notes every field a change can overwrite. It returns that together with the result, encrypted with a key derived from the one in the keychain, and the CLI stores it in `changes.json`. The encryption keeps notes the agent never saw out of a readable file, and an edited record cannot write to the calendar. Undo restores only the fields the change touched. It needs the same permission as the change, and asks if one of those fields was edited since. Undoing a silent change is free. Undoing one the owner approved in a window counts toward the hourly limit. `changes.json` is separate from `added.json` because older versions reject unknown entries.

Neither terminal detection nor file modes isolate processes running as the same user. The profile name is a caller-supplied label. Only connect trusted local clients this way. For untrusted tools, isolate the processes and expose only a scoped interface.

`seen.json` holds truncated digests of the calendars that existed when the owner last chose access for each profile. Local reads and `doctor` compare it with the current list to report new calendars. It is separate from `grants.json` because older versions reject unknown settings. Losing it only resets the starting point.
