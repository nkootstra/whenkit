import { Socket } from "node:net"
import { mock } from "node:test"

// A missing private socket must fail before any attempt to send credentials.
mock.method(Socket.prototype, "connect", () => {
  console.error("Unexpected client connection")
  process.exit(1)
})
