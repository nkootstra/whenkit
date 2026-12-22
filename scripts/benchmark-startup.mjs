import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const cli = fileURLToPath(new URL("../apps/cli/dist/cli.js", import.meta.url))
const commands = [["--version"], ["--help"], ["capabilities", "--json"]]
const samples = 20

console.log(
  `Node ${process.version} on ${process.platform}/${process.arch}, ${samples} fresh processes per command`,
)
console.log("| Command | Median | p95 |")
console.log("| --- | ---: | ---: |")
for (const args of commands) {
  function measure() {
    const start = performance.now()
    const output = execFileSync(process.execPath, [cli, ...args], { timeout: 10000 })
    const elapsed = performance.now() - start
    if (!output.length) throw Error(`No output for ${args.join(" ")}`)
    return elapsed
  }

  measure()
  const times = Array.from({ length: samples }, measure).sort((a, b) => a - b)
  const median = (times[samples / 2 - 1] + times[samples / 2]) / 2
  const p95 = times[Math.ceil(samples * 0.95) - 1]
  console.log(`| whenkit ${args.join(" ")} | ${median.toFixed(1)} ms | ${p95.toFixed(1)} ms |`)
}
