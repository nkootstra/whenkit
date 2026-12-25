import AppKit
import CryptoKit
import EventKit

// A change to an event, or its removal. An event Whenkit added comes with a receipt this app signed.
// The owner's own events can only be changed, and have their own permission.
struct Change: Decodable {
    enum Action: String, Decodable { case change, remove, check, undo }

    let action: Action
    var receipt: Receipt!
    var own: Own?
    // Takes back an earlier change instead.
    var undo: Data?
    // Changing a series from some date on splits it. These are the parts after the first.
    var parts: [Receipt]?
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
    var repeats: Repeat?
    // One date of a repeating event, as the owner's calendar shows it. With later, every date after it too.
    var date: String?
    var later: Bool?

    private var moves: Bool { start != nil || end != nil || days != nil }

    // Without a way to show a window, the caller learns that it has to open one.
    @MainActor func run(store: EKEventStore, access: () -> String, wanted: () -> Bool = { true },
                        allowed: (String) -> CalendarKey? = SilentAdding.allowed,
                        changing: (String) -> [CalendarKey] = SilentChanging.allowed,
                        always: (String, String, CalendarKey) -> Bool = SilentChanging.allow,
                        spend: (String, Int) -> Bool = Budget.spend,
                        key: () -> SymmetricKey? = Receipt.key,
                        ask: ((NSAlert) -> NSApplication.ModalResponse)? = { $0.runModal() }) -> Reply {
        guard access() == "fullAccess" else { return Reply(status: "denied") }
        if action == .undo {
            guard let undo = undo.flatMap({ Undo.open($0, key: key) }) else { return Reply(status: "unknown") }
            return undo.run(agent: agent, client: client, silent: silent == true, store: store, access: access, wanted: wanted,
                            allowed: { undo.added ? allowed($0) == undo.calendar : changing($0).contains(undo.calendar) },
                            spend: spend, key: key, ask: ask)
        }
        if own != nil {
            // A receipt that came along would skip the checks below.
            guard receipt == nil, parts == nil, action == .change, let agent else { return Reply(status: "failed") }
            let (found, status) = located(agent, in: store, key: key)
            guard let found else { return Reply(status: status) }
            return found.change(store: store, access: access, wanted: wanted, allowed: allowed, changing: changing, always: always,
                                spend: spend, key: key, ask: ask)
        }
        guard receipt != nil else { return Reply(status: "failed") }
        return change(store: store, access: access, wanted: wanted, allowed: allowed, changing: changing, always: always,
                      spend: spend, key: key, ask: ask)
    }

    @MainActor private func change(store: EKEventStore, access: () -> String, wanted: () -> Bool,
                                   allowed: (String) -> CalendarKey?, changing: (String) -> [CalendarKey],
                                   always: (String, String, CalendarKey) -> Bool, spend: (String, Int) -> Bool,
                                   key: () -> SymmetricKey?,
                                   ask: ((NSAlert) -> NSApplication.ModalResponse)?) -> Reply {
        guard receipts.allSatisfy({ $0.valid(key: key) && $0.agent == receipt.agent && $0.calendar == receipt.calendar }),
              agent == nil || agent == receipt.agent else { return Reply(status: "unknown") }
        func find() -> [EKEvent] { receipts.compactMap { $0.find(in: store) } }
        let series = find()
        guard !series.isEmpty else { return Reply(status: "missing") }
        if action == .check { return Reply(status: "present") }
        guard series.allSatisfy({ $0.calendar?.allowsContentModifications == true }) else { return Reply(status: "unavailable") }
        guard let event = target(series, in: store) else { return Reply(status: "no_date") }
        let time = EventTime(start: start, end: end, days: days)
        guard (time != nil) == moves else { return Reply(status: "failed") }
        // Two parts can have different times, so one new time cannot fit both.
        guard single || !(moves || repeats != nil) || others(than: event, in: series).isEmpty else { return Reply(status: "split") }
        guard plan(event, time, in: store) != nil else { return Reply(status: "failed") }
        // One date can differ from the rest of its series only because someone changed it.
        let untouched = receipts.allSatisfy { receipt in receipt.find(in: store).map(receipt.untouched) ?? true }
            && (date == nil || (!event.isDetached && !event.hasAttendees && series.contains { $0.title == event.title }))
        let reversible = reversible(event)
        let trusted = agent.map { agent in
            // Nobody asked the owner, so it must be possible to take it back.
            own == nil ? untouched && allowed(agent) == receipt.calendar : reversible && !event.hasAttendees && changing(agent).contains(receipt.calendar)
        } ?? false
        var limited: Bool?
        if silent == true, trusted, let agent {
            if spend(agent, 1) {
                guard wanted() else { return Reply(status: "cancelled") }
                var reply = save(event, time, series, counted: true, in: store, key: key)
                reply.silent = true
                return reply
            }
            limited = true
        }
        guard let ask else { return Reply(status: "ask") }
        NSApplication.shared.activate(ignoringOtherApps: true)
        let (shown, print) = (Receipt.issue(for: event, agent: receipt.agent, key: key), Own.print(event))
        let offer = own != nil && reversible && !trusted
        let answer = ask(alert(for: event, time, untouched: untouched, reversible: reversible, offer: offer,
                               limited: limited == true, in: store))
        let forever = offer && answer == .alertSecondButtonReturn
        guard answer == .alertFirstButtonReturn || forever, wanted() else { return Reply(status: "cancelled") }
        // Save only what the window showed.
        guard access() == "fullAccess", case let series = find(), let event = target(series, in: store),
              Receipt.issue(for: event, agent: receipt.agent, key: key) == shown, Own.print(event) == print
        else { return Reply(status: "failed") }
        var reply = save(event, time, series, counted: false, in: store, key: key)
        reply.limited = limited
        if forever, reply.status == "changed", let agent, always(agent, client ?? "An agent", receipt.calendar) { reply.always = true }
        return reply
    }

    // The same request for the event the agent meant, with a receipt that never leaves the app.
    private func located(_ agent: String, in store: EKEventStore, key: () -> SymmetricKey?) -> (Change?, String) {
        guard let own, date == nil else { return (nil, "failed") }
        guard let event = own.find(in: store) else { return (nil, "stale") }
        guard !event.hasAttendees else { return (nil, "guests") }
        let repeats = event.hasRecurrenceRules || event.isDetached
        guard repeats || later != true else { return (nil, "no_date") }
        // A date that was changed on its own no longer leads to the later ones.
        guard later != true || !event.isDetached else { return (nil, "detached") }
        let first = repeats ? Receipt.series(event.eventIdentifier).flatMap(store.event(withIdentifier:)) : event
        guard let first, let start = event.startDate, let receipt = Receipt.issue(for: first, agent: agent, key: key)
        else { return (nil, "missing") }
        var found = self
        found.receipt = receipt
        if repeats { found.date = EventTime.text(day: start) }
        return (found, "")
    }

    // A change to a series can split it, and EventKit cannot join the parts again.
    private func reversible(_ event: EKEvent) -> Bool {
        action == .change && later != true && (single || !event.hasRecurrenceRules) && repeats == nil && Look(event)?.alarms != nil
    }

    private var receipts: [Receipt] { [receipt] + (parts ?? []) }
    private var single: Bool { date != nil && later != true }

    // The parts of a series that this change also covers.
    private func others(than event: EKEvent, in series: [EKEvent]) -> [EKEvent] {
        let id = Receipt.series(event.eventIdentifier)
        return single ? [] : series.filter { part in
            guard Receipt.series(part.eventIdentifier) != id else { return false }
            guard date != nil, let from = event.startDate, let start = part.startDate else { return true }
            return start > from
        }
    }

    // The series itself, or the one repeat that is on the given day now.
    private func target(_ series: [EKEvent], in store: EKEventStore) -> EKEvent? {
        guard let date else { return later == true ? nil : series.first }
        guard series.contains(where: \.hasRecurrenceRules), let calendar = series[0].calendar, let day = EventTime.day(date),
              let next = Calendar.current.date(byAdding: .day, value: 1, to: day) else { return nil }
        let ids = Set(series.map { Receipt.series($0.eventIdentifier) })
        let found = store.events(matching: store.predicateForEvents(withStart: day, end: next, calendars: [calendar])).filter {
            guard let start = $0.startDate else { return false }
            return ids.contains(Receipt.series($0.eventIdentifier)) && start >= day && start < next
        }
        return found.count == 1 ? found[0] : nil
    }

    // The rule after this change, or nil if the change does not fit the event.
    private func plan(_ event: EKEvent, _ time: EventTime?, in store: EKEventStore) -> [EKRecurrenceRule]? {
        let rules = event.recurrenceRules ?? []
        if let repeats {
            guard !single, action == .change, let rule = repeats.rule(in: event.timeZone) else { return nil }
            return [rule]
        }
        guard let time, !single, let start = event.startDate, let days = rules.first?.daysOfTheWeek, !days.isEmpty
        else { return rules }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = event.timeZone ?? .current
        let (old, new) = (calendar.component(.weekday, from: start), calendar.component(.weekday, from: time.from))
        if old == new { return rules }
        // A lesson on Tuesdays can move to Wednesdays. With more days, or the last Friday of a month,
        // nobody can tell which one moves.
        guard rules.count == 1, let rule = rules.first, rule.frequency == .weekly, days.count == 1,
              let day = EKWeekday(rawValue: new) else { return nil }
        // The last lesson moves along, so their number stays the same.
        let shift = calendar.dateComponents([.day], from: calendar.startOfDay(for: start), to: calendar.startOfDay(for: time.from)).day ?? 0
        func later(_ date: Date) -> EKRecurrenceEnd? { calendar.date(byAdding: .day, value: shift, to: date).map { EKRecurrenceEnd(end: $0) } }
        var end = rule.recurrenceEnd
        if let date = end?.endDate { end = later(date) }
        // Counting on from the middle of a series would drop one, so end on the last date instead.
        else if end != nil, date != nil, let last = dates(of: event, from: start, in: store).last?.event.endDate {
            end = later(calendar.startOfDay(for: last).addingTimeInterval(86399))
        }
        return [EKRecurrenceRule(recurrenceWith: .weekly, interval: rule.interval, daysOfTheWeek: [EKRecurrenceDayOfWeek(day)],
                                 daysOfTheMonth: nil, monthsOfTheYear: nil, weeksOfTheYear: nil, daysOfTheYear: nil,
                                 setPositions: nil, end: end)]
    }

    private var scope: String? {
        guard let date, let day = EventTime.day(date) else {
            return "This applies to every repeat, including past ones."
        }
        let text = day.formatted(Date.FormatStyle(date: .long, time: .omitted))
        return later == true ? "This applies to \(text) and every later date." : "Only \(text). The other dates stay."
    }

    @MainActor private func alert(for event: EKEvent, _ time: EventTime?, untouched: Bool, reversible: Bool, offer: Bool, limited: Bool,
                                  in store: EKEventStore) -> NSAlert {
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
                                      notes.map { "New notes: \($0)" }, reminder.map(reminderText),
                                      repeats?.text()].compactMap { $0 }
        if !fields.isEmpty { lines.append(fields.joined(separator: "\n")) }
        if event.hasRecurrenceRules || date != nil, let scope { lines.append(scope) }
        if event.hasAttendees { lines.append("This event has guests. They may get a message about it.") }
        else if own != nil { if !reversible { lines.append("Whenkit can’t undo this.") } }
        else if date != nil, event.isDetached { lines.append("This date was changed before.") }
        else if !untouched { lines.append("This event was edited after Whenkit added it.") }
        let place = event.calendar.map { "\($0.source.title) — \($0.title)" } ?? "your calendar"
        lines.append(client.map { "Requested by \($0). In \(place)." } ?? "In \(place).")
        if limited { lines.append(Suggestion.limitNote) }
        if offer, let agent {
            lines.append("With Always Allow, it can change any event without guests in this calendar. " + Budget.text(agent)
                + " A website or file it reads could trick it. You can undo each change.")
        }
        alert.informativeText = lines.joined(separator: "\n\n")
        let button = date == nil ? "Event" : later == true ? "These Dates" : "This Date"
        alert.addButton(withTitle: (removing ? "Remove " : "Change ") + button).keyEquivalent = ""
        if offer { alert.addButton(withTitle: "Always Allow").keyEquivalent = "" }
        alert.addButton(withTitle: "Keep As Is").keyEquivalent = "\u{1b}"
        return alert
    }

    private func save(_ event: EKEvent, _ time: EventTime?, _ series: [EKEvent], counted: Bool, in store: EKEventStore,
                      key: () -> SymmetricKey?) -> Reply {
        guard let rules = plan(event, time, in: store) else { return Reply(status: "failed") }
        // Apple Calendar changes linked parts along with the first one, but other calendar services do not.
        let parts = others(than: event, in: series).compactMap { Receipt.issue(for: $0, agent: receipt.agent, key: key) }
        let (from, old) = (single || !event.hasRecurrenceRules ? nil : event.startDate, event.title)
        let before = reversible(event) ? Look(event) : nil
        let skipped = skips(event, time, rules, in: store)
        do { try apply(to: event, time, rules, in: store) } catch {
            store.reset()
            return Reply(status: "failed")
        }
        let undo = before.flatMap { before in
            Look(event).flatMap { after in
                (event.eventIdentifier as String?).flatMap {
                    Undo(agent: receipt.agent, calendar: receipt.calendar, event: $0, external: event.calendarItemExternalIdentifier,
                         repeats: single, added: own == nil, counted: counted, before: before, after: after).sealed(key: key)
                }
            }
        }
        // The first date can be the one that changed, and that is what a receipt describes.
        var left = receipts
        if action == .change, let new = Receipt.issue(for: event, agent: receipt.agent, key: key), !event.isDetached { left.append(new) }
        // EventKit shows the new dates only after saving, so what follows cannot be part of the same save.
        // If it fails, the change still happened, and without these receipts nobody could undo it.
        var partial: Bool?
        do {
            try skipped(event)
            for part in parts { if let part = part.find(in: store) { try apply(to: part, nil, nil, in: store) } }
            // A date that was moved before can stay behind on its own when the series is split.
            if let from { for left in rest(of: event, after: from, in: store) where action == .remove || left.title == old { try edit(left, in: store) } }
        } catch {
            store.reset()
            partial = true
        }
        // With a receipt, an agent could remove the owner's own event.
        if own != nil { return Reply(status: "changed", partial: partial, undo: undo) }
        var seen = Set<String?>()
        let issued = left.compactMap { $0.find(in: store) }.filter { seen.insert(Receipt.series($0.eventIdentifier)).inserted }
            .compactMap { Receipt.issue(for: $0, agent: receipt.agent, key: key) }
        return Reply(status: action == .remove ? "removed" : "changed", receipt: issued.first,
                     parts: issued.count > 1 ? Array(issued.dropFirst()) : nil, gone: issued.isEmpty ? true : nil, partial: partial, undo: undo)
    }

    private func rest(of event: EKEvent, after start: Date, in store: EKEventStore) -> [EKEvent] {
        let ids = Set(receipts.map { Receipt.series($0.event) } + [Receipt.series(event.eventIdentifier)])
        guard let calendar = calendarIndex(store.calendars(for: .event))?[receipt.calendar],
              let end = Calendar.current.date(byAdding: .year, value: 3, to: start) else { return [] }
        return store.events(matching: store.predicateForEvents(withStart: start, end: end, calendars: [calendar])).filter {
            ids.contains(Receipt.series($0.eventIdentifier))
        }
    }

    // Each date of a series with the day it was planned for, also if it moved.
    private func dates(of series: EKEvent, from: Date, in store: EKEventStore) -> [(event: EKEvent, day: Date)] {
        var clock = Calendar(identifier: .gregorian)
        clock.timeZone = series.timeZone ?? .current
        let id = Receipt.series(series.eventIdentifier)
        // EventKit looks at most four years ahead.
        guard let end = clock.date(byAdding: .year, value: 3, to: from) else { return [] }
        let predicate = store.predicateForEvents(withStart: from, end: end, calendars: series.calendar.map { [$0] })
        return store.events(matching: predicate).filter { Receipt.series($0.eventIdentifier) == id }.compactMap { event in
            (event.occurrenceDate ?? event.startDate).map { (event, clock.startOfDay(for: $0)) }
        }.sorted { $0.day < $1.day }
    }

    // Apple Calendar forgets which dates were removed from a series when its time changes, so a cancelled
    // lesson would come back. This finds those dates again and removes them.
    private func skips(_ event: EKEvent, _ time: EventTime?, _ rules: [EKRecurrenceRule], in store: EKEventStore) -> (EKEvent) throws -> Void {
        func pattern(_ rule: EKRecurrenceRule?) -> [Int]? {
            rule.map { [$0.frequency.rawValue, $0.interval] + ($0.daysOfTheWeek ?? []).flatMap { [$0.dayOfTheWeek.rawValue, $0.weekNumber] }.sorted() }
        }
        guard action == .change, !single, time != nil || repeats != nil || later == true, let first = event.startDate,
              let old = event.recurrenceRules?.first, repeats == nil || pattern(old) == pattern(rules.first) else { return { _ in } }
        var clock = Calendar(identifier: .gregorian)
        clock.timeZone = event.timeZone ?? .current
        let known = Set(dates(of: event, from: clock.startOfDay(for: first), in: store).map(\.day))
        let start = clock.startOfDay(for: first)
        let shift = time.flatMap { clock.dateComponents([.day], from: start, to: clock.startOfDay(for: $0.from)).day } ?? 0
        guard let last = known.max() else { return { _ in } }
        return { changed in
            for (event, day) in dates(of: changed, from: clock.startOfDay(for: changed.startDate ?? first), in: store) where !event.isDetached {
                guard let before = clock.date(byAdding: .day, value: -shift, to: day), before <= last, !known.contains(before) else { continue }
                try store.remove(event, span: .thisEvent, commit: true)
            }
        }
    }

    private func fill(_ event: EKEvent) {
        if let title { event.title = title }
        if let location { event.location = location }
        if let notes { event.notes = notes }
        if let reminder { event.alarms = [EKAlarm(relativeOffset: Double(-reminder) * 60)] }
    }

    private func edit(_ event: EKEvent, in store: EKEventStore) throws {
        if action == .remove { return try store.remove(event, span: .thisEvent, commit: true) }
        fill(event)
        if event.hasChanges { try store.save(event, span: .thisEvent, commit: true) }
    }

    private func apply(to event: EKEvent, _ time: EventTime?, _ rules: [EKRecurrenceRule]?, in store: EKEventStore) throws {
        let span: EKSpan = event.hasRecurrenceRules && !single ? .futureEvents : .thisEvent
        if action == .remove { return try store.remove(event, span: span, commit: true) }
        fill(event)
        if var time {
            time.zone = event.timeZone
            time.apply(to: event)
        }
        if !single, repeats != nil || time != nil || later == true, let rules, !rules.isEmpty { event.recurrenceRules = rules }
        try store.save(event, span: span, commit: true)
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
