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
