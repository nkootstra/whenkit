import { execFile } from "node:child_process"
import { accessSync, constants, existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, isAbsolute, join } from "node:path"
import { promisify } from "node:util"
import { z } from "zod"
import { ClientError } from "./errors.js"
import { fromNpx } from "./invocation.js"
import { version } from "./help.js"
import { clientIds, type ClientId } from "./access.js"

export interface ServerEntry {
  command: string
  args: string[]
  env: { WHENKIT_TOKEN_FILE: string }
}

// "missing" means no whenkit entry. Otherwise the credential file it uses, if any.
// An entry is unused when it starts Whenkit without a credential, as a registry install does.
type Lookup = "missing" | { file?: string; unused: boolean; words: string[] }

const serverEntry = z.object({
  command: z.string().optional(),
  args: z.array(z.string()).nullish(),
  env: z
    .object({ WHENKIT_TOKEN_FILE: z.string().optional(), WHENKIT_TOKEN: z.string().optional() })
    .nullish(),
})
function describe({ command = "", args, env }: z.infer<typeof serverEntry>): Lookup {
  const words = [command, ...(args ?? [])]
  return {
    words,
    file: env?.WHENKIT_TOKEN_FILE,
    unused:
      env?.WHENKIT_TOKEN_FILE === undefined &&
      env?.WHENKIT_TOKEN === undefined &&
      words.at(-1) === "mcp" &&
      words.some((word) => /(^|\/)whenkit(@[^/]*)?$/.test(word)),
  }
}
const execute = promisify(execFile)
// Run from the home directory so a project's own client settings are not consulted.
const call = (command: string, args: string[]) =>
  execute(command, args, { cwd: homedir(), timeout: 30_000, encoding: "utf8" })

const claudeSettings = z.object({
  mcpServers: z.record(z.string(), serverEntry).optional(),
})
const codexServer = z.object({ transport: serverEntry })

const clients = {
  "claude-code": {
    title: "Claude Code",
    command: "claude",
    remove: ["mcp", "remove", "--scope", "user", "whenkit"],
    add: ({ command, args, env }: ServerEntry) => [
      ...["mcp", "add", "--scope", "user", "whenkit"],
      ...["-e", "WHENKIT_TOKEN_FILE=" + env.WHENKIT_TOKEN_FILE, "--", command, ...args],
    ],
    // `claude mcp get` can start servers and redacts env values. Read the user settings instead.
    async lookup(): Promise<Lookup> {
      let raw: string
      try {
        raw = readFileSync(join(process.env.CLAUDE_CONFIG_DIR || homedir(), ".claude.json"), "utf8")
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") return "missing"
        throw error
      }
      const entry = claudeSettings.parse(JSON.parse(raw)).mcpServers?.whenkit
      return entry ? describe(entry) : "missing"
    },
  },
  codex: {
    title: "Codex",
    command: "codex",
    remove: ["mcp", "remove", "whenkit"],
    add: ({ command, args, env }: ServerEntry) => [
      ...["mcp", "add", "whenkit"],
      ...["--env", "WHENKIT_TOKEN_FILE=" + env.WHENKIT_TOKEN_FILE, "--", command, ...args],
    ],
    async lookup(): Promise<Lookup> {
      try {
        const { stdout } = await call("codex", ["mcp", "get", "whenkit", "--json"])
        return describe(codexServer.parse(JSON.parse(stdout)).transport)
      } catch (error) {
        // `codex mcp add` overwrites silently, so only an explicit miss counts as missing.
        if (
          error instanceof Error &&
          "stderr" in error &&
          /No MCP server named/.test(String(error.stderr))
        )
          return "missing"
        throw error
      }
    },
  },
}

export const clientCommand = (id: ClientId) => clients[id].command
export const clientFor = (command: string) =>
  clientIds.find((id) => clients[id].command === command)

export function installedClients() {
  const directories = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
  return clientIds.filter((id) =>
    directories.some((directory) => {
      try {
        accessSync(join(directory, clients[id].command), constants.X_OK)
        return true
      } catch {
        return false
      }
    }),
  )
}

export const clientTitle = (id: ClientId) => clients[id].title
export const removeCommand = (id: ClientId) =>
  [clients[id].command, ...clients[id].remove].join(" ")

// An npx cache can be pruned at any time. Point clients at the pinned package instead.
export function serverCommand(directory: string) {
  return fromNpx(directory)
    ? { command: "npx", args: ["-y", "whenkit@" + version, "mcp"] }
    : { command: process.execPath, args: [join(directory, "cli.js"), "mcp"] }
}

export async function checkClient(id: ClientId) {
  const { title, command, lookup } = clients[id]
  let found: Lookup
  try {
    await call(command, ["--version"])
  } catch {
    throw new ClientError(
      "Cannot run " + title + ". Check that " + command + " is installed and on your PATH.",
      4,
      "client_unavailable",
      command + " --version",
    )
  }
  try {
    found = await lookup()
  } catch {
    throw new ClientError(
      "Cannot read the " + title + " MCP settings. Nothing was changed.",
      4,
      "client_unreadable",
      command + " mcp list",
    )
  }
  if (found !== "missing" && !found.unused)
    throw new ClientError(
      title + " already has a whenkit server. Revoke its profile or remove the entry first.",
      2,
      "client_configured",
      "whenkit agent list",
    )
  return found
}

async function uses(id: ClientId, file: string) {
  const found = await clients[id].lookup()
  return found !== "missing" && found.file === file
}

// Returns whether it replaced an entry that had no credential.
export async function addToClient(id: ClientId, entry: ServerEntry) {
  const found = await checkClient(id)
  const { title, command, add, remove } = clients[id]
  try {
    if (found !== "missing") await call(command, remove)
    await call(command, add(entry))
  } catch {
    /* The settings decide whether the entry was added. */
  }
  if (await uses(id, entry.env.WHENKIT_TOKEN_FILE).catch(() => false)) return found !== "missing"
  throw new ClientError(
    title + " did not accept the server. No access was granted.",
    4,
    "client_failed",
    command + " mcp list",
  )
}

export const clientStates = {
  connected: "connected",
  missing: "entry missing",
  changed: "entry changed",
  broken: "cannot start",
  outdated: "older version",
  unknown: "could not check",
}

export async function clientState(id: ClientId, file: string): Promise<keyof typeof clientStates> {
  try {
    const found = await clients[id].lookup()
    if (found === "missing") return "missing"
    if (found.file !== file) return "changed"
    // Removing a Node version or a global install leaves the entry pointing at nothing.
    if (found.words.slice(0, 2).some((word) => isAbsolute(word) && !existsSync(word)))
      return "broken"
    // An entry made through npx names one version, so it never updates itself.
    const pinned = found.words.flatMap((word) => /^whenkit@(\d+\.\d+\.\d+)$/.exec(word)?.[1] ?? [])
    return pinned.some((v) => v.localeCompare(version, "en", { numeric: true }) < 0)
      ? "outdated"
      : "connected"
  } catch {
    return "unknown"
  }
}

export const repairable = (state: keyof typeof clientStates) =>
  state === "missing" || state === "broken" || state === "outdated"

// Writes the entry again with the same credential, so access does not change.
export async function repairClient(id: ClientId, file: string) {
  const { title, command, add, remove } = clients[id]
  const state = await clientState(id, file)
  if (!repairable(state)) return false
  const entry = { ...serverCommand(import.meta.dirname), env: { WHENKIT_TOKEN_FILE: file } }
  try {
    if (state !== "missing") await call(command, remove)
    await call(command, add(entry))
  } catch {
    /* The settings decide whether the entry was added. */
  }
  if ((await clientState(id, file)) === "connected") return true
  throw new ClientError(
    "Could not update the whenkit entry in " + title + ". What it can see did not change.",
    4,
    "client_failed",
    command + " mcp list",
  )
}

// Returns false when the entry is gone or now belongs to something else.
export async function removeFromClient(id: ClientId, file: string) {
  if (!(await uses(id, file))) return false
  await call(clients[id].command, clients[id].remove)
  if (await uses(id, file)) throw Error("Client entry remains")
  return true
}
