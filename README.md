# Whenkit

Whenkit reads iCalendar subscriptions and Apple Calendar. Local agents can use the CLI, HTTP or MCP to find available time. The owner selects access per calendar and per agent. Details adds organizer, invitees, RSVP status, meeting links and notes to Travel access.

See the [changelog](apps/cli/CHANGELOG.md) for the version in this branch and [npm](https://www.npmjs.com/package/whenkit) for the published version. The 0.0.1 preview only supports `doctor`, `auth` and `probe`. Follow [Run locally](#run-locally) to try the latest code.

You can work on iCalendar subscriptions, the CLI and the core without an Apple Developer account. The official Apple Calendar companion requires a signed build.

## Develop

Use Node 24 and npm 11. The CLI also runs on Node 22.23.4. Use Xcode with Swift 6 for native tests and Python 3 for the CLI terminal tests.

```sh
npm ci --ignore-scripts
npm run check
npm run build
```

Run `npm test -- --filter=@whenkit/core --filter=@whenkit/ical` to test the scheduling rules without Xcode, macOS or calendar permissions. Turbo builds workspace dependencies first. The ordinary build does not use a signing key.

### Test coverage

On macOS, run `npm run coverage` after installing dependencies. Open `coverage/typescript/index.html` for the TypeScript report. See `coverage/swift.txt` for Swift. The Node 24 macOS job adds both summaries to GitHub Actions.

The coverage run compiles an isolated copy with source maps. It includes CLI child processes and the iCalendar worker. The regular checks still test the bundled CLI. Tear generates repeatable provider outages, permission combinations and overlapping events. To replay a failure, use the replay command in the test output from `packages/core`.

Native tests use unsaved EventKit objects and simulate permission changes. The [signed app checks](docs/macos-permissions.md) cover the macOS prompt and system permission switch.

## Run locally

The ordinary build can read iCalendar subscriptions. For Apple Calendar, follow the [signed build instructions](docs/macos-permissions.md) on an Apple Silicon Mac. Run the [setup and query examples](apps/cli/README.md). To use the local build from the repository root, start with this command.

```sh
node apps/cli/dist/cli.js setup
node apps/cli/dist/cli.js today
```

## Agent setup

See the [Whenkit skill](skills/whenkit/SKILL.md) and [agent setup guide](apps/cli/README.md#agent-assisted-setup-on-macos). Preview a read-only request with `node apps/cli/dist/cli.js mcp install planner --dry-run --json`.

## Packages

| Workspace | Responsibility |
| --- | --- |
| [@whenkit/core](packages/core) | Effect v4 calendar contract, grant checks, availability and response projections |
| [@whenkit/ical](packages/ical) | Read-only subscriptions, HTTPS transport and event expansion |
| [@whenkit/eventkit](packages/eventkit) | Swift EventKit reader, signed companion and private communication with Node |
| [whenkit](apps/cli) | Owner commands, local service, CLI, HTTP API and MCP tools |

See [provider and privacy decisions](docs/architecture.md) and [npm release instructions](docs/npm-release.md).

## Contributing

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) for each commit subject and the PR title. CI accepts `build`, `chore`, `ci`, `docs`, `feat`, `fix`, `perf`, `refactor`, `revert`, `style` and `test`. A scope is optional. Add `!` before the colon for a breaking change.

```text
feat: add a calendar provider
fix(cli): handle empty input
feat(core)!: change the calendar query contract
```
