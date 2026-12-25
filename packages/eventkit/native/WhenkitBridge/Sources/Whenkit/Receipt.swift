import CryptoKit
import EventKit
import Security

// Proof that Whenkit added an event, and what it looked like then. The command keeps it.
// The app signs it, so an edited file cannot point an agent at another event.
struct Receipt: Codable, Equatable {
    let agent: String
    let calendar: CalendarKey
    let event: String
    let external: String?
    let title: String
    let start: Int64
    let end: Int64
    var seal: Data?

    private var content: Data? {
        var copy = self
        copy.seal = nil
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return try? encoder.encode(copy)
    }

    static func issue(for event: EKEvent, agent: String, key: () -> SymmetricKey? = key) -> Receipt? {
        guard let id = event.eventIdentifier as String?, let start = event.startDate, let end = event.endDate,
              let calendar = event.calendar else { return nil }
        return Receipt(agent: agent, calendar: calendar.key, event: id, external: event.calendarItemExternalIdentifier,
                       title: event.title ?? "", start: milliseconds(start), end: milliseconds(end)).signed(key: key)
    }

    func signed(key: () -> SymmetricKey? = key) -> Receipt? {
        guard let key = key(), let content else { return nil }
        var copy = self
        copy.seal = Data(HMAC<SHA256>.authenticationCode(for: content, using: key))
        return copy
    }

    func valid(key: () -> SymmetricKey? = key) -> Bool {
        guard let seal, let key = key(), let content else { return false }
        return HMAC<SHA256>.isValidAuthenticationCode(seal, authenticating: content, using: key)
    }

    // A sync can replace the first identifier. The second comes from the calendar server.
    func find(in store: EKEventStore) -> EKEvent? {
        if let found = store.event(withIdentifier: event) { return found }
        guard let external else { return nil }
        let found = store.calendarItems(withExternalIdentifier: external).compactMap { $0 as? EKEvent }
        let ours = found.filter { $0.calendar?.key == calendar }
        // A date that was moved has the same identifier as its series.
        return (ours.contains { !$0.isDetached } ? ours.filter { !$0.isDetached } : ours).min { $0.startDate < $1.startDate }
    }

    // One changed date of a series gets its own identifier with this suffix.
    static func series(_ identifier: String?) -> String? {
        identifier.map { id in id.range(of: "/RID=").map { String(id[..<$0.lowerBound]) } ?? id }
    }

    // Someone else's edit, or guests, means the owner decides.
    func untouched(_ event: EKEvent) -> Bool {
        event.calendar?.key == calendar && (event.title ?? "") == title && !event.hasAttendees
            && event.startDate.map(Self.milliseconds) == start && event.endDate.map(Self.milliseconds) == end
    }

    static func milliseconds(_ date: Date) -> Int64 { Int64((date.timeIntervalSince1970 * 1000).rounded()) }

    // One key per Mac, readable only by this app. See SilentAdding for why it never prompts.
    static func key() -> SymmetricKey? {
        guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess else { return nil }
        let item: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "nl.nkootstra.whenkit.receipts",
                                     kSecAttrAccount: "key"]
        func read() -> SymmetricKey? {
            var found: CFTypeRef?
            let query = item.merging([kSecReturnData: true]) { $1 }
            guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data,
                  data.count == 32 else { return nil }
            return SymmetricKey(data: data)
        }
        if let key = read() { return key }
        let data = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
        let label = "Whenkit: recognizes the events it added"
        SecItemAdd(item.merging([kSecValueData: data, kSecAttrLabel: label]) { $1 } as CFDictionary, nil)
        return read()
    }
}
