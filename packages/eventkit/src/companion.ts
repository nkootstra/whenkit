import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { promisify } from "node:util"
type Mode =
  "status" | "auth" | "probe" | "consent" | "add" | "change" | "silent" | "limit" | "ask-again"

export const execute = promisify(execFile)
const requirement =
  '=anchor apple generic and identifier "nl.nkootstra.whenkit" and certificate leaf[subject.OU] = "WQ8V5KRNUG"'

// Windows close themselves first: approval after ten minutes, events after five.
const timeouts: Record<Mode, number> = {
  status: 5000,
  "ask-again": 5000,
  consent: 660_000,
  add: 330_000,
  change: 330_000,
  silent: 330_000,
  limit: 330_000,
  auth: 0,
  probe: 0,
}

export async function verify(app: string) {
  await execute("/usr/bin/codesign", ["--verify", "--strict", "-R", requirement, app])
}

export async function launch(app: string, mode: Mode, request?: string, signal?: AbortSignal) {
  await verify(app)
  const dir = await mkdtemp(join(tmpdir(), "whenkit-"))
  try {
    const file = join(dir, "reply")
    await writeFile(file, "", { mode: 0o600 })
    const inputs = []
    if (["consent", "add", "change", "silent", "limit", "ask-again"].includes(mode) && request) {
      const path = join(dir, "request")
      await writeFile(path, request, { mode: 0o600, flag: "wx" })
      inputs.push(path)
    }
    // Launch Services keeps Calendar permission with the app instead of the terminal.
    try {
      await execute(
        "/usr/bin/open",
        ["-n", "-W", app, "--stdout", file, "--args", mode, ...inputs],
        {
          timeout: timeouts[mode],
          signal,
        },
      )
    } catch (error) {
      // A fast app can exit before open -W registers its process watcher.
      if (!(error instanceof Error && "code" in error && error.code === 1)) throw error
    }
    const { size } = await stat(file)
    // Replies list one entry per approved calendar or added event.
    if (!size || size > 65_536) throw Error("Invalid companion reply size")
    return await readFile(file, "utf8")
  } finally {
    await rm(dir, { recursive: true })
  }
}
