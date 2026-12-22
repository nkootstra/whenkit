---
"whenkit": patch
---

Fix day and week queries around daylight saving transitions that skip local midnight. The first hour of the following day now stays in the correct calendar window.

The CLI now reports a time zone error for fixed UTC offsets before attempting to access calendars. Use a named zone such as Europe/Amsterdam.
