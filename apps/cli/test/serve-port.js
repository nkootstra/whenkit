import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { Server } from "node:http"
import { homedir } from "node:os"
import { join } from "node:path"

// All serve processes in this test home must compete for the same real TCP port.
const file = join(homedir(), "port")
const listen = Server.prototype.listen
Server.prototype.listen = function (port, ...args) {
  if (typeof port !== "number") return listen.call(this, port, ...args)
  const assigned = existsSync(file) ? Number(readFileSync(file, "utf8")) : 0
  if (!assigned) this.once("listening", () => writeFileSync(file, String(this.address().port)))
  return listen.call(this, assigned, ...args)
}
