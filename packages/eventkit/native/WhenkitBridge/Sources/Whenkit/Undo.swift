import AppKit
import CryptoKit
import EventKit

// Everything a change can overwrite.
struct Look: Codable, Equatable {
    struct Place: Codable, Equatable {
        let title: String?
        let latitude: Double?
        let longitude: Double?
        let radius: Double
    }
    struct Alarm: Codable, Equatable {
        let offset: Double
        let date: Date?
        let sound: String?
        let email: String?
    }

    let title: String?
    let start: Int64
    let end: Int64
    let allDay: Bool
    let zone: String?
    let location: String?
    let place: Place?
    let notes: String?
    // Missing when an alarm cannot be made again, such as one for arriving somewhere.
    let alarms: [Alarm]?

    init?(_ event: EKEvent) {
        guard let from = event.startDate, let to = event.endDate else { return nil }
        (title, location, notes) = (event.title, event.location, event.notes)
        (start, end, allDay) = (Receipt.milliseconds(from), Receipt.milliseconds(to), event.isAllDay)
        zone = event.timeZone?.identifier
        place = event.structuredLocation.map {
            Place(title: $0.title, latitude: $0.geoLocation?.coordinate.latitude,
                  longitude: $0.geoLocation?.coordinate.longitude, radius: $0.radius)
        }
        let all = event.alarms ?? []
        alarms = all.contains { $0.structuredLocation != nil || $0.proximity != .none } ? nil : all.map {
            Alarm(offset: $0.absoluteDate == nil ? $0.relativeOffset : 0, date: $0.absoluteDate, sound: $0.soundName, email: $0.emailAddress)
        }
        // EventKit lists them in any order.
        .sorted { ($0.date ?? .distantPast, $0.offset, $0.email ?? "") < ($1.date ?? .distantPast, $1.offset, $1.email ?? "") }
    }

    private var time: [String] { ["\(start)", "\(end)", "\(allDay)", zone ?? ""] }

    // Whether the event still has what the change gave it. Later edits to other fields do not matter.
    func holds(_ now: Look, since before: Look) -> Bool {
        (title == before.title || now.title == title) && (time == before.time || now.time == time)
            && (location == before.location || now.location == location) && (notes == before.notes || now.notes == notes)
            && (alarms == before.alarms || now.alarms == alarms)
    }

    // Puts back only what the change touched.
    func restore(_ event: EKEvent, from after: Look) {
        if title != after.title { event.title = title }
        if notes != after.notes { event.notes = notes }
        if location != after.location || place != after.place {
            event.location = location
            if let place {
                let point = EKStructuredLocation(title: place.title ?? location ?? "")
                if let latitude = place.latitude, let longitude = place.longitude {
                    point.geoLocation = CLLocation(latitude: latitude, longitude: longitude)
                }
                point.radius = place.radius
                event.structuredLocation = point
            }
        }
        if alarms != after.alarms, let alarms {
            event.alarms = alarms.map {
                let alarm = $0.date.map(EKAlarm.init(absoluteDate:)) ?? EKAlarm(relativeOffset: $0.offset)
                if let sound = $0.sound { alarm.soundName = sound }
                if let email = $0.email { alarm.emailAddress = email }
                return alarm
            }
        }
        if time != after.time {
            event.isAllDay = allDay
            event.timeZone = zone.flatMap(TimeZone.init(identifier:))
            event.startDate = Self.date(start)
            event.endDate = Self.date(end)
        }
    }

    static func date(_ milliseconds: Int64) -> Date { Date(timeIntervalSince1970: Double(milliseconds) / 1000) }
}

// How to take back one change. The app encrypts it, because it can hold notes the agent never saw,
// and because an edited one could write anything to the calendar.
struct Undo: Codable {
    let agent: String
    let calendar: CalendarKey
    let event: String
    let external: String?
    let repeats: Bool
    // Whether Whenkit added the event. Each kind has its own permission.
    let added: Bool
    // Whether the change already counted toward the hourly limit.
    let counted: Bool
    let before: Look
    let after: Look

    private static func secret(_ key: SymmetricKey) -> SymmetricKey {
        HKDF<SHA256>.deriveKey(inputKeyMaterial: key, info: Data("undo".utf8), outputByteCount: 32)
    }

    func sealed(key: () -> SymmetricKey?) -> Data? {
        guard let key = key(), let data = try? JSONEncoder().encode(self) else { return nil }
        return try? AES.GCM.seal(data, using: Self.secret(key)).combined
    }

    static func open(_ data: Data, key: () -> SymmetricKey?) -> Undo? {
        guard let key = key(), let box = try? AES.GCM.SealedBox(combined: data),
              let plain = try? AES.GCM.open(box, using: secret(key)) else { return nil }
        return try? JSONDecoder().decode(Undo.self, from: plain)
    }

    // A sync can replace the first identifier, and every date of a series shares it.
    private func find(in store: EKEventStore) -> EKEvent? {
        guard let place = calendarIndex(store.calendars(for: .event))?[calendar] else { return nil }
        let found = events(of: event, external, at: after.start, in: place, store)
        if found.count == 1 { return found[0] }
        guard found.isEmpty, !repeats || event.contains("/RID=") else { return nil }
        if let same = store.event(withIdentifier: event) { return same.calendar?.key == calendar ? same : nil }
        guard !repeats else { return nil }
        let synced = external.map(store.calendarItems(withExternalIdentifier:)) ?? []
        return synced.compactMap { $0 as? EKEvent }.first { $0.calendar?.key == calendar }
    }

    @MainActor func run(agent: String?, client: String?, silent: Bool, store: EKEventStore, access: () -> String,
                        wanted: () -> Bool, allowed: (String) -> Bool, spend: (String, Int) -> Bool,
                        key: () -> SymmetricKey?, ask: ((NSAlert) -> NSApplication.ModalResponse)?) -> Reply {
        guard agent == nil || agent == self.agent else { return Reply(status: "unknown") }
        guard let event = find(in: store), let now = Look(event) else { return Reply(status: "missing") }
        guard event.calendar?.allowsContentModifications == true else { return Reply(status: "unavailable") }
        guard !event.hasAttendees else { return Reply(status: "guests") }
        let intact = after.holds(now, since: before)
        // Putting back a change that counted is free, so a full hour can still be undone.
        if silent, intact, let agent, allowed(agent), counted || spend(agent, 1) {
            guard wanted() else { return Reply(status: "cancelled") }
            var reply = save(event, in: store, key: key)
            reply.silent = true
            return reply
        }
        guard let ask else { return Reply(status: "ask") }
        NSApplication.shared.activate(ignoringOtherApps: true)
        let answer = ask(alert(for: event, now, client, intact: intact))
        guard answer == .alertFirstButtonReturn, wanted() else { return Reply(status: "cancelled") }
        guard access() == "fullAccess", let event = find(in: store), Look(event) == now else { return Reply(status: "failed") }
        return save(event, in: store, key: key)
    }

    @MainActor private func alert(for event: EKEvent, _ now: Look, _ client: String?, intact: Bool) -> NSAlert {
        func time(_ look: Look) -> String {
            EventTime(from: Look.date(look.start), to: Look.date(look.end), allDay: look.allDay).text()
        }
        func field(_ name: String, _ old: String?, _ new: String?) -> String? {
            old == new ? nil : "\(name): \(old.flatMap { $0.isEmpty ? nil : $0 } ?? "none")"
        }
        let alert = NSAlert()
        alert.messageText = "Put back “\(event.title ?? "Untitled event")”?"
        var lines = [String]()
        if time(before) != time(after) { lines.append("From \(time(now))\nTo \(time(before))") } else { lines.append(time(now)) }
        let fields = [field("Title", before.title, after.title), field("Location", before.location, after.location),
                      field("Notes", before.notes, after.notes),
                      before.alarms == after.alarms ? nil : "The reminders it had before"].compactMap { $0 }
        if !fields.isEmpty { lines.append(fields.joined(separator: "\n")) }
        if repeats { lines.append("Only this date. The other dates stay.") }
        if !intact { lines.append("This event was changed again since. Those changes are lost.") }
        let place = event.calendar.map { "\($0.source.title) — \($0.title)" } ?? "your calendar"
        lines.append(client.map { "Requested by \($0). In \(place)." } ?? "In \(place).")
        alert.informativeText = lines.joined(separator: "\n\n")
        alert.addButton(withTitle: "Put Back").keyEquivalent = ""
        alert.addButton(withTitle: "Keep As Is").keyEquivalent = "\u{1b}"
        return alert
    }

    private func save(_ event: EKEvent, in store: EKEventStore, key: () -> SymmetricKey?) -> Reply {
        // If the owner edited something else meanwhile, a new receipt would hide that.
        let same = Look(event) == after
        before.restore(event, from: after)
        do { try store.save(event, span: .thisEvent, commit: true) } catch {
            store.reset()
            return Reply(status: "failed")
        }
        // Only an event that Whenkit added gets a receipt, or an agent could remove the others.
        let first = repeats ? Receipt.series(event.eventIdentifier).flatMap(store.event(withIdentifier:)) : event
        return Reply(status: "undone", receipt: added && same ? first.flatMap { Receipt.issue(for: $0, agent: agent, key: key) } : nil)
    }
}

func events(of id: String, _ external: String?, at start: Int64, in calendar: EKCalendar, _ store: EKEventStore) -> [EKEvent] {
    let from = Look.date(start)
    let window = store.predicateForEvents(withStart: from, end: from.addingTimeInterval(60), calendars: [calendar])
    return store.events(matching: window).filter { event in
        event.startDate.map(Receipt.milliseconds) == start
            && (Receipt.series(event.eventIdentifier) == Receipt.series(id)
                || (external != nil && event.calendarItemExternalIdentifier == external))
    }
}

// One of the owner's own events, as an agent last read it.
struct Own: Codable {
    let event: String
    let start: Int64
    // Differs once anything the agent may have relied on is edited.
    let print: String
    var calendar: CalendarKey?

    init?(_ event: EKEvent) {
        guard let id = event.eventIdentifier as String?, let start = event.startDate else { return nil }
        (self.event, self.start, print) = (id, Receipt.milliseconds(start), Self.print(event))
    }

    static func print(_ event: EKEvent) -> String {
        let fields = [event.title, event.location, event.notes, event.isAllDay ? "day" : nil,
                      event.startDate.map { "\(Receipt.milliseconds($0))" }, event.endDate.map { "\(Receipt.milliseconds($0))" }]
        let text = (try? JSONEncoder().encode(fields)) ?? Data()
        return Data(SHA256.hash(data: text).prefix(12)).base64EncodedString()
    }

    // What an agent sends back to change this event. Events with guests are left alone.
    static func key(_ event: EKEvent) -> String? {
        guard event.calendar?.allowsContentModifications == true, !event.hasAttendees, let own = Own(event),
              let data = try? JSONEncoder().encode(own) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    func find(in store: EKEventStore) -> EKEvent? {
        guard let calendar, let place = calendarIndex(store.calendars(for: .event))?[calendar] else { return nil }
        let found = events(of: event, nil, at: start, in: place, store)
        return found.count == 1 && Self.print(found[0]) == print ? found[0] : nil
    }
}
