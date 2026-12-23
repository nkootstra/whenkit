import { Temporal } from "@js-temporal/polyfill"
import { CalendarReader, read, type Grant, type Query } from "@whenkit/core"
import { Effect } from "effect"
import { grantAccess, type AccessMode } from "./access.js"
import { cli } from "./invocation.js"

const samples = {
  Work: [
    ["09:30", "10:00", "Team standup"],
    ["11:00", "12:30", "Design review"],
    ["15:00", "16:00", "Interview with Sam"],
  ],
  Personal: [["13:30", "14:15", "Dentist"]],
}

// Runs the same permission checks as a real read, on sample events only.
export async function demo(now = Temporal.Now.zonedDateTimeISO()) {
  const tz = now.timeZoneId
  const date = now.toPlainDate().add({ days: 1 })
  const at = (time: string) =>
    date.toPlainDateTime(Temporal.PlainTime.from(time)).toZonedDateTime(tz).epochMilliseconds
  const calendars = Object.entries(samples)
  const reader = CalendarReader.of({
    inventory: Effect.succeed(calendars.map(([name]) => ({ ref: name, name }))),
    query: (_window, selections) =>
      Effect.succeed(
        selections.map(({ id, ref, agenda }) => ({
          calendarId: id,
          occurrences: calendars
            .filter(([name]) => name === ref)
            .flatMap(([, events]) =>
              events.map(([start, end, title]) => ({
                start: at(start),
                end: at(end),
                blocksTime: true,
                ...(agenda ? { title } : {}),
              })),
            ),
        })),
      ),
  })
  const query = (
    mode: AccessMode,
    request: Pick<Query, "route" | "durationMinutes">,
    from = "08:00",
  ) => {
    const grants: Grant[] = calendars.map(([name]) => ({
      id: name,
      ref: name,
      alias: name,
      ...grantAccess(mode),
    }))
    const window = { from: at(from), to: at("18:00"), tz }
    return Effect.runPromise(
      read(grants, { ...request, ...window }).pipe(Effect.provideService(CalendarReader, reader)),
    )
  }
  const [mine, agent, answer] = await Promise.all([
    query("titles", { route: "events" }),
    query("busy", { route: "events" }),
    query("busy", { route: "free", durationMinutes: 30 }, "12:00"),
  ])
  if (!("events" in mine) || !("events" in agent) || !("free" in answer)) throw Error()
  const line = (row: object, label: string) =>
    "start" in row && "end" in row
      ? "  " + String(row.start).slice(11, 16) + "–" + String(row.end).slice(11, 16) + "  " + label
      : "  All day      " + label
  console.log(
    [
      "Sample calendars. Whenkit reads nothing of yours and saves nothing.",
      "",
      "Your day tomorrow",
      ...mine.events.map((e) => line(e, e.title)),
      "",
      "What an agent sees with Busy times",
      ...agent.events.map((e) => line(e, e.title)),
      ...agent.busyOnly.map((e) => line(e, "Busy")),
      "",
      "You ask: When am I free tomorrow afternoon?",
      ...answer.free.map((e) => line(e, "Free")),
      "",
      "Try it with your own calendars: " + cli + " setup",
    ].join("\n"),
  )
}
