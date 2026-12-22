---
"whenkit": patch
---

Accept `--json` between a command and its subcommand, such as `whenkit agent --json list`. Repeated `--json` flags now return an argument error.

Explicit help requests now report unknown command paths instead of silently returning a parent command's help.
