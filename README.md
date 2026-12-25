# Whenkit

Let Claude Code and Codex find free time in your calendar, and choose what each one can see. Whenkit only reads your calendars, unless you let an agent add events.

```sh
npx whenkit@latest setup
```

The first time, npm asks to install Whenkit. Press Enter to continue. If your terminal says `command not found: npx`, install Node.js from [nodejs.org](https://nodejs.org) and open a new terminal.

<img src="docs/images/approval.png" width="260" alt="The Whenkit approval window. It asks: Let Claude Code see when you’re busy, so it can find free time? The buttons are Allow All 12 Calendars, Choose Calendars and Don’t Allow.">

Pick your agent and answer one question. Then open a new session in that agent and ask “When am I free tomorrow afternoon?”

To see how it works first, run the demo. It uses sample calendars and needs no permissions.

```sh
npx whenkit@latest demo
```

```text
Your day tomorrow
  09:30–10:00  Team standup
  11:00–12:30  Design review
  13:30–14:15  Dentist
  15:00–16:00  Interview with Sam

What an agent sees with Busy times
  09:30–10:00  Busy
  11:00–12:30  Busy
  13:30–14:15  Busy
  15:00–16:00  Busy

You ask: When am I free tomorrow afternoon?
  12:30–13:30  Free
  14:15–15:00  Free
  16:00–18:00  Free
```

You need Node.js 22.23.4 or later on macOS or Linux. Apple Calendar needs macOS 14 or later on Apple Silicon. Calendar subscriptions work on macOS and Linux. On Linux and Intel Macs, Whenkit asks the question in the terminal.

## Read your calendar in the terminal

You can also use Whenkit without an agent. Run `npx whenkit setup` and choose **Calendars and more…**. If Whenkit finds no agent, setup opens this menu directly.

Choose a source. Run setup again to add another source. You can use both together.

- **Connect Apple Calendar** requires macOS 14 or later on Apple Silicon. The npm package includes the signed and notarized app. macOS requires full access to read events. Allow it only if the prompt names **Whenkit**.
- **Google Calendar and Outlook** appear once you add the account in **System Settings → Internet Accounts** and turn on Calendars. Whenkit reads what Apple Calendar shows. Without that account, it cannot see those events and may report busy time as free. You can also add the calendar's iCal link instead.
- **Add an iCal subscription** works on macOS and Linux. Name the calendar and paste its HTTPS or `webcal://` subscription link at the hidden prompt. Treat the link like a password. Whenkit stores it in plain text under `~/.whenkit` in a file only your account can read.

Use ↑ and ↓ to move. Press Space to select calendars, then Enter to continue. Choose an access level for each calendar. New calendars start at **Off**.

| Access | What you can see |
| --- | --- |
| Off | Nothing |
| Busy times | Occupied times only |
| Titles | Event titles, dates and times |
| Locations | Titles plus locations and coordinates when available |
| Everything | Locations plus organizer, invitees, email addresses, RSVP status, meeting links, event links and notes when available |

Press Enter to keep each suggested alias or type a new one. Review the changes and type `y` to save. Pressing Enter at the confirmation leaves your permissions unchanged.

```sh
npx whenkit calendars
npx whenkit today
```

Check that each selected calendar appears with its alias, access level and ID. To change access later, run setup and choose **Calendars and more…**, then **Configure existing calendars**. Select every calendar you want to keep.

## Find free time

Find gaps of at least 30 minutes tomorrow between 09:00 and 17:00.

```sh
npx whenkit free --tomorrow --duration 30m --between 09:00-17:00
```

Whenkit returns each full gap. It does not book a meeting. An agent can also leave out days you do not work, keep travel time free and look up an event by name, such as “When is my next dentist appointment?” For subscriptions, check that the publisher includes the dates you need.

```sh
npx whenkit tomorrow
npx whenkit week
npx whenkit next
npx whenkit free --help
```

See [daily commands](apps/cli/README.md#daily-commands) for time zones, buffers and calendar filters. Use `npx whenkit` wherever the guide shows `whenkit`.

## Agent setup

Run `npx whenkit setup` and choose **Connect Claude Code** or **Connect Codex**. You can also connect one directly. Each agent gets its own permissions.

```sh
npx whenkit connect claude
npx whenkit connect codex
```

Then open a new session in that agent and ask “When am I free tomorrow afternoon?”

If you have no calendar yet, Whenkit connects Apple Calendar in the same step on Apple Silicon. Apple Silicon Macs show one question. Allow the requested access for all connected calendars or tick the ones to share. Linux and Intel Macs ask in the terminal. It then adds a `whenkit` server to that client's user settings. It replaces an existing `whenkit` entry only if that entry has no credential. Run `npx whenkit agent list` to see what each agent can read. Run `npx whenkit setup` again to change what an agent sees or disconnect it.

Other local agents can use the CLI, HTTP or MCP.

Use the [Whenkit skill](skills/whenkit/SKILL.md), [agent-assisted setup on macOS](apps/cli/README.md#agent-assisted-setup-on-macos) or [manual setup for scripts and agents](apps/cli/README.md#manual-setup-for-scripts-and-agents). Grant **Everything** only to trusted clients. Notes and links can contain passwords.

### Let an agent add events

This is off until you turn it on, and needs macOS 14 or later on Apple Silicon. Run `npx whenkit setup`, choose the agent and then **Let it add events…**. Pick one calendar and open a new session in that agent. Ask something like “Find an hour for the dentist on Friday and add it” or “Plan three gym sessions next week.”

A window shows what will be added and anything it overlaps. Nothing is added until you click **Add Event**. For several events, clear the ones you do not want. The agent can also change or remove events it added, including one date of a repeating event. Run `npx whenkit added` to see what your agents did. To skip the window, choose **Add events without asking…** in the same menu. See [how adding events works](apps/cli/README.md#add-events) before you do.

### Let an agent change your events

Ask something like “Move my 3 o'clock to 4.” This works for Apple calendars you share with Titles or more, on Apple Silicon. The first time, a window shows the change. Choose **Change Event** for this one, or **Always Allow** to stop being asked for that agent and calendar. Whenkit leaves events with guests alone, and an agent cannot remove your events.

If something is wrong, say “undo that”, or run `npx whenkit changes`. See [how changing events works](apps/cli/README.md#change-your-own-events).

## Troubleshooting

Run `npx whenkit status` to check setup. Run `npx whenkit doctor` to check calendar access.

| Symptom | What to do |
| --- | --- |
| `command not found: npx` | Install Node.js from [nodejs.org](https://nodejs.org) and open a new terminal. |
| `command not found: whenkit` | Run `npx whenkit setup` instead of `whenkit setup`. |
| npm reports `EBADENGINE` | Run `node --version`. Upgrade to Node.js 22.23.4 or later. |
| Setup does not offer Claude Code or Codex | An older global install may be running, even through `npx whenkit`. Run `npx whenkit@latest setup`, or update with `npm install -g whenkit@latest`. |
| `Whenkit unavailable. Availability unknown.` from `whenkit` | An older global install cannot read settings saved by a newer version. Run `npm install -g whenkit@latest`. |
| An agent says you are free when you are busy | That calendar is not shared or not connected. Run `npx whenkit agent list`. For Google or Outlook, add the account in **System Settings → Internet Accounts**, then run setup and change access. |
| `Choose which calendars to show in the terminal first.` | Agents and the terminal have separate lists. Run `npx whenkit setup` and open **Calendars and more…**. Select at least one calendar, choose **Busy times** or higher and type `y` to save. |
| Apple Calendar access is denied | Open **System Settings → Privacy & Security → Calendars**. Allow **Whenkit**, then run `npx whenkit setup` again. |
| `Cannot verify subscription.` | Use the direct calendar feed link. Check that the host is publicly reachable over HTTPS on port 443 without redirects. Whenkit converts `webcal://` to HTTPS. See [connections](apps/cli/README.md#connections). |
| `Set WHENKIT_TOKEN for this client.` | For personal access, run directly in a terminal without pipes or redirects. Leave `WHENKIT_TOKEN` and `WHENKIT_TOKEN_FILE` unset. For automation, use a [scoped credential](apps/cli/README.md#manual-setup-for-scripts-and-agents). |
| `Whenkit can no longer find …` | A shared calendar was removed or merged into another, or its account is off. Run the command shown to pick the calendar that has its events now, or to drop it. To keep it, turn the account back on in **System Settings → Internet Accounts**. |
| A birthday or holiday made a day look busy | Whenkit 0.2.2 and later ignore all-day events in Birthdays and in calendars you subscribe to in Apple Calendar. Your own all-day events still count. |
| `Claude Code (cannot start)` or `(older version)` in `whenkit agent list` | Run `npx whenkit@latest setup`, choose the agent and then **Fix connection**. Its access stays the same. |
| `Other users of this computer can open ~/.whenkit` | A restored backup can cause this. Run `chmod -R go-rwx ~/.whenkit`. |
| `The Whenkit settings are damaged` | Restore `~/.whenkit` from a backup. Otherwise, run the command shown to move the file away and set Whenkit up again. |
| `Cannot read “…”.` for a subscription | Check your network. If the link changed, run the command shown to replace it. |
| A subscription link leaked or changed | Turn off the old link with your calendar provider. Run `npx whenkit connect ical NAME` with the existing name and paste the new link. Agents keep their access. |
| `Calendar read failed. Availability unknown.` | Run `npx whenkit doctor`. Restore access to the failed source and repeat the query before you assume the time is free. |

## Remove Whenkit

1. Run `npx whenkit setup` and disconnect each agent. This also removes any approval to add events without asking.
2. Open **System Settings → Privacy & Security → Calendars** and turn off **Whenkit**.
3. Delete the `~/.whenkit` folder. It holds your settings and subscription links.
4. If you installed Whenkit globally, run `npm uninstall -g whenkit`.

Your calendars and events stay as they are.

## Develop

Use Node.js 24 and npm 11. CLI terminal tests need Python 3. Native tests need macOS and Xcode with Swift 6. You can build the CLI and work on subscriptions and the core without an Apple Developer account.

```sh
git clone https://github.com/nkootstra/whenkit.git
cd whenkit
npm ci --ignore-scripts
npm run build
```

Run the full checks on macOS.

```sh
npm run check -- --concurrency=1
```

To test the scheduling rules without Xcode, macOS or calendar permissions, run the core and iCalendar tests. Turbo builds workspace dependencies first. The ordinary build does not use a signing key.

```sh
npm test -- --filter=@whenkit/core --filter=@whenkit/ical
```

### Test coverage

On macOS, run `npm run coverage` after installing dependencies. Open `coverage/typescript/index.html` for the TypeScript report. See `coverage/swift.txt` for Swift. The Node 24 macOS job adds both summaries to GitHub Actions. Coverage must reach 84% of TypeScript lines, 75% of TypeScript branches and 77% of Swift lines.

The coverage run compiles an isolated copy with source maps. It includes CLI child processes and the iCalendar worker. The regular checks still test the bundled CLI. Tear generates repeatable provider outages, permission combinations and overlapping events. To replay a failure, use the replay command in the test output from `packages/core`.

Native tests use unsaved EventKit objects and simulate permission changes. The [signed app checks](docs/macos-permissions.md) cover the macOS prompt and system permission switch.

### Measure CLI startup

Run `npm run benchmark:startup` from the repository root. It builds the CLI and measures `--version`, `--help` and `capabilities --json` without accessing calendars. Each command runs once to warm the file cache, then 20 times in separate Node processes. The table shows median and 95th percentile elapsed time, including process startup and exit. Compare runs on the same machine and Node version with other workloads stopped.

### Run locally

The ordinary build can read iCalendar subscriptions. For Apple Calendar, follow the [signed build instructions](docs/macos-permissions.md) on an Apple Silicon Mac. Run the [setup and query examples](apps/cli/README.md). Run these commands from the repository root to use the local build.

```sh
node apps/cli/dist/cli.js setup
node apps/cli/dist/cli.js today
```

## Packages

| Workspace | Responsibility |
| --- | --- |
| [@whenkit/core](packages/core) | Effect v4 calendar contract, grant checks, availability and response projections |
| [@whenkit/ical](packages/ical) | Read-only subscriptions, HTTPS transport and event expansion |
| [@whenkit/eventkit](packages/eventkit) | Swift EventKit reader, signed companion and private communication with Node |
| [whenkit](apps/cli) | Owner commands, local service, CLI, HTTP API and MCP tools |

See [provider and privacy decisions](docs/architecture.md), the [changelog](apps/cli/CHANGELOG.md) and [npm release instructions](docs/npm-release.md).

## Contributing

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) for each commit subject and the PR title. CI accepts `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style` and `test`. A scope is optional. Add `!` before the colon for a breaking change.

```text
feat: add a calendar provider
fix(cli): handle empty input
feat(core)!: change the calendar query contract
```

## License

[MIT](LICENSE)
