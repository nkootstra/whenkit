import { registerHooks } from "node:module"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

// The runtime is bundled into large chunks. Help and discovery only need the small ones.
registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context)
    if (/ical\.js/.test(specifier)) throw Error("Unexpected calendar runtime import: " + specifier)
    if (found.url.includes("/dist/") && readFileSync(fileURLToPath(found.url)).length > 100_000)
      throw Error("Unexpected calendar runtime import: " + specifier)
    return found
  },
})
