import AppKit
import EventKit
import Security

// The owner's permission to add events without asking, for one agent and one calendar.
// The keychain ties it to this signed app. Settings files are open to any agent with a shell.
struct SilentAdding: Codable {
    let agent: String
    let client: String
    let calendar: CalendarKey

    static func item(_ agent: String) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: "nl.nkootstra.whenkit.silent-adding",
         kSecAttrAccount: agent]
    }

    static func allowed(_ agent: String) -> CalendarKey? {
        // macOS offers to unlock an item another program made. Never ask, so a planted one is refused.
        guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess else { return nil }
        var query = item(agent)
        query[kSecReturnData] = true
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data
        else { return nil }
        return try? JSONDecoder().decode(CalendarKey.self, from: data)
    }

    // macOS lets a newer build of the app change an item but not delete it, so empty it first.
    @discardableResult static func remove(_ agent: String) -> Bool {
        SecKeychainSetUserInteractionAllowed(false)
        let query = item(agent) as CFDictionary
        let emptied = SecItemUpdate(query, [kSecValueData: Data()] as CFDictionary)
        let deleted = SecItemDelete(query)
        return [emptied, deleted].contains { $0 == errSecSuccess || $0 == errSecItemNotFound }
    }

    static func store(_ permission: SilentAdding) -> Bool {
        remove(permission.agent)
        guard let data = try? JSONEncoder().encode(permission.calendar) else { return false }
        let values: [CFString: Any] = [kSecValueData: data,
                                       kSecAttrLabel: "Whenkit: \(permission.client) adds events without asking"]
        let query = item(permission.agent)
        if SecItemUpdate(query as CFDictionary, values as CFDictionary) == errSecItemNotFound {
            SecItemAdd(query.merging(values) { $1 } as CFDictionary, nil)
        }
        return allowed(permission.agent) == permission.calendar
    }

    @MainActor func ask(store: EKEventStore, access: () -> String, save: (SilentAdding) -> Bool = store,
                        run: (NSAlert) -> NSApplication.ModalResponse = { $0.runModal() }) -> Reply {
        guard access() == "fullAccess" else { return Reply(status: "denied") }
        guard let target = calendarIndex(store.calendars(for: .event))?[calendar], target.allowsContentModifications
        else { return Reply(status: "unavailable") }
        let alert = NSAlert()
        alert.messageText = "Let \(client) add events without asking?"
        alert.informativeText = """
        It can add events to \(target.source.title) — \(target.title), and change or remove the ones it added. After 10 in an hour, Whenkit asks again.

        It can’t touch your other events or invite people. A website or file it reads could trick it into adding something.
        """
        alert.addButton(withTitle: "Add Without Asking").keyEquivalent = ""
        alert.addButton(withTitle: "Keep Asking").keyEquivalent = "\u{1b}"
        guard run(alert) == .alertFirstButtonReturn else { return Reply(status: "cancelled") }
        return Reply(status: save(self) ? "approved" : "failed")
    }

    static func forget(path: String) -> Reply {
        struct Request: Decodable { let agent: String }
        guard let data = FileManager.default.contents(atPath: path),
              let request = try? JSONDecoder().decode(Request.self, from: data), remove(request.agent)
        else { return Reply(status: "failed") }
        return Reply(status: "removed")
    }

    @MainActor static func answer(path: String) -> Reply {
        guard let data = FileManager.default.contents(atPath: path),
              let request = try? JSONDecoder().decode(SilentAdding.self, from: data)
        else { return Reply(status: "failed") }
        return Suggestion.waiting(path: path) { request.ask(store: EKEventStore(), access: permission) }
    }
}
