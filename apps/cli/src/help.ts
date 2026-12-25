import { readHelp } from "./read-commands.js"
import { accessModes } from "./access.js"
import pkg from "../package.json" with { type: "json" }
import { ClientError } from "./errors.js"

export const { version } = pkg
const requestOptions = (client = "") =>
  `NAME ${client}[--calendar ID] [--access ${accessModes.join("|")}] [--alias NAME] [--apple] (--dry-run | --request) --json`
const commands: Record<string, [string, string, string]> = {
  capabilities: [
    "[--json]",
    "Show available onboarding and read operations.",
    "capabilities --json",
  ],
  status: ["[--json]", "Check configuration or verify a scoped client.", "status --json"],
  discover: [
    "[--request] [--apple] --json",
    "List granted aliases or ask the owner to share one calendar name.",
    "discover --request --json",
  ],
  "mcp install": [
    requestOptions("[--client claude-code|codex] "),
    "Request calendar access for an agent. With --client, add Whenkit to that client after approval. Otherwise return a local MCP configuration. The owner chooses access for each calendar. Use --calendar to offer only one.",
    "mcp install planner --client claude-code --access busy --request --json",
  ],
  setup: [
    "[--dry-run --json]",
    "Connect an agent, change what it can see, let it add events or disconnect it.",
    "setup",
  ],
  demo: ["", "See how it works with sample calendars. Needs no permissions.", "demo"],
  ...readHelp,
  connect: [
    "claude | codex | apple | ical NAME",
    "Connect an agent or add a calendar source.",
    "connect claude",
  ],
  "connect claude": [
    "",
    "Let Claude Code read your calendars after you approve.",
    "connect claude",
  ],
  "connect codex": ["", "Let Codex read your calendars after you approve.", "connect codex"],
  "connect apple": ["", "Authorize the signed macOS companion.", "connect apple"],
  "connect ical": [
    "NAME",
    "Enter a subscription URL at the hidden prompt.",
    "connect ical Holidays",
  ],
  connections: ["[--json]", "List connection IDs and names.", "connections"],
  disconnect: ["ID", "Remove an unused connection from Whenkit.", "disconnect apple"],
  agent: ["list | inspect | add | edit | revoke", "Manage client access.", "agent list"],
  "agent list": ["[--json]", "List profiles and their access.", "agent list"],
  "agent inspect": ["NAME [--json]", "Review grants for one profile.", "agent inspect personal"],
  "agent add": [
    "NAME | " + requestOptions(),
    "Choose grants interactively or request native approval.",
    "agent add planning --access busy --dry-run --json",
  ],
  "agent edit": ["NAME", "Change what a profile can read. Needs its owner.", "agent edit personal"],
  "agent revoke": ["NAME", "Remove a profile and invalidate its token.", "agent revoke planning"],
  added: ["[remove ID] [--json]", "List the events your agents added, or remove one.", "added"],
  changes: ["[undo ID] [--json]", "List what your agents changed, or put it back.", "changes"],
  serve: ["", "Run the local service for scripts and agents.", "serve"],
  mcp: [
    "[install NAME ...]",
    "Run the stdio server or prepare an MCP configuration.",
    "mcp install --help",
  ],
  pause: ["", "Pause reading calendars and adding events.", "pause"],
  resume: ["", "Turn Whenkit on again after a pause.", "resume"],
  doctor: ["[--json]", "Check calendar access and subscription health.", "doctor"],
  auth: ["", "Connect Apple Calendar.", "auth"],
  probe: ["", "Compare counts for two Apple calendars.", "probe"],
  completion: ["bash | zsh | fish", "Print shell completion code.", "completion zsh"],
  help: ["[COMMAND] [--json]", "Show usage and examples.", "help free"],
}
const roots = Object.keys(commands).filter((k) => !k.includes(" "))
function unknown(): never {
  throw new ClientError("Unknown command.", 2, "unknown_command", "whenkit --help")
}
export function discovery(args: string[], json: boolean) {
  if (
    args.includes("--version") &&
    args[0] !== "help" &&
    !args.some((a) => ["-h", "--help"].includes(a))
  ) {
    console.log(json ? JSON.stringify({ version }) : version)
    return true
  }
  const [cmd] = args
  const help = !cmd || cmd === "help" || args.includes("-h") || args.includes("--help")
  if (cmd && !roots.includes(cmd) && cmd !== "--help" && cmd !== "-h") {
    const matches = roots.filter(
      (k) =>
        Math.abs(k.length - cmd.length) <= 1 && [...k].filter((c, i) => cmd[i] !== c).length === 1,
    )
    if (matches.length === 1)
      throw new ClientError("Unknown command.", 2, "unknown_command", "whenkit " + matches[0])
    unknown()
  }
  if (!help && cmd === "completion") {
    const words = roots.join(" ")
    const scripts = new Map([
      ["zsh", "_whenkit() { _arguments '1:command:(" + words + ")' }\ncompdef _whenkit whenkit"],
      ["bash", "complete -W '" + words + "' whenkit"],
      ["fish", "complete -c whenkit -f -n '__fish_use_subcommand' -a '" + words + "'"],
    ])
    const script = scripts.get(args[1])
    if (!script || args.length !== 2)
      throw new ClientError(
        "Choose bash, zsh or fish.",
        2,
        "invalid_shell",
        "whenkit completion zsh",
      )
    console.log(script)
    return true
  }
  if (!help) return false
  const path = args.slice(cmd === "help" ? 1 : 0).filter((a) => !a.startsWith("-"))
  const key = path.slice(0, 2).join(" ")
  // Explicit help names a topic. Inline --help can follow command arguments.
  const name = cmd === "help" ? path.join(" ") : Object.hasOwn(commands, key) ? key : path[0]
  if (!name) {
    const list = roots.map((name) => ({ name, description: commands[name][1] }))
    console.log(
      json
        ? JSON.stringify({ version, commands: list })
        : [
            "Whenkit  ·  Read calendars and find free time",
            "",
            "See a demo  whenkit demo",
            "Start with  whenkit setup",
            "Then try    whenkit today",
            "            whenkit free --duration 30m --between 09:00-17:00",
            "",
            ...list.map((c) => "  " + c.name.padEnd(14) + c.description),
            "",
            "Use whenkit COMMAND --help for examples or --version for the version.",
            "Scripts use WHENKIT_TOKEN and whenkit serve.",
          ].join("\n"),
    )
    return true
  }
  if (!Object.hasOwn(commands, name)) unknown()
  const [options, description, example] = commands[name]
  const usage = ("whenkit " + name + " " + options).trim()
  const sample = "whenkit " + example
  console.log(
    json
      ? JSON.stringify({ usage, description, example: sample })
      : [usage, "", description, "", "Example", "  " + sample].join("\n"),
  )
  return true
}
