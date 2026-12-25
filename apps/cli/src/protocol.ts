import { z } from "zod"
import { weekdays } from "@whenkit/core"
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
  id: z.string().optional().describe("For change_event. Missing if you cannot change this event."),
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

const more = z.literal(true).optional().describe("There are more results than these.")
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
  events: z.strictObject({
    ...metadata,
    events: z.array(event),
    busyOnly: z.array(span),
    more,
    notSearched: z
      .array(z.string())
      .optional()
      .describe("Calendars shared as Busy times. Their titles are hidden, so search skips them."),
  }),
  busy: z.strictObject({ ...metadata, busy: z.array(span) }),
  free: z.strictObject({ ...metadata, free: z.array(span), more }),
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
  events: {
    ...timeWindow,
    search: z
      .string()
      .min(1)
      .max(100)
      .optional()
      .describe(
        "Only events with all of these words in the title or location. The window can then be 400 days.",
      ),
  },
  busy: timeWindow,
  free: {
    ...timeWindow,
    durationMinutes: z.number().int().positive(),
    between: z
      .string()
      .regex(/^\d\d:\d\d-\d\d:\d\d$/)
      .optional()
      .describe("Hours of each day in tz, such as 09:00-17:00."),
    weekdays: z.array(z.enum(weekdays)).min(1).optional(),
    bufferMinutes: z
      .int()
      .min(0)
      .max(1440)
      .optional()
      .describe("Time to keep free before and after each busy time, such as for travel."),
    limit: z.int().min(1).max(100).optional().describe("Return only the first ones."),
  },
} satisfies Record<Endpoint, z.ZodRawShape>
