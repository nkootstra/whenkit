// The feed worker starts with an empty environment. Forward only the coverage path.
import threads from "node:worker_threads"
import { syncBuiltinESMExports } from "node:module"

threads.Worker = class extends threads.Worker {
  constructor(file, options) {
    super(file, {
      ...options,
      env: { ...options.env, NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE },
    })
  }
}
syncBuiltinESMExports()
