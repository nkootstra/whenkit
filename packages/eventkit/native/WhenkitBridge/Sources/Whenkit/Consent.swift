import AppKit

struct Consent: Decodable {
    enum Access: String, Codable {
        case discover, busy, titles, locations, everything

        var title: String {
            switch self {
            case .discover: "Name only"
            case .busy: "Busy times"
            case .titles: "Titles"
            case .locations: "Locations"
            case .everything: "Everything"
            }
        }

        // Shows the difference between levels better than a definition does.
        var example: String {
            switch self {
            case .discover: ""
            case .busy: "13:30–14:15 Busy"
            case .titles: "Home · 13:30–14:15 Dentist"
            case .locations: "Home · 13:30–14:15 Dentist, 12 Main Street"
            case .everything: "Home · Dentist, 12 Main Street, guests, private notes"
            }
        }
    }

    static let patience: TimeInterval = 600
    static let discovery = "Calendar name and account only. No events or ongoing access."

    let name: String
    let alias: String
    let access: Access
    let calendars: [String]
    // How the list shows each calendar: its account as a heading and its own name.
    struct Row: Decodable { let group: String, name: String, color: String? }
    var rows: [Row]? = nil
    var client: String? = nil
    // A warning about calendars that are probably not connected.
    var note: String? = nil
    // Present when changing an existing agent. One entry per calendar, null for Off.
    var current: [Access?]? = nil

    struct Choice: Encodable, Equatable {
        let index: Int
        let access: Access
    }

    static let levels: [Access] = [.busy, .titles, .locations, .everything]

    func reply(selection: Int, approved: Bool) -> Reply {
        guard approved, calendars.indices.contains(selection) else {
            return Reply(status: "cancelled")
        }
        return Reply(status: "approved", index: selection)
    }

    // Each entry is a position in the access menu. Zero is Off.
    func reply(levels chosen: [Int], approved: Bool) -> Reply {
        let grants = zip(calendars.indices, chosen).compactMap { index, level in
            Self.levels.indices.contains(level - 1) ? Choice(index: index, access: Self.levels[level - 1]) : nil
        }
        guard approved, chosen.count == calendars.count, !grants.isEmpty else {
            return Reply(status: "cancelled")
        }
        return Reply(status: "approved", grants: grants)
    }

    @MainActor func present(_ run: (NSAlert) -> NSApplication.ModalResponse = { $0.runModal() }) -> Reply {
        access == .discover ? presentDiscovery(run) : presentAccess(run)
    }

    @MainActor private func presentDiscovery(_ run: (NSAlert) -> NSApplication.ModalResponse) -> Reply {
        let alert = NSAlert()
        alert.messageText = "Share a calendar name?"
        alert.informativeText = Self.discovery
        let menu = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 400, height: 28))
        menu.addItem(withTitle: "Choose a calendar")
        for (index, label) in calendars.enumerated() {
            menu.addItem(withTitle: "\(index + 1). \(label)")
        }
        if calendars.count == 1 { menu.selectItem(at: 1) }
        alert.accessoryView = menu
        alert.addButton(withTitle: "Deny")
        alert.addButton(withTitle: "Share Name")
        let approved = run(alert) == .alertSecondButtonReturn
        return reply(selection: menu.indexOfSelectedItem - 1, approved: approved)
    }

    // The profile name comes from the caller, so quote it. A client is where Whenkit adds itself.
    private var requester: String { client ?? "“\(name)”" }
    private var footnote: String {
        client.map { "Whenkit will be added to \($0)." } ?? "Whenkit can’t verify who is asking."
    }

    // The button says how much it shares, so nobody approves more than they meant to.
    static func allow(_ count: Int, all: Bool = false) -> String {
        count == 1 ? "Allow 1 Calendar" : "Allow \(all ? "All " : "")\(count) Calendars"
    }

    // Everything can expose guests and private notes, so it has no one-click answer.
    var question: (title: String, scope: String)? {
        let source = calendars.count == 1 ? "from \(calendars[0])" : "from all \(calendars.count) calendars"
        switch access {
        case .busy:
            return ("Let \(requester) see when you’re busy, so it can find free time?", "Shares busy times \(source). No titles or details.")
        case .titles:
            return ("Let \(requester) see your event titles, so it can answer questions about your day?", "Shares calendar names, titles and times \(source). No locations, guests or notes.")
        case .locations:
            return ("Let \(requester) see your events and locations, so it can plan around them?", "Shares calendar names, titles, times and locations \(source). No guests or notes.")
        case .everything, .discover:
            return nil
        }
    }

    @MainActor private func presentAccess(_ run: (NSAlert) -> NSApplication.ModalResponse) -> Reply {
        guard !calendars.isEmpty else { return Reply(status: "cancelled") }
        guard current == nil, let question, let level = Self.levels.firstIndex(of: access) else { return presentList(run) }
        let alert = NSAlert()
        alert.messageText = question.title
        alert.informativeText = [question.scope, note, footnote].compactMap { $0 }.joined(separator: "\n\n")
        // Return must not grant access by accident.
        alert.addButton(withTitle: Self.allow(calendars.count, all: true)).keyEquivalent = ""
        alert.addButton(withTitle: "Choose Calendars…")
        alert.addButton(withTitle: "Don’t Allow").keyEquivalent = "\u{1b}"
        switch run(alert) {
        case .alertFirstButtonReturn: return reply(levels: calendars.map { _ in level + 1 }, approved: true)
        case .alertSecondButtonReturn: return presentList(run, asked: true)
        default: return Reply(status: "cancelled")
        }
    }

    @MainActor private func presentList(_ run: (NSAlert) -> NSApplication.ModalResponse, asked: Bool = false) -> Reply {
        let alert = NSAlert()
        alert.messageText = "Which calendars can \(requester) see?"
        // The question already said where Whenkit will be added.
        alert.informativeText = current != nil || (asked && client != nil) ? "" : footnote
        let level = Self.levels.firstIndex(of: access) ?? 0
        let start = current.map { $0.map { $0.flatMap(Self.levels.firstIndex).map { $0 + 1 } ?? 0 } }
            // Start from what Allow would have shared. Without that question, start empty.
            ?? calendars.map { _ in asked ? level + 1 : 0 }
        let picker = CalendarPicker(calendars, rows: rows, levels: start, level: level)
        alert.accessoryView = picker
        let confirm = alert.addButton(withTitle: current == nil ? Self.allow(start.filter { $0 > 0 }.count) : "Save")
        confirm.keyEquivalent = ""
        alert.addButton(withTitle: current == nil ? "Don’t Allow" : "Cancel").keyEquivalent = "\u{1b}"
        picker.changed = { count in
            confirm.isEnabled = count > 0
            guard current == nil else { return }
            confirm.title = Self.allow(count)
            alert.layout()
        }
        confirm.isEnabled = start.contains { $0 > 0 }
        let approved = run(alert) == .alertFirstButtonReturn
        return reply(levels: picker.levels, approved: approved)
    }
}
