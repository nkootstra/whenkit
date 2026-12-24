import { build } from "esbuild"
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

mkdirSync("dist", { recursive: true })
for (const file of readdirSync("dist")) if (/^chunk-.*\.js$/.test(file)) rmSync(join("dist", file))

// One package starts three times faster than hundreds of files, and installs without dependencies.
// ical.js stays separate, so its MPL-licensed files keep their original form.
const { metafile } = await build({
  entryPoints: ["src/cli.ts", "src/run.ts", "../../packages/ical/dist/worker.js"],
  outdir: "dist",
  entryNames: "[name]",
  chunkNames: "chunk-[hash]",
  bundle: true,
  splitting: true,
  minifySyntax: true,
  minifyWhitespace: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["ical.js"],
  banner: {
    js: 'import{createRequire as __createRequire}from"node:module";const require=__createRequire(import.meta.url);',
  },
  metafile: true,
  logLevel: "warning",
})

const folders = new Set(
  Object.values(metafile.outputs)
    .flatMap((output) => Object.keys(output.inputs))
    .flatMap((path) => /^.*node_modules\/(?:@[^/]+\/)?[^/]+/.exec(path)?.[0] ?? []),
)
const notices = [...folders].map((folder) => {
  const { name, version, license } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"))
  const files = readdirSync(folder)
  const file = files.find((f) => /^licen[cs]e/i.test(f))
  const adapted = files.filter((f) => /^(third.?party|notice)/i.test(f))
  if (!file || !license) throw Error("No license text for " + name)
  const texts = [file, ...adapted].map((f) => readFileSync(join(folder, f), "utf8").trim())
  return [name + " " + version + " (" + license + ")", ...texts].join("\n\n").trim()
})
writeFileSync(
  "dist/THIRD-PARTY-NOTICES.txt",
  "Whenkit includes code from these packages.\n\n" +
    notices.sort().join("\n\n" + "-".repeat(72) + "\n\n") +
    "\n",
)
cpSync("../../skills/whenkit", "dist/skills/whenkit", { recursive: true })
