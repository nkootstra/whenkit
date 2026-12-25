import AppKit
import EventKit

// One event an agent wants to add.
struct Draft: Decodable {
    let title: String
    var start: Int64?
    var end: Int64?
    // The first and last day of an all-day event, such as 2026-12-30.
    var days: [String]?
    // For an event that keeps its time in another place, such as a call at 9:00 in New York.
    var zone: String?
    var location: String?
    var notes: String?
    var reminder: Int?
    var repeats: Repeat?

    var time: EventTime? {
        guard let zone else { return EventTime(start: start, end: end, days: days) }
        guard days == nil, let place = TimeZone(identifier: zone) else { return nil }
        var time = EventTime(start: start, end: end, days: nil)
        time?.zone = place
        return time
    }
    var valid: Bool { time != nil && !title.isEmpty && repeats.map { $0.rule(in: time?.zone) != nil } ?? true }

    // What the owner reads is what gets saved.
    var facts: [String] {
        [time?.text(), repeats?.text(), location, reminder.map(reminderText)].compactMap { $0 }
    }

    func event(in calendar: EKCalendar, _ store: EKEventStore) -> EKEvent? {
        guard let time else { return nil }
        let event = EKEvent(eventStore: store)
        event.calendar = calendar
        event.title = title
        time.apply(to: event)
        if let reminder { event.alarms = [EKAlarm(relativeOffset: Double(-reminder) * 60)] }
        if let rule = repeats?.rule(in: time.zone) { event.recurrenceRules = [rule] }
        event.location = location
        event.notes = notes
        return event
    }
}

struct Saved: Encodable {
    let added: Bool
    var receipt: Receipt?
}

// Events an agent suggests. They need a click in this window, unless the owner allowed this agent
// to add events to this calendar without asking.
struct Suggestion: Decodable {
    static let patience: TimeInterval = 300
    static let most = 20

    let client: String
    let calendar: CalendarKey
    var agent: String?
    var silent: Bool?
    let events: [Draft]

    private enum Keys: String, CodingKey { case client, calendar, agent, silent, events }

    init(client: String, calendar: CalendarKey, agent: String? = nil, silent: Bool? = nil, events: [Draft]) {
        (self.client, self.calendar, self.agent, self.silent, self.events) = (client, calendar, agent, silent, events)
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Keys.self)
        client = try values.decode(String.self, forKey: .client)
        calendar = try values.decode(CalendarKey.self, forKey: .calendar)
        agent = try values.decodeIfPresent(String.self, forKey: .agent)
        silent = try values.decodeIfPresent(Bool.self, forKey: .silent)
        // A session of an older version can outlive an update. It sends one event without a list.
        events = try values.decodeIfPresent([Draft].self, forKey: .events) ?? [Draft(from: decoder)]
    }

    static func summary(_ overlaps: [String]) -> String? {
        guard !overlaps.isEmpty else { return nil }
        let names = overlaps.prefix(2).joined(separator: ", ")
        let more = overlaps.count - 2
        return "⚠︎ Overlaps with \(names)" + (more > 0 ? " and \(more) more" : "")
    }
    static let limitNote = "It reached the hourly limit for changes without asking, so Whenkit asks again."

    // Without a way to show a window, the caller learns that it has to open one.
    @MainActor func add(store: EKEventStore, access: () -> String, wanted: () -> Bool = { true },
                        allowed: (String) -> CalendarKey? = SilentAdding.allowed,
                        spend: (String, Int) -> Bool = Budget.spend,
                        run: ((NSAlert) -> NSApplication.ModalResponse)? = { $0.runModal() }) -> Reply {
        guard access() == "fullAccess" else { return Reply(status: "denied") }
        guard !events.isEmpty, events.count <= Self.most, events.allSatisfy(\.valid) else { return Reply(status: "failed") }
        func target() -> EKCalendar? {
            calendarIndex(store.calendars(for: .event))?[calendar].flatMap { $0.allowsContentModifications ? $0 : nil }
        }
        guard let destination = target() else { return Reply(status: "unavailable") }
        var limited: Bool?
        if silent == true, let agent, allowed(agent) == calendar {
            if spend(agent, events.count) {
                guard wanted() else { return Reply(status: "cancelled") }
                var reply = save(Set(events.indices), to: destination, in: store)
                reply.silent = true
                return reply
            }
            limited = true
        }
        guard let run else { return Reply(status: "ask") }
        NSApplication.shared.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        let source = "Suggested by \(client) for \(destination.source.title) — \(destination.title)."
        let origin = [source, limited == true ? Self.limitNote : nil].compactMap { $0 }.joined(separator: "\n\n")
        var list: EventList?
        if events.count == 1, let draft = events.first {
            alert.messageText = "Add “\(draft.title)”?"
            alert.informativeText = [
                draft.facts.joined(separator: "\n"),
                draft.time.flatMap { Self.summary($0.overlaps(in: store)) },
                draft.notes.map { "Notes: \($0)" },
                origin,
            ].compactMap { $0 }.joined(separator: "\n\n")
        } else {
            alert.messageText = "Add \(events.count) events?"
            alert.informativeText = "Clear the box next to any you don’t want.\n\n" + origin
            list = EventList(events.map { draft in
                (draft.title, draft.facts + [draft.notes.map { "Notes: \($0)" },
                                             draft.time.flatMap { Self.summary($0.overlaps(in: store)) }].compactMap { $0 })
            })
            alert.accessoryView = list
        }
        // Return must not add anything by accident.
        let add = alert.addButton(withTitle: events.count == 1 ? "Add Event" : "Add \(events.count) Events")
        add.keyEquivalent = ""
        alert.addButton(withTitle: "Don’t Add").keyEquivalent = "\u{1b}"
        list?.changed = { count in
            add.title = count == 1 ? "Add 1 Event" : "Add \(count) Events"
            add.isEnabled = count > 0
        }
        guard run(alert) == .alertFirstButtonReturn, wanted() else { return Reply(status: "cancelled") }
        let chosen = list?.chosen ?? Set(events.indices)
        guard !chosen.isEmpty else { return Reply(status: "cancelled") }
        guard access() == "fullAccess", let destination = target() else { return Reply(status: "unavailable") }
        var reply = save(chosen, to: destination, in: store)
        reply.limited = limited
        return reply
    }

    // All of them or none, so a failure never leaves the owner with half a plan.
    private func save(_ chosen: Set<Int>, to destination: EKCalendar, in store: EKEventStore) -> Reply {
        var made = [Int: EKEvent]()
        do {
            for index in chosen.sorted() {
                guard let event = events[index].event(in: destination, store) else { throw ReadFailure.incomplete }
                try store.save(event, span: .thisEvent, commit: false)
                made[index] = event
            }
            try store.commit()
        } catch {
            store.reset()
            return Reply(status: "failed")
        }
        let results = events.indices.map { index in
            Saved(added: made[index] != nil,
                  receipt: made[index].flatMap { event in agent.flatMap { Receipt.issue(for: event, agent: $0) } })
        }
        // Versions before 0.4 add one event and refuse a long reply, so do not send its receipt twice.
        if results.count == 1 { return Reply(status: "added", receipt: results[0].receipt) }
        return Reply(status: "added", results: results)
    }

    // The command removes its request when it stops waiting. Close the window then, so a late
    // click cannot add an event the agent already gave up on.
    @MainActor static func answer(path: String, store: EKEventStore = EKEventStore()) -> Reply {
        guard let data = FileManager.default.contents(atPath: path),
              let suggestion = try? JSONDecoder().decode(Suggestion.self, from: data)
        else { return Reply(status: "failed") }
        return waiting(path: path) {
            suggestion.add(store: store, access: permission, wanted: { FileManager.default.fileExists(atPath: path) })
        }
    }

    @MainActor static func waiting(path: String, _ present: () -> Reply) -> Reply {
        let deadline = Date().addingTimeInterval(patience)
        let timer = Timer(timeInterval: 0.5, repeats: true) { _ in
            guard !FileManager.default.fileExists(atPath: path) || Date() > deadline else { return }
            MainActor.assumeIsolated { NSApplication.shared.abortModal() }
        }
        RunLoop.main.add(timer, forMode: .common)
        RunLoop.main.add(timer, forMode: .modalPanel)
        defer { timer.invalidate() }
        return present()
    }
}
