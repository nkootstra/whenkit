import AppKit
import EventKit

struct CalendarKey: Hashable, Codable {
    let source: String
    let calendar: String
}

enum ReadFailure: Error { case incomplete, denied }

func readCounts<T>(_ keys: [CalendarKey], from available: [CalendarKey: T],
                   count: (T) throws -> Int) throws -> [Int] {
    guard keys.count == 2, keys[0] != keys[1],
          let first = available[keys[0]], let second = available[keys[1]]
    else { throw ReadFailure.incomplete }
    return try [count(first), count(second)]
}

extension EKCalendar {
    var key: CalendarKey {
        CalendarKey(source: source.sourceIdentifier, calendar: calendarIdentifier)
    }
}

func calendarIndex(_ calendars: [EKCalendar]) -> [CalendarKey: EKCalendar]? {
    var index = [CalendarKey: EKCalendar]()
    for calendar in calendars {
        guard index.updateValue(calendar, forKey: calendar.key) == nil else { return nil }
    }
    return index
}

struct Reply: Encodable {
    let v = 1
    let status: String
    var counts: [Int]? = nil
    var index: Int? = nil
    var grants: [Consent.Choice]? = nil
    var receipt: Receipt? = nil
    var silent: Bool? = nil
    var results: [Saved]? = nil
    // The later parts of a series that was split.
    var parts: [Receipt]? = nil
    // Nothing is left of the event.
    var gone: Bool? = nil
    // The main change is saved, but some dates of the series could not follow.
    var partial: Bool? = nil
    // Takes this change back. Missing if Whenkit cannot.
    var undo: Data? = nil
    // The owner no longer wants to be asked about this calendar.
    var always: Bool? = nil
    // The owner was asked because the agent used up its changes for this hour.
    var limited: Bool? = nil
}

func permission() -> String {
    switch EKEventStore.authorizationStatus(for: .event) {
    case .fullAccess: return "fullAccess"
    case .notDetermined: return "notDetermined"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .writeOnly: return "writeOnly"
    default: return "unavailable"
    }
}

@main
struct Whenkit {
    @MainActor static func main() async throws {
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "reader" {
            try? serveReader(path: CommandLine.arguments[2])
            return
        }
        let reply = await execute()
        FileHandle.standardOutput.write(try JSONEncoder().encode(reply))
    }

    @MainActor static func execute() async -> Reply {
        if CommandLine.arguments.count > 1, !["status", "ask-again"].contains(CommandLine.arguments[1]) {
            // Without this, VoiceOver cannot read the windows. The request path is not a document to open.
            UserDefaults.standard.register(defaults: ["NSTreatUnknownArgumentsAsOpen": "NO"])
            NSApplication.shared.finishLaunching()
        }
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "consent" {
            let url = URL(fileURLWithPath: CommandLine.arguments[2])
            guard let data = try? Data(contentsOf: url),
                  let request = try? JSONDecoder().decode(Consent.self, from: data)
            else { return Reply(status: "cancelled") }
            NSApplication.shared.activate(ignoringOtherApps: true)
            // Close an unanswered window, so it cannot outlive the command that asked.
            let timer = Timer(timeInterval: Consent.patience, repeats: false) { _ in
                MainActor.assumeIsolated { NSApplication.shared.abortModal() }
            }
            RunLoop.main.add(timer, forMode: .common)
            RunLoop.main.add(timer, forMode: .modalPanel)
            defer { timer.invalidate() }
            return request.present()
        }
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "add" {
            return Suggestion.answer(path: CommandLine.arguments[2])
        }
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "change" {
            return Change.answer(path: CommandLine.arguments[2])
        }
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "silent" {
            NSApplication.shared.activate(ignoringOtherApps: true)
            return SilentAdding.answer(path: CommandLine.arguments[2])
        }
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "limit" {
            NSApplication.shared.activate(ignoringOtherApps: true)
            return Budget.answer(path: CommandLine.arguments[2])
        }
        if CommandLine.arguments.count == 3, CommandLine.arguments[1] == "ask-again" {
            return SilentAdding.forget(path: CommandLine.arguments[2])
        }
        let mode = CommandLine.arguments.last
        guard mode == "auth" || mode == "probe" else { return Reply(status: permission()) }
        NSApplication.shared.activate(ignoringOtherApps: true)
        let store = EKEventStore()
        if mode == "auth" {
            return await authorize(status: permission, confirm: { confirmAccess() }) {
                _ = try await store.requestFullAccessToEvents()
            }
        }
        return probe(store: store, authorization: permission, select: select)
    }

    @MainActor static func authorize(status: () -> String, confirm: () -> Bool,
                                     request: () async throws -> Void) async -> Reply {
        let current = status()
        guard current == "notDetermined" || current == "writeOnly" else { return Reply(status: current) }
        guard confirm() else { return Reply(status: "cancelled") }
        do { try await request() }
        catch { return Reply(status: "unavailable") }
        return Reply(status: status())
    }

    @MainActor static func confirmAccess(_ run: (NSAlert) -> NSApplication.ModalResponse = { $0.runModal() }) -> Bool {
        let alert = NSAlert()
        alert.messageText = "Allow Whenkit to read calendars?"
        alert.informativeText = "macOS only offers full access. Next, you choose which calendars to share and how much of them. Whenkit adds or changes events only with your approval."
        alert.addButton(withTitle: "Continue")
        alert.addButton(withTitle: "Cancel")
        return run(alert) == .alertFirstButtonReturn
    }

    @MainActor static func probe(store: EKEventStore, authorization: () -> String,
                                 select: ([EKCalendar]) -> [CalendarKey]?,
                                 clock: Calendar = .current, now: () -> Date = Date.init) -> Reply {
        let access = authorization()
        guard access == "fullAccess" else { return Reply(status: access) }
        let calendars = store.calendars(for: .event)
        guard calendars.count >= 2 else { return Reply(status: "incomplete") }
        guard let keys = select(calendars) else { return Reply(status: "cancelled") }

        guard let tomorrow = clock.date(byAdding: .day, value: 1, to: now()),
              let day = clock.dateInterval(of: .day, for: tomorrow)
        else { return Reply(status: "unavailable") }

        guard authorization() == "fullAccess" else { return Reply(status: "denied") }
        guard let available = calendarIndex(store.calendars(for: .event)) else {
            return Reply(status: "incomplete")
        }
        do {
            let counts = try readCounts(keys, from: available) { calendar in
                guard authorization() == "fullAccess" else { throw ReadFailure.denied }
                let predicate = store.predicateForEvents(withStart: day.start, end: day.end, calendars: [calendar])
                return store.events(matching: predicate).count
            }
            guard authorization() == "fullAccess" else { return Reply(status: "denied") }
            guard keys.allSatisfy({ store.calendar(withIdentifier: $0.calendar)?.key == $0 })
            else { return Reply(status: "incomplete") }
            guard authorization() == "fullAccess" else { return Reply(status: "denied") }
            return Reply(status: "fullAccess", counts: counts)
        } catch ReadFailure.denied { return Reply(status: "denied") }
        catch { return Reply(status: "incomplete") }
    }

    @MainActor static func select(_ calendars: [EKCalendar]) -> [CalendarKey]? {
        let alert = NSAlert()
        alert.messageText = "Count tomorrow’s events"
        alert.informativeText = "Choose two different calendars. Only the two counts go to the CLI."
        let box = NSStackView()
        box.orientation = .vertical
        let menus = [NSPopUpButton(), NSPopUpButton()]
        for menu in menus {
            menu.addItem(withTitle: "Select a calendar")
            for (index, calendar) in calendars.enumerated() {
                menu.addItem(withTitle: "\(index + 1). \(calendar.source.title) — \(calendar.title)")
            }
            box.addArrangedSubview(menu)
            menu.widthAnchor.constraint(equalToConstant: 390).isActive = true
        }
        box.frame.size = box.fittingSize
        alert.accessoryView = box
        alert.addButton(withTitle: "Count events")
        alert.addButton(withTitle: "Cancel")
        guard alert.runModal() == .alertFirstButtonReturn else { return nil }
        return menus.compactMap { menu in
            let index = menu.indexOfSelectedItem
            return index > 0 ? calendars[index - 1].key : nil
        }
    }
}
