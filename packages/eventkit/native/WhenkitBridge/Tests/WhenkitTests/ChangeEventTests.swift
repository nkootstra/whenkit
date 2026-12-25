import AppKit
import CryptoKit
import EventKit
import Testing
@testable import Whenkit

private final class Source: EKSource {
    override var sourceIdentifier: String { "test" }
    override var title: String { "iCloud" }
}

private final class Writable: EKCalendar {
    override var allowsContentModifications: Bool { true }
}

private final class Item: EKEvent {
    override var eventIdentifier: String! { "event-1" }
    override var calendarItemExternalIdentifier: String! { "server-1" }
}

private final class Store: EKEventStore {
    lazy var work: EKCalendar = {
        let calendar = EKCalendar(for: .event, eventStore: self)
        calendar.source = Source()
        calendar.title = "Whenkit"
        object_setClass(calendar, Writable.self)
        return calendar
    }()
    lazy var item: EKEvent = {
        let event = EKEvent(eventStore: self)
        object_setClass(event, Item.self)
        event.calendar = work
        event.title = "Dentist"
        event.startDate = Date(timeIntervalSince1970: 3600)
        event.endDate = Date(timeIntervalSince1970: 7200)
        return event
    }()
    var resynced = false
    var gone = false
    var saves = 0
    var removes = 0
    override func event(withIdentifier identifier: String) -> EKEvent? { gone || resynced || identifier != "event-1" ? nil : item }
    override func calendarItems(withExternalIdentifier id: String) -> [EKCalendarItem] { gone || id != "server-1" ? [] : [item] }
    override func predicateForEvents(withStart startDate: Date, end endDate: Date,
                                     calendars: [EKCalendar]?) -> NSPredicate { NSPredicate(value: true) }
    override func events(matching predicate: NSPredicate) -> [EKEvent] { [item] }
    override func save(_ event: EKEvent, span: EKSpan, commit: Bool) throws { saves += 1 }
    override func remove(_ event: EKEvent, span: EKSpan, commit: Bool) throws { removes += 1 }
}

private let secret = SymmetricKey(data: Data(repeating: 7, count: 32))
@Sendable private func key() -> SymmetricKey? { secret }

@MainActor private func run(_ change: Change, _ store: Store, silentFor calendar: CalendarKey? = nil,
                            wanted: Bool = true, ask: @escaping (NSAlert) -> NSApplication.ModalResponse = { _ in
                                Issue.record("Unexpected window")
                                return .alertSecondButtonReturn
                            }) -> String {
    _ = NSApplication.shared
    return change.run(store: store, access: { "fullAccess" }, wanted: { wanted },
                      allowed: { $0 == "a" ? calendar : nil }, key: key, ask: ask).status
}

@MainActor private func change(_ action: Change.Action, _ store: Store, silent: Bool? = nil) -> Change {
    Change(action: action, receipt: Receipt.issue(for: store.item, agent: "a", key: key)!, client: "Claude Code",
           agent: "a", silent: silent)
}

@MainActor @Test func onlyAnUntamperedReceiptReachesAnEvent() {
    let store = Store()
    let good = change(.remove, store)
    let r = good.receipt
    let forged = Receipt(agent: r.agent, calendar: r.calendar, event: "someone-elses", external: r.external,
                         title: r.title, start: r.start, end: r.end, seal: r.seal)
    var unsigned = r
    unsigned.seal = nil
    let foreign = unsigned.signed(key: { SymmetricKey(size: .bits256) })!
    for receipt in [forged, unsigned, foreign] {
        #expect(run(Change(action: .remove, receipt: receipt, agent: "a", silent: true), store, silentFor: store.work.key) == "unknown")
    }
    #expect(run(Change(action: .remove, receipt: r, agent: "b"), store) == "unknown")
    #expect(run(Change(action: .check, receipt: r, agent: "a"), store) == "present")
    store.resynced = true
    #expect(run(Change(action: .check, receipt: r, agent: "a"), store) == "present")
    store.gone = true
    #expect(run(good, store) == "missing")
    #expect(store.removes == 0 && store.saves == 0)
}

@MainActor @Test func changesHappenOnlyAfterTheButton() {
    let store = Store()
    var move = change(.change, store)
    move.start = 7_200_000
    move.end = 10_800_000
    move.location = "Main Street"
    for answer in [NSApplication.ModalResponse.alertSecondButtonReturn, .abort] {
        #expect(run(move, store, ask: { _ in answer }) == "cancelled")
    }
    #expect(run(move, store, wanted: false, ask: { _ in .alertFirstButtonReturn }) == "cancelled")
    // An edit while the window is open means it showed something else.
    #expect(run(move, store, ask: { _ in store.item.title = "Other"; return .alertFirstButtonReturn }) == "failed")
    store.item.title = "Dentist"
    #expect(store.saves == 0 && store.item.location == nil)
    let moved = run(move, store, ask: { alert in
        #expect(alert.messageText == "Change “Dentist”?")
        for part in ["From ", "To ", "New location: Main Street", "Requested by Claude Code", "iCloud — Whenkit"] {
            #expect(alert.informativeText.contains(part))
        }
        #expect(!alert.informativeText.contains("Overlaps") && !alert.informativeText.contains("edited"))
        #expect(alert.buttons[0].keyEquivalent == "")
        return .alertFirstButtonReturn
    })
    #expect(moved == "changed")
    #expect(store.saves == 1 && store.item.startDate == Date(timeIntervalSince1970: 7200) && store.item.title == "Dentist")
}

@MainActor @Test func silentChangesStopAtAnythingTheOwnerEdited() {
    let store = Store()
    let calendar = store.work.key
    var windows = 0
    let no: (NSAlert) -> NSApplication.ModalResponse = { _ in windows += 1; return .alertSecondButtonReturn }
    let remove = change(.remove, store, silent: true)
    #expect(run(remove, store, silentFor: calendar) == "removed" && store.removes == 1)
    // The history says whether the owner was asked.
    let quiet = remove.run(store: store, access: { "fullAccess" }, allowed: { _ in calendar }, key: key, ask: no)
    let asked = remove.run(store: store, access: { "fullAccess" }, allowed: { _ in nil }, key: key,
                           ask: { _ in .alertFirstButtonReturn })
    #expect(quiet.silent == true && asked.status == "removed" && asked.silent == nil && windows == 0)
    store.removes = 1
    #expect(run(remove, store, ask: no) == "cancelled")
    #expect(run(remove, store, silentFor: CalendarKey(source: "test", calendar: "other"), ask: no) == "cancelled")
    store.item.title = "Dentist, bring card"
    let edited = run(remove, store, silentFor: calendar, ask: { alert in
        #expect(alert.informativeText.contains("edited after Whenkit added it"))
        return no(alert)
    })
    #expect(edited == "cancelled")
    // The owner removes an event from the terminal, and still answers here.
    #expect(run(Change(action: .remove, receipt: remove.receipt, silent: true), store, silentFor: calendar, ask: no) == "cancelled")
    #expect(windows == 4 && store.removes == 1)
}

// One date of a weekly series, as EventKit lists it.
private final class Lesson: EKEvent {
    var moved: Bool { title == "Moved" }
    override var eventIdentifier: String! { moved ? "series/RID=1" : "series" }
    override var calendarItemExternalIdentifier: String! { "server-1" }
    override var isDetached: Bool { moved }
    override var occurrenceDate: Date! { startDate }
}

private final class Series: EKEventStore {
    lazy var work: EKCalendar = {
        let calendar = EKCalendar(for: .event, eventStore: self)
        calendar.source = Source()
        calendar.title = "Whenkit"
        object_setClass(calendar, Writable.self)
        return calendar
    }()
    lazy var dates: [EKEvent] = (0..<4).map { week in
        let event = EKEvent(eventStore: self)
        object_setClass(event, Lesson.self)
        event.calendar = work
        event.title = "Swimming"
        event.startDate = Calendar.current.date(from: DateComponents(year: 2027, month: 3, day: 4 + 7 * week, hour: 17))
        event.endDate = event.startDate.addingTimeInterval(3600)
        event.recurrenceRules = [Repeat(every: "week", on: [5], times: 4).rule()!]
        return event
    }
    var log = [String]()
    // Fails every step after this many.
    var steps = Int.max
    // Apple Calendar can leave a moved date behind when a series ends.
    var keepsMoved = false
    private func note(_ action: String, _ event: EKEvent, _ span: EKSpan) {
        log.append("\(action) \(Calendar.current.component(.day, from: event.startDate)) \(span == .thisEvent ? "one" : "later")")
    }
    override func calendars(for entityType: EKEntityType) -> [EKCalendar] { [work] }
    override func event(withIdentifier identifier: String) -> EKEvent? { identifier == "series" ? dates.first : nil }
    override func predicateForEvents(withStart startDate: Date, end endDate: Date,
                                     calendars: [EKCalendar]?) -> NSPredicate {
        NSPredicate { event, _ in (event as? EKEvent).map { $0.startDate >= startDate && $0.startDate < endDate } ?? false }
    }
    override func events(matching predicate: NSPredicate) -> [EKEvent] { dates.filter { predicate.evaluate(with: $0) } }
    override func save(_ event: EKEvent, span: EKSpan, commit: Bool) throws {
        if log.count >= steps { throw ReadFailure.incomplete }
        note("save", event, span)
    }
    override func remove(_ event: EKEvent, span: EKSpan, commit: Bool) throws {
        if log.count >= steps { throw ReadFailure.incomplete }
        note("remove", event, span)
        dates.removeAll { $0 === event || (span == .futureEvents && $0.startDate > event.startDate && !(keepsMoved && $0.isDetached)) }
    }

    func request(_ action: Change.Action, date: String? = nil, later: Bool? = nil) -> Change {
        Change(action: action, receipt: Receipt.issue(for: dates[0], agent: "a", key: key)!, client: "Claude Code",
               agent: "a", silent: true, date: date, later: later)
    }
    @MainActor func answer(_ change: Change, silent: Bool = true, ask: ((NSAlert) -> NSApplication.ModalResponse)? = nil) -> Reply {
        change.run(store: self, access: { "fullAccess" }, allowed: { _ in silent ? self.work.key : nil }, key: key, ask: ask)
    }
}

@MainActor @Test func oneDateOfASeriesLeavesTheOthersAlone() {
    _ = NSApplication.shared
    let store = Series()
    #expect(store.answer(store.request(.remove, date: "2027-03-19")).status == "no_date")
    #expect(store.answer(store.request(.remove, date: "2027-03-18"), silent: false).status == "ask")
    #expect(store.log.isEmpty)
    let asked = store.answer(store.request(.remove, date: "2027-03-18"), silent: false) { alert in
        #expect(alert.informativeText.contains("The other dates stay."))
        #expect(alert.buttons[0].title == "Remove This Date")
        return .alertFirstButtonReturn
    }
    #expect(asked.status == "removed" && asked.gone == nil && asked.receipt != nil)
    #expect(store.log == ["remove 18 one"] && store.dates.count == 3)
    // Two parts that did not come from this app are refused.
    var forged = store.request(.remove, date: "2027-03-11")
    var part = forged.receipt
    part.seal = nil
    forged.parts = [part]
    #expect(store.answer(forged).status == "unknown")
}

@MainActor @Test func endingASeriesAlsoTakesDatesThatWereMoved() {
    let store = Series()
    store.dates[3].title = "Moved"
    let reply = store.answer(store.request(.remove, date: "2027-03-11", later: true))
    #expect(reply.status == "removed" && reply.gone == nil && store.dates.count == 1)
    #expect(store.log.first == "remove 11 later")
    #expect(store.answer(store.request(.remove)).gone == true && store.dates.isEmpty)
}

@MainActor @Test func aSeriesThatChangedHalfwayIsNotCalledUnchanged() {
    let store = Series()
    store.dates[3].title = "Moved"
    var rename = store.request(.change, date: "2027-03-11", later: true)
    rename.title = "Diving"
    store.steps = 0
    #expect(store.answer(rename).status == "failed" && store.log.isEmpty)
    let other = Series()
    var move = other.request(.remove, date: "2027-03-11", later: true)
    other.dates[3].title = "Moved"
    other.keepsMoved = true
    other.steps = 1
    move.silent = true
    let reply = other.answer(move)
    #expect(reply.status == "removed" && reply.partial == true && reply.receipt != nil)
}

@MainActor @Test func anEditedDateAsksEvenInSilentMode() {
    let store = Series()
    store.dates[2].title = "Moved"
    #expect(store.answer(store.request(.remove, date: "2027-03-18")).status == "ask")
    var rename = store.request(.change, date: "2027-03-18")
    rename.notes = "Bring fins"
    let renamed = store.answer(rename) { alert in
        #expect(alert.informativeText.contains("This date was changed before."))
        return .alertFirstButtonReturn
    }
    #expect(renamed.status == "changed")
    #expect(store.dates[2].notes == "Bring fins" && store.log == ["save 18 one"])
    #expect(store.answer(store.request(.remove, date: "2027-03-11")).status == "removed")
}

@MainActor @Test func aNewDayMovesTheWeeklyPatternWhenOnlyOneDayFits() {
    func move(_ days: [Int]) -> (Reply, EKRecurrenceRule?) {
        let store = Series()
        for date in store.dates { date.recurrenceRules = [Repeat(every: "week", on: days, until: "2027-03-25").rule()!] }
        var change = store.request(.change, date: "2027-03-11", later: true)
        let start = Receipt.milliseconds(store.dates[1].startDate) + 86_400_000
        (change.start, change.end) = (start, start + 3_600_000)
        let event = store.dates[1]
        return (store.answer(change), event.recurrenceRules?.first)
    }
    let (moved, rule) = move([5])
    #expect(moved.status == "changed" && rule?.daysOfTheWeek?.map(\.dayOfTheWeek) == [.friday])
    #expect(rule?.recurrenceEnd?.endDate.map { Calendar.current.component(.day, from: $0) } == 26)
    #expect(move([2, 5]).0.status == "failed")
}

@Test func daysRepeatsAndRemindersReadLikeTheyAreSaved() throws {
    let locale = Locale(identifier: "en_US")
    let days = try #require(EventTime(start: nil, end: nil, days: ["2026-12-30", "2026-12-31"]))
    #expect(days.allDay && days.text(locale: locale).contains("30") && days.text(locale: locale).hasSuffix("all day"))
    #expect(EventTime(start: nil, end: nil, days: ["2026-12-31", "2026-12-30"]) == nil)
    #expect(EventTime(start: 5, end: 5, days: nil) == nil)

    let weekly = Repeat(every: "week", interval: 2, on: [3, 5], until: "2027-03-01")
    #expect(weekly.text(locale: locale) == "Repeats every 2 weeks on Tuesday, Thursday, until March 1, 2027")
    let rule = try #require(weekly.rule())
    #expect(rule.frequency == .weekly && rule.interval == 2 && rule.daysOfTheWeek?.map(\.dayOfTheWeek) == [.tuesday, .thursday])
    #expect(Repeat(every: "day", times: 3).rule()?.recurrenceEnd?.occurrenceCount == 3)
    #expect(Repeat(every: "month").text(locale: locale) == "Repeats every month, with no end")
    #expect(Repeat(every: "hour").rule() == nil && Repeat(every: "week", on: [9]).rule() == nil)
    let last = Repeat(every: "month", on: [6], nth: -1)
    #expect(last.text(locale: locale) == "Repeats every month on the last Friday, with no end")
    #expect(last.rule()?.daysOfTheWeek?.first?.weekNumber == -1)
    #expect(Repeat(every: "month", on: [6]).rule() == nil && Repeat(every: "month", on: [6], nth: 7).rule() == nil)
    #expect(reminderText(0) == "Reminder at the start" && reminderText(90).contains("1"))
}
