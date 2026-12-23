import { execFile } from "node:child_process"
import { accessSync, constants, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { delimiter, join, sep } from "node:path"
import { promisify } from "node:util"
import { z } from "zod"
import { ClientError } from "./errors.js"
import { version } from "./help.js"
import { clientIds, type ClientId } from "./access.js"

export interface ServerEntry {
  command: string
  args: string[]
  env: { WHENKIT_TOKEN_FILE: string }
}

// "missing" means no whenkit entry. Otherwise the credential file it uses, if any.
// An entry is unused when it starts Whenkit without a credential, as a registry install does.
type Lookup = "missing" | { file?: string; unused: boolean }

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

const fromNpx = (directory: string) => directory.split(sep).includes("_npx")
// How this person started Whenkit, for commands we suggest.
export const cli = fromNpx(import.meta.dirname) ? "npx whenkit" : "whenkit"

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

export async function addToClient(id: ClientId, entry: ServerEntry) {
  const found = await checkClient(id)
  const { title, command, add, remove } = clients[id]
  try {
    if (found !== "missing") await call(command, remove)
    await call(command, add(entry))
  } catch {
    /* The settings decide whether the entry was added. */
  }
  if (await uses(id, entry.env.WHENKIT_TOKEN_FILE).catch(() => false)) return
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
  unknown: "could not check",
}

export async function clientState(id: ClientId, file: string): Promise<keyof typeof clientStates> {
  try {
    const found = await clients[id].lookup()
    return found === "missing" ? "missing" : found.file === file ? "connected" : "changed"
  } catch {
    return "unknown"
  }
}

// Returns false when the entry is gone or now belongs to something else.
export async function removeFromClient(id: ClientId, file: string) {
  if (!(await uses(id, file))) return false
  await call(clients[id].command, clients[id].remove)
  if (await uses(id, file)) throw Error("Client entry remains")
  return true
}
