import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import assert from "node:assert/strict"
const { assignAliases } = await import("../.test-dist/aliases.js")
const { report, ClientError } = await import("../.test-dist/errors.js")
const { missingAccounts } = await import("../.test-dist/onboarding.js")
const { fromNpx, olderInstall } = await import("../.test-dist/invocation.js")

const calendar = (name, account = "Apple Calendar / iCloud") => ({
  ref: account + name,
  name,
  account,
})
const google = "Apple Calendar / Google"

test("an agent learns a calendar's name only where it can read titles", () => {
  const items = [
    { calendar: calendar("Oncology"), mode: "busy" },
    { calendar: calendar("Emma"), mode: "titles" },
    { calendar: calendar("Therapy"), mode: "busy" },
    { calendar: calendar("Trips"), mode: "everything" },
  ]
  assert.deepEqual(assignAliases(items), ["Calendar", "Emma", "Calendar 2", "Trips"])
})

test("equal names stay apart without exposing an email address", () => {
  const titles = (c) => ({ calendar: c, mode: "titles" })
  assert.deepEqual(
    assignAliases([titles(calendar("Family")), titles(calendar("Family", google))]),
    ["Family (iCloud)", "Family (Google)"],
  )
  // Exchange names its main calendar "Calendar", which would look like a hidden name.
  assert.deepEqual(assignAliases([titles(calendar("Calendar", "Apple Calendar / Exchange"))]), [
    "Calendar (Exchange)",
  ])
  const secret = calendar("Family", "Apple Calendar / me@example.org")
  const aliases = assignAliases([titles(secret), titles({ ...secret, ref: "other" })])
  assert.equal(new Set(aliases).size, 2)
  assert.doesNotMatch(aliases.join(), /example/)
})

test("lowering access hides the name again, and names the owner typed stay", () => {
  const change = (alias, mode) =>
    assignAliases([{ calendar: calendar("Emma"), mode, old: { alias } }])[0]
  assert.equal(change("Emma", "busy"), "Calendar")
  assert.equal(change("Calendar 3", "busy"), "Calendar 3")
  assert.equal(change("Calendar 3", "titles"), "Emma")
  assert.equal(change("School", "busy"), "School")
  assert.equal(change("School", "titles"), "School")
  // A kept name wins over a new calendar that would take it.
  const both = assignAliases([
    { calendar: calendar("Work"), mode: "busy" },
    { calendar: calendar("Home"), mode: "busy", old: { alias: "Calendar" } },
  ])
  assert.deepEqual(both, ["Calendar 2", "Calendar"])
})

test("suggestions match how Whenkit was started", (t) => {
  assert.equal(fromNpx("/Users/me/.npm/_npx/0a1b/node_modules/whenkit/dist"), true)
  assert.equal(fromNpx("/opt/whenkit/dist"), false)
  const lines = []
  t.mock.method(console, "error", (line) => lines.push(line))
  assert.equal(report(new ClientError("No.", 3, "x", "whenkit setup"), false), 3)
  assert.equal(lines[0], "No.\nTry whenkit setup")
})

test("an old global install is noticed only when Whenkit runs through npx", async (t) => {
  const dir = mkdtempSync("/tmp/wk-old-")
  t.after(() => rmSync(dir, { recursive: true }))
  const install = (version) =>
    writeFileSync(join(dir, "whenkit"), "#!/bin/sh\necho " + version + "\n", { mode: 0o755 })
  assert.equal(await olderInstall(dir, true), undefined)
  install("0.1.1")
  assert.equal(await olderInstall("/missing:" + dir, true), "0.1.1")
  assert.equal(await olderInstall(dir, false), undefined)
  install("0.2.0")
  assert.equal(await olderInstall(dir, true), undefined)
})

test("people are warned when their Mac has no Google or Outlook account", () => {
  const birthdays = calendar("Birthdays", "Apple Calendar / Other")
  assert.equal(missingAccounts([calendar("Home"), birthdays]), true)
  for (const account of ["Google", "Exchange", "me@example.org"])
    assert.equal(
      missingAccounts([calendar("Home"), calendar("Work", "Apple Calendar / " + account)]),
      false,
    )
  // Someone who only uses subscriptions chose them by hand.
  assert.equal(missingAccounts([calendar("Work", "Work")]), false)
})
