import { execFile } from "node:child_process"
import { delimiter, join, sep } from "node:path"
import { promisify } from "node:util"

export const fromNpx = (directory: string) => directory.split(sep).includes("_npx")
// How this person started Whenkit, for commands we suggest. A bare `npx whenkit` runs an
// older global install if there is one, so name the version.
export const cli = fromNpx(import.meta.dirname) ? "npx whenkit@latest" : "whenkit"

// Versions before 0.2.0 cannot read a configuration with a connected agent. Someone who starts
// Whenkit through npx may still have one installed.
export async function olderInstall(
  path = process.env.PATH ?? "",
  npx = fromNpx(import.meta.dirname),
) {
  if (!npx) return
  for (const directory of path.split(delimiter)) {
    if (!directory || directory.split(sep).includes("node_modules")) continue
    try {
      const { stdout } = await promisify(execFile)(join(directory, "whenkit"), ["--version"], {
        timeout: 5000,
      })
      return /^0\.[01]\.\d+\s*$/.test(stdout) ? stdout.trim() : undefined
    } catch {
      /* Not here, or it does not run. */
    }
  }
}
