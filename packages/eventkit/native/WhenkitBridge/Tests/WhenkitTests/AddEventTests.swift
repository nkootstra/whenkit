import AppKit
import EventKit
import Testing
@testable import Whenkit

private final class Source: EKSource {
    override var sourceIdentifier: String { "test" }
    override var title: String { "iCloud" }
}

private final class ReadOnlyCalendar: EKCalendar {
    override var allowsContentModifications: Bool { false }
}

private final class WritableCalendar: EKCalendar {
    override var allowsContentModifications: Bool { true }
}

// Keep EventKit objects in memory. Never enumerate or save to the system store.
private final class Store: EKEventStore {
    lazy var work: EKCalendar = {
        let calendar = EKCalendar(for: .event, eventStore: self)
        calendar.source = Source()
        calendar.title = "Whenkit"
        object_setClass(calendar, WritableCalendar.self)
        return calendar
    }()
    var gone = false
    var fails = false
    var items = [EKEvent]()
    var saved = [EKEvent]()
    override func calendars(for entityType: EKEntityType) -> [EKCalendar] { gone ? [] : [work] }
    override func predicateForEvents(withStart startDate: Date, end endDate: Date,
                                     calendars: [EKCalendar]?) -> NSPredicate { NSPredicate(value: true) }
    override func events(matching predicate: NSPredicate) -> [EKEvent] { items }
    var pending = [EKEvent]()
    override func save(_ event: EKEvent, span: EKSpan, commit: Bool) throws {
        if fails, pending.count == failAfter { throw ReadFailure.incomplete }
        pending.append(event)
    }
    var failAfter = 0
    override func commit() throws { saved += pending; pending = [] }
    override func reset() { pending = [] }

    func busy(_ title: String, _ from: Double, _ to: Double) {
        let event = EKEvent(eventStore: self)
        event.calendar = work
        event.title = title
        event.startDate = Date(timeIntervalSince1970: from)
        event.endDate = Date(timeIntervalSince1970: to)
        items.append(event)
    }

    var suggestion: Suggestion {
        Suggestion(client: "Claude Code", calendar: work.key, events: [
            Draft(title: "Dentist", start: 3_600_000, end: 7_200_000, location: "12 Main Street", notes: "Bring card"),
        ])
    }
}

@MainActor @Test func onlyTheAddButtonSavesExactlyWhatTheWindowShowed() {
    _ = NSApplication.shared
    for response in [NSApplication.ModalResponse.alertSecondButtonReturn, .abort, .stop, .cancel] {
        let store = Store()
        #expect(store.suggestion.add(store: store, access: { "fullAccess" }, run: { _ in response }).status == "cancelled")
        #expect(store.saved.isEmpty)
    }
    let store = Store()
    let reply = store.suggestion.add(store: store, access: { "fullAccess" }, run: { alert in
        #expect(alert.messageText == "Add “Dentist”?")
        for part in ["12 Main Street", "Bring card", "Claude Code", "iCloud — Whenkit"] {
            #expect(alert.informativeText.contains(part))
        }
        #expect(!alert.informativeText.contains("Overlaps"))
        // Return must not add an event.
        #expect(alert.buttons.map(\.title) == ["Add Event", "Don’t Add"])
        #expect(alert.buttons[0].keyEquivalent == "")
        return .alertFirstButtonReturn
    })
    #expect(reply.status == "added")
    #expect(store.saved.count == 1)
    let event = store.saved[0]
    #expect(event.title == "Dentist" && event.location == "12 Main Street" && event.notes == "Bring card")
    #expect(event.startDate == Date(timeIntervalSince1970: 3600) && event.endDate == Date(timeIntervalSince1970: 7200))
    #expect(event.calendar.calendarIdentifier == store.work.calendarIdentifier)
}

@MainActor @Test func aLateClickOrLostCalendarAddsNothing() {
    _ = NSApplication.shared
    let late = Store()
    #expect(late.suggestion.add(store: late, access: { "fullAccess" }, wanted: { false }, run: { _ in .alertFirstButtonReturn }).status == "cancelled")
    let removed = Store()
    #expect(removed.suggestion.add(store: removed, access: { "fullAccess" }, run: { _ in
        removed.gone = true
        return .alertFirstButtonReturn
    }).status == "unavailable")
    let broken = Store()
    broken.fails = true
    #expect(broken.suggestion.add(store: broken, access: { "fullAccess" }, run: { _ in .alertFirstButtonReturn }).status == "failed")
    for store in [late, removed, broken] { #expect(store.saved.isEmpty) }
}

@MainActor @Test func withoutPermissionOrAWritableCalendarNoWindowOpens() {
    let refuse: (NSAlert) -> NSApplication.ModalResponse = { _ in
        Issue.record("Unexpected window")
        return .alertFirstButtonReturn
    }
    let store = Store()
    #expect(store.suggestion.add(store: store, access: { "denied" }, run: refuse).status == "denied")
    object_setClass(store.work, ReadOnlyCalendar.self)
    #expect(store.suggestion.add(store: store, access: { "fullAccess" }, run: refuse).status == "unavailable")
    #expect(store.saved.isEmpty)
}

@Test func overlapsNameTimedEventsThatTouchTheSuggestion() {
    let store = Store()
    store.busy("Before", 0, 3600)
    store.busy("Lunch", 3000, 4000)
    store.busy("Call", 7000, 9000)
    store.busy("After", 7200, 9000)
    store.busy("Birthday", 0, 86400)
    store.items.last!.isAllDay = true
    store.busy("Free", 3600, 7200)
    store.items.last!.availability = .free
    let found = store.suggestion.events[0].time!.overlaps(in: store)
    #expect(found.contains("Lunch") && found.contains("Call"))
    #expect(!found.contains("Before") && !found.contains("After") && !found.contains("Birthday"))
    #expect(Suggestion.summary([]) == nil)
    #expect(Suggestion.summary(["A", "B", "C"]) == "⚠︎ Overlaps with A, B and 1 more")
}

@MainActor @Test func silentAddingNeedsTheAppsOwnRecordForThisAgentAndCalendar() {
    _ = NSApplication.shared
    var windows = 0
    var limit = 1
    func add(_ store: Store, silent: Bool?, agent: String?, record: CalendarKey?, wanted: Bool = true) -> String {
        var suggestion = store.suggestion
        suggestion.silent = silent
        suggestion.agent = agent
        return suggestion.add(store: store, access: { "fullAccess" }, wanted: { wanted },
                              allowed: { $0 == "a" ? record : nil }, spend: { $1 <= limit }, run: { _ in
            windows += 1
            return .alertSecondButtonReturn
        }).status
    }
    let store = Store()
    let key = store.work.key
    #expect(add(store, silent: true, agent: "a", record: key) == "added")
    #expect(windows == 0 && store.saved.count == 1)
    #expect(add(store, silent: true, agent: "a", record: key, wanted: false) == "cancelled")
    #expect(windows == 0)
    // Anything that does not match falls back to asking.
    let other = CalendarKey(source: "test", calendar: "other")
    let cases: [(Bool?, String?, CalendarKey?)] = [(true, "a", nil), (true, "a", other), (true, "b", key),
                                                   (true, nil, key), (nil, "a", key), (false, "a", key)]
    for (silent, agent, record) in cases {
        #expect(add(store, silent: silent, agent: agent, record: record) == "cancelled")
    }
    #expect(windows == 6 && store.saved.count == 1)
    limit = 0
    #expect(add(store, silent: true, agent: "a", record: key) == "cancelled" && windows == 7)
}

@MainActor @Test func turningOnSilentAddingTakesAClickAndASavedRecord() {
    _ = NSApplication.shared
    let store = Store()
    let request = SilentAdding(agent: "a", client: "Claude Code", calendar: store.work.key)
    var saves = 0
    func ask(_ response: NSApplication.ModalResponse, saved: Bool = true) -> String {
        request.ask(store: store, access: { "fullAccess" }, save: { _ in saves += 1; return saved }, run: { alert in
            #expect(alert.messageText == "Let Claude Code add events without asking?")
            #expect(alert.informativeText.contains("iCloud — Whenkit"))
            #expect(alert.buttons[0].keyEquivalent == "")
            return response
        }).status
    }
    #expect(ask(.alertSecondButtonReturn) == "cancelled" && ask(.abort) == "cancelled" && saves == 0)
    #expect(ask(.alertFirstButtonReturn) == "approved" && saves == 1)
    #expect(ask(.alertFirstButtonReturn, saved: false) == "failed")
}

@MainActor @Test func severalEventsShareOneWindowAndTheOwnerCanLeaveSomeOut() throws {
    _ = NSApplication.shared
    let store = Store()
    let drafts = ["Train", "Hotel", "Dinner"].map { Draft(title: $0, start: 3_600_000, end: 7_200_000, notes: "Note \($0)") }
    let plan = Suggestion(client: "Claude Code", calendar: store.work.key, events: drafts)
    let reply = plan.add(store: store, access: { "fullAccess" }, run: { alert in
        #expect(alert.messageText == "Add 3 events?")
        let list = alert.accessoryView as? EventList
        #expect(list?.boxes.map(\.title) == ["Train", "Hotel", "Dinner"])
        #expect(list?.facts.enumerated().allSatisfy { $1.stringValue.contains("Note " + drafts[$0].title) } == true)
        #expect(alert.buttons[0].title == "Add 3 Events" && alert.buttons[0].keyEquivalent == "")
        list?.boxes[1].performClick(nil)
        #expect(alert.buttons[0].title == "Add 2 Events")
        return .alertFirstButtonReturn
    })
    #expect(reply.status == "added" && reply.results?.map(\.added) == [true, false, true])
    #expect(store.saved.map(\.title) == ["Train", "Dinner"])

    // A failure halfway leaves nothing behind.
    let broken = Store()
    (broken.fails, broken.failAfter) = (true, 1)
    let other = Suggestion(client: "Claude Code", calendar: broken.work.key, events: drafts)
    #expect(other.add(store: broken, access: { "fullAccess" }, run: { _ in .alertFirstButtonReturn }).status == "failed")
    #expect(broken.saved.isEmpty && broken.pending.isEmpty)
}

@MainActor @Test func theReaderNeverOpensAWindow() {
    let store = Store()
    #expect(store.suggestion.add(store: store, access: { "fullAccess" }, run: nil).status == "ask")
    #expect(store.saved.isEmpty)
}

@MainActor @Test func oneEventAnswersWithoutAList() {
    let store = Store()
    let reply = store.suggestion.add(store: store, access: { "fullAccess" }, run: { _ in .alertFirstButtonReturn })
    // Version 0.3 refuses a long reply after the event is already saved.
    #expect(reply.status == "added" && reply.results == nil)
}

@Test func olderSessionsStillSendOneEventWithoutAList() throws {
    let old = #"{"client":"Claude Code","calendar":{"source":"s","calendar":"c"},"title":"Dentist","start":1,"end":2,"agent":"a"}"#
    let request = try JSONDecoder().decode(Suggestion.self, from: Data(old.utf8))
    #expect(request.events.map(\.title) == ["Dentist"] && request.events[0].valid && request.agent == "a")
}

@Test func anotherTimeZoneShowsBothClocks() throws {
    let zone = try #require(TimeZone(identifier: "Europe/Amsterdam"))
    var call = Draft(title: "Call", start: 1_804_687_200_000, end: 1_804_690_800_000, zone: "America/New_York")
    let text = try #require(call.time?.text(locale: Locale(identifier: "en_US"), zone: zone))
    #expect(text.contains("3:00") && text.contains("9:00") && text.hasSuffix("New York time"))
    let store = EKEventStore()
    #expect(call.event(in: EKCalendar(for: .event, eventStore: store), store)?.timeZone?.identifier == "America/New_York")
    call.zone = "Mars/Olympus"
    #expect(!call.valid)
}
