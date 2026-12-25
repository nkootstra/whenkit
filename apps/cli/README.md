# Whenkit

Let Claude Code and Codex find free time in your calendar, and choose what each one can see. It reads Apple Calendar and iCalendar subscriptions. If you allow it, an agent can also add events to one Apple calendar. It can also move or edit your own events, and undo that. You approve the first change. It cannot remove your events or publish calendars.

```sh
npx whenkit@latest setup
```

The first time, npm asks to install Whenkit. Press Enter to continue. If your terminal says `command not found: npx`, install Node.js from [nodejs.org](https://nodejs.org) and open a new terminal.

Pick your agent and answer one question. Then open a new session in that agent and ask “When am I free tomorrow afternoon?” To see how it works first, run `npx whenkit@latest demo`. It uses sample calendars and needs no permissions.

## Start in a terminal

Use Node.js 22.23.4 or later on macOS or Linux. Use `npx whenkit` wherever this guide shows `whenkit`.

```sh
whenkit setup
whenkit today
whenkit free --tomorrow --duration 30m --between 09:00-17:00
```

Run `whenkit setup` to connect another calendar at any time.

- Choose **Add an iCal subscription**. Enter a name, then paste the URL at the hidden prompt. Choose access for the new feed. Your existing personal and agent permissions stay unchanged.
- Choose **Connect Apple Calendar** to authorize Apple Calendar on a supported Mac.
- Choose **Manage existing connections** to review connections or disconnect an unused one.
- Choose **Configure existing calendars** to replace your personal selection.

Use ↑ and ↓ or `k` and `j` to move. Press Space to select or clear a calendar. Press Enter to continue. Press Esc to cancel a menu. If you cancel calendar selection, the connection stays available.

When you edit a profile, setup selects its current calendars and keeps their access levels and aliases. New calendars start at **Off**. Choose access for each selected calendar. Press Enter to keep its alias or type a new one. Review the entries marked **Add**, **Change**, **Keep** and **Remove**. Type `y` to save. Press Enter to leave the profile unchanged.

To remove all access for an existing profile, clear all calendars or set each one to **Off**. Confirm removal to delete that profile. This also invalidates its agent token, if present. Other profiles, calendar connections and macOS permissions stay unchanged.

| Choice | Visible information |
| --- | --- |
| Off | Nothing |
| Busy times | Occupied times |
| Titles | Titles, dates and times |
| Locations | Titles plus locations and coordinates when available |
| Everything | Locations plus organizer, invitees, email addresses, RSVP status, meeting and event links, and notes |

Existing permissions stay unchanged until you edit them. To add Everything for yourself, run `whenkit setup`, choose **Configure existing calendars**, and select every calendar you want to keep. Choose **Everything** only for calendars where you want these fields. Use `whenkit agent edit NAME` to change an agent’s grants separately.

With Everything, `today`, `tomorrow`, `week` and `next` show the extra fields when available. JSON and MCP events use `details.organizer`, `details.attendees`, `details.meetingUrl`, `details.eventUrl` and `details.notes`. Participants can include a name, email, role, response status and a current-user flag. A provider can omit or hide these values. An absent guest list does not prove that nobody was invited.

Whenkit prefers an explicit HTTPS conference link. It also recognizes common Google Meet, Zoom, Teams and Webex links in the event URL, location, notes or title. It never opens links or downloads attachments. Recognized meeting links in titles and locations are masked for lower access levels. Other sensitive text can still appear in those fields. Choose Busy times if titles are private. Notes and links may include passwords. Share Everything only with trusted clients.

Locations does not calculate routes. Busy times can reveal patterns.

Personal reads run directly in your terminal. Keep `WHENKIT_TOKEN` unset for owner commands. A token always selects client access. Scripts, pipes and redirected reads require a scoped credential. Keep both WHENKIT_TOKEN and WHENKIT_TOKEN_FILE unset in the owner terminal.

## Daily commands

```sh
whenkit calendars
whenkit tomorrow --tz Europe/Amsterdam
whenkit week
whenkit next
whenkit busy --tomorrow
whenkit free --duration 30m --between 09:00-17:00 --buffer 15m
```

Week starts on Monday. Next searches seven days for the next timed entry. Use `--calendars ID,ID` to narrow a query. Free returns entire matching gaps. Use `--between` to set working hours for a query. A buffer leaves time before and after each busy interval, including nearby events outside those hours. A failed read means availability is unknown.

Use `whenkit free --help` for examples or `whenkit help free --json` for structured help. Add `--json` to reads for machine output. Errors go to stderr with a code, message and suggested command. Use `whenkit completion zsh`, `bash` or `fish` to print completion code for top-level commands.

## Connections

```sh
whenkit connect apple
whenkit connect ical Holidays
whenkit connections
whenkit doctor
```

Apple Calendar requires macOS 14 or later on Apple Silicon. The release build includes a Developer ID signature and a stapled Apple notarization ticket. Keep macOS security controls enabled. Approve access only if the macOS prompt names Whenkit. EventKit requires full access for reads. The existing `whenkit auth` command also connects Apple Calendar.

Whenkit reads what Apple Calendar shows. To include Google Calendar or Outlook, add the account in **System Settings → Internet Accounts** and turn on Calendars, or add its iCal link as a subscription. Until then, Whenkit cannot see those events and may report busy time as free.

For subscriptions, paste the link at the hidden prompt. Use a public HTTPS endpoint on port 443. Whenkit upgrades webcal links to HTTPS and rejects redirects. Treat private links like passwords. Whenkit stores each link in a plain text file under `~/.whenkit` with owner-only permissions.

Each command fetches the selected feeds again. While an agent has Whenkit open, a feed is fetched at most once a minute, so a change can take a minute to show. If a fetch fails, the read fails. Whenkit never falls back to an older copy. The server sees these requests. A read covers only events the publisher includes. Check the date range before relying on a feed. The `readAt` field shows when Whenkit finished reading. The publisher can still have old data.

All-day events in Birthdays and in calendars you subscribe to in Apple Calendar do not count as busy. Results list them under `ignoredAllDay`. This includes a team vacation calendar if you subscribe to it in Apple Calendar. All-day events in your other calendars, and in links you add to Whenkit, count unless they are marked as free.

If you add a calendar later, no agent can see it until you share it. Whenkit tells the agent that a calendar is missing, without its name, and `whenkit doctor` tells you. Opening the list and saving stops the note, whether you share the calendar or not.

If a private link leaks, turn it off with your calendar provider and create a new one. Then run `whenkit connect ical NAME` with the name you already use and paste the new link. Every agent keeps its access, and Whenkit no longer keeps the old link. You can also choose the subscription under **Manage existing connections** in setup.

If you remove a calendar or merge it into another, reads that include it fail until you run `whenkit agent edit NAME`. In the terminal, Whenkit asks which calendar has the events now, keeps the same access level and leaves your other calendars alone. For Claude Code and Codex on Apple Silicon, tick the new calendar in the approval window.

After adding a source, run `whenkit setup` to select calendars. To remove a connection, first edit or revoke the profiles that use it. Then run `whenkit disconnect ID`. Removing Apple Calendar leaves macOS permissions unchanged. Restart any running service after connection changes.

## Add Whenkit to Claude Code or Codex

Keep the `claude` or `codex` command on your PATH. On Apple Silicon, Whenkit connects Apple Calendar in the same step. Elsewhere, connect a calendar subscription first.

```sh
whenkit connect claude
whenkit connect codex
```

`whenkit setup` shows each agent it finds and what it can see. Choose one to connect it, change its access or disconnect it. Other calendar settings are under **Calendars and more…**. To choose the profile name or request another access level, use the longer command. Replace `--request` with `--dry-run` to preview it.

```sh
whenkit mcp install codex --client codex --access titles --request
```

On Apple Silicon, Whenkit asks one question, such as “Let Claude Code see when you’re busy, so it can find free time?”. **Allow All** grants the requested access to every connected calendar. **Choose Calendars…** opens a list with every calendar ticked. Clear the ones you want to keep private, then choose one access level for the rest. Tick **Different access per calendar** to set each one. The button shows how many calendars you are about to share. A request for Everything always opens the list with nothing ticked.

Commands take `busy`, `titles`, `locations` or `everything`. The older names `agenda`, `travel` and `details` still work.

An agent sees a calendar's real name only if you share Titles or more from it. Calendars shared as Busy times appear as `Calendar`, `Calendar 2` and so on. If you lower a calendar to Busy times, its name is hidden again. Agents connected with 0.2.0 get the names the next time you change their access. With `--alias NAME`, the agent sees `NAME`, `NAME 2` and so on for every calendar.

On Linux and Intel Macs, run the same command in a terminal without `--json`. Whenkit asks the same questions there.

After you approve, Whenkit runs the client's own `mcp add` command for your user account and checks the result. If the client does not accept the entry, Whenkit removes the new profile and its credential.

Whenkit stops before asking for approval if the client already has a `whenkit` server. The exception is an entry that starts Whenkit without a credential. Setup replaces it with a connected one. Each client holds one, so revoke the old profile first. `whenkit agent list` shows the state of each connection and the access for each calendar. An entry cannot start if you removed the Node.js version or global install it uses. An entry made through `npx` stays on its version. Choose the agent in `whenkit setup` to fix either one. Its credential and access stay the same. `whenkit agent revoke claude` removes the profile and its entry. If you changed the entry to use another credential, Whenkit leaves it alone.

Profiles added with `--client` need this version or later. An older Whenkit cannot read a configuration that contains one.

## Add events

An agent cannot add events until you turn this on. It needs macOS 14 or later on Apple Silicon and an agent that uses MCP.

1. Run `whenkit setup` and choose the agent.
2. Choose **Let it add events…** and pick one calendar. The list shows the calendars you share with this agent that accept new events.
3. Open a new session in the agent.

Each request opens a window with the title, time, location and notes, plus any events it overlaps. The agent does not learn about the overlaps. Click **Add Event** to save it. An agent can add up to 20 events at once. The window then lists them, and you clear the ones you do not want. It closes after five minutes without an answer and adds nothing.

| You can ask | What happens |
| --- | --- |
| “Add the dentist on Friday at 10:00 and remind me an hour before.” | One event with a reminder |
| “Block Thursday and Friday.” | An all-day event |
| “Gym every Tuesday at 18:00 until March.” | A repeating event |
| “Drinks on the last Friday of every month.” | A repeating event on that weekday |
| “Add my flight. It leaves New York at 18:00.” | An event in the time zone of New York |
| “Add these four classes.” | Four events in one window |
| “Move the dentist to Monday.” | The agent changes an event it added |
| “No gym on 14 January.” | It removes that date and keeps the others |
| “From February, gym starts at 19:00.” | It changes that date and every later one |
| “Remove the gym from my calendar.” | It removes every repeat, including past ones |

The agent can remove only events it added since you connected it. The signed app marks each one, so an edited settings file cannot point an agent at your other events. If the same request runs twice, the event is not added again. If you delete an event yourself and the agent tries to add it again, Whenkit always asks.

Whenkit cannot invite people.

### See and undo what was added

```sh
whenkit added
whenkit added remove evt_1a2b3c4d
```

The list shows the last 50 events that agents added, when they changed, which dates of a series differ, who removed them and whether you were asked. Removing one opens a window to confirm. Whenkit keeps the titles and times of these events in `~/.whenkit/added.json`, which only your account can read.

### Without asking each time

For automation, choose the agent in setup and then **Add events without asking…**. Approve it in the Whenkit window. The agent can then add, change and remove its own events without a window, up to 50 times an hour. Each event in a list counts. After that, Whenkit asks again. To change this, choose **Hourly limit…** in setup. This approval does not cover your other events. It also asks if you edited the event, if it has guests or if that date of a repeating event was changed before.

Turn this on only for an agent you trust. A website, email or file the agent reads could trick it into adding something. The signed app keeps your approval in the macOS keychain, so editing the Whenkit settings is not enough to turn this on. While it is on, another program running under your account could use the same approval, within the hourly limit.

Choose **Ask before adding events** to bring the window back, or **Stop adding events** to turn adding off. `whenkit pause` stops both reading and adding. Events already added stay in your calendar.

## Change your own events

An agent can move or edit events you made yourself, such as “move my 3 o'clock to 4”. There is nothing to turn on first. It needs macOS 14 or later on Apple Silicon, an agent that uses MCP, and Titles access or more for that calendar.

The first time, a window shows the change with three choices:

- **Change Event** makes this one change.
- **Always Allow** also lets this agent change events in this calendar without asking.
- **Keep As Is** changes nothing.

Whenkit leaves events with guests alone, because a change could send them messages. Agents cannot remove your events. If an event changed since the agent read it, the agent has to read it again first.

After **Always Allow**, Whenkit still asks before it changes every later date of a series, or anything else it could not undo. It also asks after 50 changes in an hour, or the limit you chose under **Hourly limit…** in setup. Turn this on only for an agent you trust. A website, email or file it reads could trick it into changing something. To be asked every time again, choose the agent in `whenkit setup` and then **Ask before changing your events**.

### Undo a change

Say “undo that” to the agent, or do it yourself:

```sh
whenkit changes
whenkit changes undo chg_1a2b3c4d
```

The list shows the last 50 changes, from what to what, and whether you were asked. Undo puts back the title, time, location, notes and reminders that the change touched. If you edited the same things since, a window asks first. Whenkit keeps this list in `~/.whenkit/changes.json`, which only your account can read. Old notes and locations are encrypted there.

## Agent-assisted setup on macOS

Use the signed build on Apple Silicon. An agent can check readiness and preview its request without reading events or prompting the owner.

```sh
whenkit capabilities --json
whenkit status --json
whenkit mcp install planner --alias Schedule --access busy --dry-run --json
```

If the owner has not chosen an access level for this agent, use the chat client's question tool. The `accessQuestion` field in `whenkit capabilities --json` provides the question and option labels. Pass the selected access value to both commands. Off has a null value and skips the request. The owner's personal selection does not apply to a new agent.

To ask the owner to approve the request, use the following command.

```sh
whenkit mcp install planner --alias Schedule --access busy --request --json
```

The owner chooses access for each calendar in Whenkit and can grant more or less than requested. The result lists the granted `calendars`. `busy` shares times only. `titles` adds titles. `locations` adds locations and coordinates. Use `--access everything` only with approval to share participant data, links and notes. Check the requested profile and permissions. The caller chooses its profile name. Whenkit cannot verify the caller's identity.

Add `--apple` to connect Apple Calendar on first use. macOS permission is separate from the profile grant. For an existing subscription, select the feed from the same menu. Use `whenkit discover --request --json` only if you want to disclose one calendar name and account before granting access. Supply the returned ID with `--calendar ID` to target that calendar. Discovery alone does not grant event access.

The approval window closes after ten minutes without an answer and shares nothing.

On approval, the command creates a local profile and returns an MCP server entry under `mcpServers.whenkit`. Add that entry to the intended client. Whenkit changes another application's settings only when you pass `--client`. The entry points to a plain text credential file in the owner's private directory. Protect the file and its path. Keep the installation in place. If you ran Whenkit through `npx`, the entry starts the same version through `npx` instead. File credentials work without a running service.

With the returned environment, use `whenkit status --json` to check authorization and `whenkit discover --json` to list granted aliases. Scoped checks verify access to the profile. The owner can run `whenkit doctor --json` to check upstream connections. Use `whenkit agent revoke planner` in the owner terminal to remove the profile and file.

To remove Whenkit completely, disconnect each agent in `whenkit setup`, turn off Whenkit in **System Settings → Privacy & Security → Calendars**, and delete the `~/.whenkit` folder.

The package includes an agent skill at `dist/skills/whenkit/SKILL.md`.

## Manual setup for scripts and agents

In the owner's terminal, create a profile and start the foreground service.

```sh
whenkit agent add briefing
whenkit agent list
whenkit agent inspect briefing
whenkit serve
```

Save the token from `agent add` in the client's secret store. It appears once. For a temporary test, open a second zsh terminal and paste the token at the hidden prompt.

```sh
read -rs 'WHENKIT_TOKEN?Whenkit token: ' && export WHENKIT_TOKEN
whenkit today --json
```

For MCP, start `whenkit mcp` over stdio with the client's token. Tools include `list_calendars`, `list_events`, `get_busy_intervals` and `find_free_time`. A connected local agent on Apple Silicon also gets `change_event`, `undo_changes` and `list_changes`. `add_event`, `add_events`, `list_added_events` and `remove_event` appear only for an agent [you let add events](#add-events). Treat calendar content as untrusted data.

Use `whenkit agent edit briefing` to replace grants or `whenkit agent revoke briefing` to invalidate the token. Pause and resume all reads with `whenkit pause` and `whenkit resume`. Ctrl-C stops the service.

An agent can forward any field it receives. The operating system account is the trust boundary. Keep untrusted agents isolated from the owner's terminal, files and credentials.
