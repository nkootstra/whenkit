import AppKit
import EventKit

// The owner's permission to add events without asking, for one agent and one calendar.
struct SilentAdding: Codable {
    let agent: String
    let client: String
    let calendar: CalendarKey

    private static let vault = Vault(service: "silent-adding")
    static func allowed(_ agent: String) -> CalendarKey? { vault.read(agent) }
    static func store(_ permission: SilentAdding) -> Bool {
        vault.write(permission.calendar, permission.agent, label: "\(permission.client) adds events without asking")
    }

    @MainActor func ask(store: EKEventStore, access: () -> String, save: (SilentAdding) -> Bool = store,
                        run: (NSAlert) -> NSApplication.ModalResponse = { $0.runModal() }) -> Reply {
        guard access() == "fullAccess" else { return Reply(status: "denied") }
        guard let target = calendarIndex(store.calendars(for: .event))?[calendar], target.allowsContentModifications
        else { return Reply(status: "unavailable") }
        let alert = NSAlert()
        alert.messageText = "Let \(client) add events without asking?"
        alert.informativeText = """
        It can add events to \(target.source.title) — \(target.title), and change or remove the ones it added. \(Budget.text(agent))

        This does not cover your other events, and it can’t invite people. A website or file it reads could trick it into adding something.
        """
        alert.addButton(withTitle: "Add Without Asking").keyEquivalent = ""
        alert.addButton(withTitle: "Keep Asking").keyEquivalent = "\u{1b}"
        guard run(alert) == .alertFirstButtonReturn else { return Reply(status: "cancelled") }
        return Reply(status: save(self) ? "approved" : "failed")
    }

    // Without a list of calendars, this ends adding without asking.
    static func forget(path: String) -> Reply {
        struct Request: Decodable {
            let agent: String
            var changing: [CalendarKey]?
            var everything: Bool?
        }
        guard let data = FileManager.default.contents(atPath: path),
              let request = try? JSONDecoder().decode(Request.self, from: data) else { return Reply(status: "failed") }
        let done: Bool
        if request.everything == true {
            let ended = [vault.remove(request.agent), SilentChanging.forget(request.agent, nil)]
            Budget.remove(request.agent)
            done = !ended.contains(false)
        } else if let calendars = request.changing { done = SilentChanging.forget(request.agent, calendars) }
        else { done = vault.remove(request.agent) }
        return Reply(status: done ? "removed" : "failed")
    }

    @MainActor static func answer(path: String) -> Reply {
        guard let data = FileManager.default.contents(atPath: path),
              let request = try? JSONDecoder().decode(SilentAdding.self, from: data)
        else { return Reply(status: "failed") }
        return Suggestion.waiting(path: path) { request.ask(store: EKEventStore(), access: permission) }
    }
}

// The owner's permission to change their own events without asking. Separate, because the approval
// above promised to leave those alone.
enum SilentChanging {
    private static let vault = Vault(service: "silent-changing")
    static func allowed(_ agent: String) -> [CalendarKey] { vault.read(agent) ?? [] }
    static func allow(_ agent: String, _ client: String, _ calendar: CalendarKey) -> Bool {
        let others = allowed(agent).filter { $0 != calendar }
        return vault.write(others + [calendar], agent, label: "\(client) changes your events without asking")
    }
    static func forget(_ agent: String, _ calendars: [CalendarKey]?) -> Bool {
        let left = calendars.map { gone in allowed(agent).filter { !gone.contains($0) } } ?? []
        return left.isEmpty ? vault.remove(agent) : vault.write(left, agent, label: "changes your events without asking")
    }
}
