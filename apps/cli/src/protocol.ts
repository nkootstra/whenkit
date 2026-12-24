import { z } from "zod"
import { accessModes } from "./access.js"

export const host = "127.0.0.1"
export const port = 47831
export const origin = "http://" + host + ":" + port

const instant = z.iso.datetime({ offset: true })
const span = z.strictObject({ start: instant, end: instant })
const metadata = {
  tz: z.string(),
  readAt: instant,
  ignoredAllDay: z
    .array(span)
    .optional()
    .describe("All-day birthdays and holidays. They do not count as busy."),
  notes: z.array(z.string()).optional().describe("What the user should know about this answer."),
}
const participant = z.strictObject({
  name: z.string().optional(),
  email: z.string().optional(),
  status: z.string().optional(),
  role: z.string().optional(),
  isCurrentUser: z.boolean().optional(),
})
const fields = {
  details: z
    .strictObject({
      organizer: participant.optional(),
      attendees: z.array(participant).optional(),
      notes: z.string().optional(),
      eventUrl: z.url({ protocol: /^https$/ }).optional(),
      meetingUrl: z.url({ protocol: /^https$/ }).optional(),
    })
    .optional(),
  calendarId: z.string(),
  title: z.string(),
  blocksTime: z.boolean(),
  location: z.string().optional(),
  coordinates: z
    .strictObject({
      latitude: z.number().min(-90).max(90),
      longitude: z.number().min(-180).max(180),
    })
    .optional(),
}
const event = z.discriminatedUnion("allDay", [
  z.strictObject({
    ...fields,
    allDay: z.literal(true),
    startDate: z.iso.date(),
    endDate: z.iso.date(),
  }),
  z.strictObject({ ...fields, allDay: z.literal(false), ...span.shape }),
])

export const responses = {
  calendars: z.strictObject({
    calendars: z.array(
      z.strictObject({
        id: z.string(),
        alias: z.string(),
        access: z.enum(accessModes),
        locations: z.boolean(),
        details: z.boolean().optional(),
        addEvents: z.boolean().optional(),
      }),
    ),
  }),
  events: z.strictObject({ ...metadata, events: z.array(event), busyOnly: z.array(span) }),
  busy: z.strictObject({ ...metadata, busy: z.array(span) }),
  free: z.strictObject({ ...metadata, free: z.array(span) }),
}
export type Endpoint = keyof typeof responses
export type FetchCalendar = (
  route: Endpoint,
  query: URLSearchParams,
  signal?: AbortSignal,
) => Promise<z.infer<(typeof responses)[Endpoint]>>

const timeWindow = {
  from: instant,
  to: instant,
  tz: z.string().optional(),
  calendars: z.array(z.string().min(1)).min(1).optional(),
}

export const toolFields = {
  calendars: {},
  events: timeWindow,
  busy: timeWindow,
  free: { ...timeWindow, durationMinutes: z.number().int().positive() },
} satisfies Record<Endpoint, z.ZodRawShape>
