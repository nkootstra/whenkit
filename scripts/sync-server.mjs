// Keep the MCP Registry entry on the same version as the npm package.
import { readFileSync, writeFileSync } from "node:fs"

const url = new URL("../server.json", import.meta.url)
const { version } = JSON.parse(
  readFileSync(new URL("../apps/cli/package.json", import.meta.url), "utf8"),
)
const server = JSON.parse(readFileSync(url, "utf8"))
server.version = version
for (const entry of server.packages) entry.version = version
writeFileSync(url, JSON.stringify(server, null, 2) + "\n")
