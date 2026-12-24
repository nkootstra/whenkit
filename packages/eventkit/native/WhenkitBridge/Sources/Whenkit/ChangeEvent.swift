import AppKit
import CryptoKit
import EventKit

// A change to an event Whenkit added, or its removal. Works only with a receipt this app signed.
struct Change: Decodable {
    enum Action: String, Decodable { case change, remove, check }

    let action: Action
    let receipt: Receipt
    // Missing when the owner removes an event in the terminal.
    var client: String?
    var agent: String?
    var silent: Bool?
    var title: String?
    var start: Int64?
    var end: Int64?
    var days: [String]?
    var location: String?
    var notes: String?
    var reminder: Int?

    @MainActor func run(store: EKEventStore, access: () -> String, wanted: () -> Bool = { true },
                        allowed: (String) -> CalendarKey? = SilentAdding.allowed,
                        key: () -> SymmetricKey? = Receipt.key,
                        ask: (NSAlert) -> NSApplication.ModalResponse = { $0.runModal() }) -> Reply {
        guard access() == "fullAccess" else { return Reply(status: "denied") }
        guard receipt.valid(key: key), agent == nil || agent == receipt.agent else { return Reply(status: "unknown") }
        guard let event = receipt.find(in: store) else { return Reply(status: "missing") }
        if action == .check { return Reply(status: "present") }
        guard event.calendar?.allowsContentModifications == true else { return Reply(status: "unavailable") }
        let time = EventTime(start: start, end: end, days: days)
        if start != nil || end != nil || days != nil {
            guard time != nil, !event.hasRecurrenceRules else { return Reply(status: "failed") }
        }
        let untouched = receipt.untouched(event)
        if silent == true, untouched, let agent, allowed(agent) == receipt.calendar {
            guard wanted() else { return Reply(status: "cancelled") }
            var reply = save(event, time, in: store, key: key)
            reply.silent = true
            return reply
        }
        NSApplication.shared.activate(ignoringOtherApps: true)
        let shown = Receipt.issue(for: event, agent: receipt.agent, key: key)
        guard ask(alert(for: event, time, untouched: untouched, in: store)) == .alertFirstButtonReturn, wanted()
        else { return Reply(status: "cancelled") }
        // Save only what the window showed.
        guard access() == "fullAccess", let event = receipt.find(in: store),
              Receipt.issue(for: event, agent: receipt.agent, key: key) == shown
        else { return Reply(status: "failed") }
        return save(event, time, in: store, key: key)
    }

    @MainActor private func alert(for event: EKEvent, _ time: EventTime?, untouched: Bool, in store: EKEventStore) -> NSAlert {
        let removing = action == .remove
        let now = event.startDate.flatMap { start in event.endDate.map { end in EventTime(from: start, to: end, allDay: event.isAllDay).text() } }
        let alert = NSAlert()
        alert.messageText = "\(removing ? "Remove" : "Change") “\(event.title ?? "Untitled event")”?"
        var lines = [String]()
        if let time {
            lines.append(["From " + (now ?? "an unknown time"), "To " + time.text()].joined(separator: "\n"))
            if let overlaps = Suggestion.summary(time.overlaps(in: store, except: event.eventIdentifier)) { lines.append(overlaps) }
        } else if let now { lines.append(now) }
        let fields = removing ? [] : [title.map { "New title: \($0)" }, location.map { "New location: \($0)" },
                                      notes.map { "New notes: \($0)" }, reminder.map(reminderText)].compactMap { $0 }
        if !fields.isEmpty { lines.append(fields.joined(separator: "\n")) }
        if event.hasRecurrenceRules { lines.append("This applies to every repeat, including past ones.") }
        if event.hasAttendees { lines.append("This event has guests. They may get a message about it.") }
        else if !untouched { lines.append("This event was edited after Whenkit added it.") }
        let place = event.calendar.map { "\($0.source.title) — \($0.title)" } ?? "your calendar"
        lines.append(client.map { "Requested by \($0). In \(place)." } ?? "In \(place).")
        alert.informativeText = lines.joined(separator: "\n\n")
        alert.addButton(withTitle: removing ? "Remove Event" : "Change Event").keyEquivalent = ""
        alert.addButton(withTitle: "Keep As Is").keyEquivalent = "\u{1b}"
        return alert
    }

    private func save(_ event: EKEvent, _ time: EventTime?, in store: EKEventStore, key: () -> SymmetricKey?) -> Reply {
        let span: EKSpan = event.hasRecurrenceRules ? .futureEvents : .thisEvent
        do {
            if action == .remove {
                try store.remove(event, span: span, commit: true)
                return Reply(status: "removed")
            }
            if let title { event.title = title }
            if let location { event.location = location }
            if let notes { event.notes = notes }
            if let reminder { event.alarms = [EKAlarm(relativeOffset: Double(-reminder) * 60)] }
            time?.apply(to: event)
            try store.save(event, span: span, commit: true)
        } catch { return Reply(status: "failed") }
        return Reply(status: "changed", receipt: Receipt.issue(for: event, agent: receipt.agent, key: key))
    }

    @MainActor static func answer(path: String) -> Reply {
        guard let data = FileManager.default.contents(atPath: path),
              let change = try? JSONDecoder().decode(Change.self, from: data)
        else { return Reply(status: "failed") }
        return Suggestion.waiting(path: path) {
            change.run(store: EKEventStore(), access: permission, wanted: { FileManager.default.fileExists(atPath: path) })
        }
    }
}
