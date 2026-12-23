import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { promisify } from "node:util"
type Mode = "status" | "auth" | "probe" | "consent"

export const execute = promisify(execFile)
const requirement =
  '=anchor apple generic and identifier "nl.nkootstra.whenkit" and certificate leaf[subject.OU] = "WQ8V5KRNUG"'

export async function verify(app: string) {
  await execute("/usr/bin/codesign", ["--verify", "--strict", "-R", requirement, app])
}

export async function launch(app: string, mode: Mode, request?: string) {
  await verify(app)
  const dir = await mkdtemp(join(tmpdir(), "whenkit-"))
  try {
    const file = join(dir, "reply")
    await writeFile(file, "", { mode: 0o600 })
    const inputs = []
    if (mode === "consent" && request) {
      const path = join(dir, "request")
      await writeFile(path, request, { mode: 0o600, flag: "wx" })
      inputs.push(path)
    }
    // The approval window closes itself after ten minutes. This limit is a backstop.
    // Launch Services keeps Calendar permission with the app instead of the terminal.
    try {
      await execute(
        "/usr/bin/open",
        ["-n", "-W", app, "--stdout", file, "--args", mode, ...inputs],
        {
          timeout: mode === "status" ? 5000 : mode === "consent" ? 660_000 : 0,
        },
      )
    } catch (error) {
      // A fast app can exit before open -W registers its process watcher.
      if (!(error instanceof Error && "code" in error && error.code === 1)) throw error
    }
    const { size } = await stat(file)
    // Consent replies list one entry per approved calendar.
    if (!size || size > (mode === "consent" ? 65_536 : 1024))
      throw Error("Invalid companion reply size")
    return await readFile(file, "utf8")
  } finally {
    await rm(dir, { recursive: true })
  }
}
