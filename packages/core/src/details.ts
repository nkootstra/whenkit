import { Option, Schema } from "effect"

const Participant = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  email: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  role: Schema.optionalKey(Schema.String),
  isCurrentUser: Schema.optionalKey(Schema.Boolean),
})

export const EventDetails = Schema.Struct({
  organizer: Schema.optionalKey(Participant),
  attendees: Schema.optionalKey(Schema.Array(Participant)),
  notes: Schema.optionalKey(Schema.String),
  eventUrl: Schema.optionalKey(Schema.String),
  meetingUrl: Schema.optionalKey(Schema.String),
})
export interface EventDetails extends Schema.Schema.Type<typeof EventDetails> {}

const decode = Schema.decodeUnknownOption(EventDetails)
function https(value?: string) {
  if (!value || !/^https:\/\//i.test(value) || /[\s\\]/.test(value)) return
  try {
    const url = new URL(value)
    if (!url.username && !url.password) return url
  } catch {
    return
  }
}

const links = /https:\/\/[^\s<>"']+/gi
function meetingLink(match: string) {
  const url = https(match.replace(/[.,;!?)\]]+$/, ""))
  if (!url) return
  const { hostname, pathname } = url
  if (
    (hostname === "meet.google.com" &&
      /^\/(?:[a-z]{3}-[a-z]{4}-[a-z]{3}|lookup\/[^/]+)\/?$/i.test(pathname)) ||
    (/(^|\.)zoom\.(us|com)$/.test(hostname) && /^\/(j|my|s|w|wc)\//.test(pathname)) ||
    (["teams.microsoft.com", "teams.live.com"].includes(hostname) &&
      /^\/(l\/meetup-join|meet)\//.test(pathname)) ||
    (hostname.endsWith(".webex.com") && /\/(meet|join|j\.php)/i.test(pathname))
  )
    return url.href
}

export function hideMeetingLinks(text: string) {
  return text.replace(links, (link) => (meetingLink(link) ? "[meeting link omitted]" : link))
}

function findMeeting(...values: (string | undefined)[]) {
  for (const text of values) {
    if (!text) continue
    for (const [match] of text.matchAll(links)) {
      const link = meetingLink(match)
      if (link) return link
    }
  }
}

export function projectDetails(raw: EventDetails, title: string, location?: string) {
  // Decode again to strip provider-only fields, including nested participant metadata.
  const clean = Option.getOrThrow(decode(raw))
  const { eventUrl, meetingUrl, ...fields } = clean
  const link = https(eventUrl)?.href
  const meeting = https(meetingUrl)?.href ?? findMeeting(link, location, fields.notes, title)
  return {
    ...fields,
    ...(link ? { eventUrl: link } : {}),
    ...(meeting ? { meetingUrl: meeting } : {}),
  }
}
