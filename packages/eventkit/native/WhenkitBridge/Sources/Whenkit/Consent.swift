import AppKit

struct Consent: Decodable {
    enum Access: String, Decodable {
        case discover, busy, agenda, travel, details

        var details: String {
            switch self {
            case .discover: "Calendar name and account only. No events or ongoing access."
            case .busy: "Busy times only. No titles or locations."
            case .agenda: "Event titles and times. No locations."
            case .travel: "Event titles, times, locations and coordinates."
            case .details: "Times, titles, locations, coordinates, organizer, invitees, email addresses, RSVP status, meeting links, event URLs and notes. Notes and links may contain private information."
            }
        }
    }

    let name: String
    let alias: String
    let access: Access
    let calendars: [String]

    func reply(selection: Int, approved: Bool) -> Reply {
        guard approved, calendars.indices.contains(selection) else {
            return Reply(status: "cancelled")
        }
        return Reply(status: "approved", index: selection)
    }

    @MainActor func present() -> Reply {
        NSApplication.shared.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = access == .discover ? "Share a calendar name?" : "Allow read-only calendar access?"
        let identity = access == .discover ? "" : "Requested profile: \(name)\nVisible alias: \(alias)\n\n"
        let persistence = access == .discover ? "" : "\n\nWhenkit will save a local credential until revoked. The caller chooses the profile name. Its identity is not verified."
        alert.informativeText = identity + access.details + persistence
        let menu = NSPopUpButton(frame: NSRect(x: 0, y: 0, width: 400, height: 28))
        menu.addItem(withTitle: "Choose a calendar")
        for (index, label) in calendars.enumerated() {
            menu.addItem(withTitle: "\(index + 1). \(label)")
        }
        if calendars.count == 1 { menu.selectItem(at: 1) }
        alert.accessoryView = menu
        alert.addButton(withTitle: "Deny")
        alert.addButton(withTitle: access == .discover ? "Share Name" : "Allow Access")
        let approved = alert.runModal() == .alertSecondButtonReturn
        return reply(selection: menu.indexOfSelectedItem - 1, approved: approved)
    }
}
