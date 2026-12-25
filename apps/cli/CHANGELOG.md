# whenkit

## 0.5.0

- Let agents move or edit your own events, such as “move my 3 o'clock to 4”. There is nothing to turn on first. A window shows the first change, and **Always Allow** stops asking for that agent and calendar. Events with guests stay as they are, and agents cannot remove your events.
- Undo changes. Tell the agent “undo that”, or run `whenkit changes` to see what agents changed and put it back. Undo brings back the old title, time, location, notes and reminders.
- Let agents make 50 changes an hour without asking instead of 10. This also applies if you already chose **Add Without Asking**. Set it to 10, 50 or no limit with **Hourly limit…** in `whenkit setup`. An edited settings file no longer resets the count.

## 0.4.0

- Answer agents much faster. Whenkit keeps its Mac app and downloaded subscriptions ready for a few minutes instead of starting over for every question. A subscription can be up to a minute old. A failed read still never shows time as free.
- Install 0.4.0 with one dependency instead of dozens, and start commands faster.
- Change or cancel one date of a repeating event, or that date and every later one.
- Add up to 20 events in one window, and clear the ones you do not want.
- Repeat an event on a weekday of the month, such as the last Friday, and add events in another time zone, such as a flight.
- Let agents search events by name up to 400 days ahead. Calendars shared as Busy times are never searched.
- Let agents look for free time within working hours, on chosen weekdays and with travel time around your events.
- Show in `whenkit added` which dates of a series changed and who removed an event, and tell agents when the hourly limit is why you were asked.
- Read calendar names and events with long text that failed before.
- Let VoiceOver read the Whenkit windows. macOS could not see what was in them before.
- Tell agents how you can turn on adding events, instead of saying that Whenkit cannot do it.

## 0.3.0

- Let an agent add events to one Apple calendar. This is off until you choose the agent in `whenkit setup` and then **Let it suggest events…**. A window shows each event and what it overlaps, and nothing is added until you click **Add Event**.
- Add all-day events, repeating events and reminders.
- Let an agent move, edit or remove the events it added. It cannot touch your other events.
- See what agents added with `whenkit added`, and remove an event with `whenkit added remove ID`.
- Add an event once, even if an agent or automation asks twice.
- Skip the window for an agent you trust with **Add events without asking…**. You approve this once in the Whenkit window. After 10 actions in an hour, or if you edited the event, Whenkit asks again.

## 0.2.2

- Stop counting all-day birthdays and holidays as busy. This covers Birthdays and calendars you subscribe to in Apple Calendar. Your own all-day events still count, and results list what was ignored.
- Use the computer's current time zone instead of the one from setup.
- Tell agents and `whenkit doctor` when you added a calendar that is not shared, because its events look like free time.
- Name the calendar that stops a read when it was removed, merged into another or its account is off, and say how to fix it. Whenkit still does not guess your free time.
- Pick the calendar that replaces a removed or merged one in one step with `whenkit agent edit NAME`. If you remove an account and add it again, Whenkit finds the calendars with the same names and asks once.
- Replace a subscription link that leaked or changed, from `whenkit setup` or with `whenkit connect ical NAME`. Agents keep their access.
- Read subscriptions that contain tasks, repeated events, Outlook time zone names or a broken event far from the dates you ask about. Ignore invitations you declined if the calendar is named after your address.
- Notice when an agent's connection cannot start or uses an older version, and fix it from `whenkit setup` without changing its access.
- Recover from a crash while saving.
- Tell agents what was wrong with a request and what you need to do when reads are paused, disconnected or failing. Explain damaged, newer or unprotected settings.

## 0.2.1

- Show agents the real calendar name where you share Titles or more, so they can tell calendars apart. Calendars shared as Busy times keep a neutral name. Agents connected with 0.2.0 get the names the next time you change their access.
- Warn in the approval window if your Mac has no Google or Outlook calendar, because events in a calendar that is not connected look like free time. Setup, the README and agents explain how to add one.
- Give people ten minutes to answer the approval window instead of two. An unanswered window closes and shares nothing.
- Use `npx whenkit@latest` in setup instructions, because `npx whenkit` runs an older global install if there is one. Suggested commands now work for people who use `npx`.
- Tell people who set up Whenkit through `npx` if an older global install can no longer read their settings.
- Tell agents to use Whenkit for any question about your schedule, even if you do not name it.
- Say how to turn on calendar access in System Settings after a refusal.
- Report that agents are connected in `whenkit status` when only the terminal has no calendars.
- Suggest a name for each calendar when you approve an agent in the terminal.
- Return `titles`, `locations` and `everything` as `access` in JSON and MCP results. They previously returned `agenda`.
- Explain how to install Node.js and how to remove Whenkit completely.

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
