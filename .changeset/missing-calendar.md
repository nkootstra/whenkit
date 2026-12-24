---
"whenkit": patch
---

- Stop counting all-day birthdays and holidays as busy. This covers Birthdays and calendars you subscribe to in Apple Calendar. Your own all-day events still count, and results list what was ignored.
- Use the computer's current time zone instead of the one from setup.
- Tell agents and `whenkit doctor` when you added a calendar that is not shared, because its events look like free time.
- Name the calendar that stops a read when it was removed, merged into another or its account is off, and say how to fix it. Whenkit still does not guess your free time.
- Pick the calendar that replaces a removed or merged one in one step with `whenkit agent edit NAME`. If you remove an account and add it again, Whenkit finds the calendars with the same names and asks once.
- Replace a subscription link that leaked or changed, from `whenkit setup` or with `whenkit connect ical NAME`. Agents keep their access.
- Read subscriptions that contain tasks, repeated events, Outlook time zone names or a broken event far from the dates you ask about. Ignore invitations you declined if the calendar is named after your address.
- Notice when an agent's connection cannot start or uses an older version, and fix it from `whenkit setup` without changing its access.
- Recover from a crash while saving.
- Tell agents what was wrong with a request and what you need to do when reads are paused, disconnected or failing. Explain damaged, newer or unprotected settings.
