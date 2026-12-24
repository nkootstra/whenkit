import AppKit
import EventKit

// An event an agent suggests. It needs a click in this window, unless the owner allowed this agent
// to add events to this calendar without asking.
struct Suggestion: Decodable {
    static let patience: TimeInterval = 300

    let client: String
    let calendar: CalendarKey
    let title: String
    var start: Int64?
    var end: Int64?
    // The first and last day of an all-day event, such as 2026-12-30.
    var days: [String]?
    var location: String?
    var notes: String?
    var agent: String?
    var silent: Bool?
    var reminder: Int?
    var repeats: Repeat?

    var time: EventTime? { EventTime(start: start, end: end, days: days) }

    static func summary(_ overlaps: [String]) -> String? {
        guard !overlaps.isEmpty else { return nil }
        let names = overlaps.prefix(2).joined(separator: ", ")
        let more = overlaps.count - 2
        return "⚠︎ Overlaps with \(names)" + (more > 0 ? " and \(more) more" : "")
    }

    @MainActor func add(store: EKEventStore, access: () -> String, wanted: () -> Bool = { true },
                        allowed: (String) -> CalendarKey? = SilentAdding.allowed,
                        run: (NSAlert) -> NSApplication.ModalResponse = { $0.runModal() }) -> Reply {
        guard access() == "fullAccess" else { return Reply(status: "denied") }
        guard let time, !title.isEmpty, repeats.map({ $0.rule() != nil }) ?? true
        else { return Reply(status: "failed") }
        func target() -> EKCalendar? {
            calendarIndex(store.calendars(for: .event))?[calendar].flatMap { $0.allowsContentModifications ? $0 : nil }
        }
        guard let destination = target() else { return Reply(status: "unavailable") }
        if silent == true, let agent, allowed(agent) == calendar {
            guard wanted() else { return Reply(status: "cancelled") }
            var reply = save(time, to: destination, in: store)
            reply.silent = true
            return reply
        }
        NSApplication.shared.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "Add “\(title)”?"
        alert.informativeText = [
            [time.text(), repeats?.text(), location, reminder.map(reminderText)].compactMap { $0 }.joined(separator: "\n"),
            Self.summary(time.overlaps(in: store)),
            notes.map { "Notes: \($0)" },
            "Suggested by \(client) for \(destination.source.title) — \(destination.title).",
        ].compactMap { $0 }.joined(separator: "\n\n")
        // Return must not add anything by accident.
        alert.addButton(withTitle: "Add Event").keyEquivalent = ""
        alert.addButton(withTitle: "Don’t Add").keyEquivalent = "\u{1b}"
        guard run(alert) == .alertFirstButtonReturn, wanted() else { return Reply(status: "cancelled") }
        guard access() == "fullAccess", let destination = target() else { return Reply(status: "unavailable") }
        return save(time, to: destination, in: store)
    }

    private func save(_ time: EventTime, to destination: EKCalendar, in store: EKEventStore) -> Reply {
        let event = EKEvent(eventStore: store)
        event.calendar = destination
        event.title = title
        time.apply(to: event)
        if let reminder { event.alarms = [EKAlarm(relativeOffset: Double(-reminder) * 60)] }
        if let rule = repeats?.rule() { event.recurrenceRules = [rule] }
        event.location = location
        event.notes = notes
        do { try store.save(event, span: .thisEvent, commit: true) }
        catch { return Reply(status: "failed") }
        return Reply(status: "added", receipt: agent.flatMap { Receipt.issue(for: event, agent: $0) })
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
