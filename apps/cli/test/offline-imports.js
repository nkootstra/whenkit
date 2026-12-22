import { registerHooks } from "node:module"

registerHooks({
  resolve(specifier, context, next) {
    if (/^(effect|@effect|@js-temporal|@modelcontextprotocol|ical\.js)(\/|$)/.test(specifier))
      throw Error("Unexpected calendar runtime import: " + specifier)
    return next(specifier, context)
  },
})
