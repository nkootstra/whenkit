import { readFileSync } from "node:fs"
import { CoverageReport } from "monocart-coverage-reports"

const report = new CoverageReport({
  name: "Whenkit TypeScript",
  dataDir: "raw",
  outputDir: "../typescript",
  entryFilter: (entry) => /\/(packages|apps)\/[^/]+\/dist\/[^/]+\.js$/.test(entry.url),
  sourceFilter: "**/src/*.ts",
  all: { dir: ["packages", "apps"], filter: "**/src/*.ts" },
  reports: ["console-details", "markdown-summary", "v8"],
})
const result = await report.generate()
if (
  !result?.files.some(
    (file) => file.sourcePath.endsWith("/worker.ts") && file.summary.lines.covered > 0,
  )
) {
  throw Error("Missing iCal worker coverage")
}

const swift = JSON.parse(readFileSync("swift.json", "utf8"))
for (const [metric, percent, minimum] of [
  ["TypeScript lines", result.summary.lines.pct, 84],
  ["TypeScript branches", result.summary.branches.pct, 75],
  ["Swift lines", swift.data[0].totals.lines.percent, 77],
]) {
  if (!Number.isFinite(percent) || percent < minimum) {
    console.error(`${metric} require at least ${minimum}% coverage. Received ${percent}%.`)
    process.exitCode = 1
  }
}
