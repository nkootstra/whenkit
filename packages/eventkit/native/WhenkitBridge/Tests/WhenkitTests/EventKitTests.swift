import EventKit
import Foundation
import Testing
@testable import Whenkit

private final class TestSource: EKSource {
    override var sourceIdentifier: String { "test" }
    override var title: String { "Test account" }
}

// Keep EventKit objects in memory. Never enumerate or save to the system store.
// EventKit sets a calendar's type itself, so tests swap the class. These add no storage.
private final class BirthdayCalendar: EKCalendar {
    override var type: EKCalendarType { .birthday }
}

private final class SubscribedCalendar: EKCalendar {
    override var type: EKCalendarType { .subscription }
}

private final class AccountCalendar: EKCalendar {
    override var type: EKCalendarType { .calDAV }
}

private final class TestStore: EKEventStore {
    lazy var work: EKCalendar = {
        let calendar = EKCalendar(for: .event, eventStore: self)
        calendar.source = TestSource()
        calendar.title = "Work"
        return calendar
    }()
    var extra = [EKCalendar]()
    var inventories = 0
    var resets = 0
    var reads = 0
    var windows = [DateInterval]()
    override func predicateForEvents(withStart startDate: Date, end endDate: Date,
                                     calendars: [EKCalendar]?) -> NSPredicate {
        windows.append(DateInterval(start: startDate, end: endDate))
        return NSPredicate(value: true)
    }
    var removed = false
    var items = [EKEvent]()

    override func reset() { resets += 1 }
    override func calendars(for entityType: EKEntityType) -> [EKCalendar] {
        inventories += 1
        return [work] + extra
    }
    override func calendar(withIdentifier identifier: String) -> EKCalendar? {
        removed ? nil : ([work] + extra).first { $0.calendarIdentifier == identifier }
    }
    override func events(matching predicate: NSPredicate) -> [EKEvent] {
        reads += 1
        return items
    }

    @discardableResult
    func addCalendar() -> EKCalendar {
        let calendar = EKCalendar(for: .event, eventStore: self)
        calendar.source = TestSource()
        extra.append(calendar)
        return calendar
    }

    func addMeeting() {
        let event = EKEvent(eventStore: self)
        event.calendar = work
        event.startDate = Date(timeIntervalSince1970: 60)
        event.endDate = Date(timeIntervalSince1970: 120)
        event.title = "Review"
        event.location = "Station"
        items.append(event)
    }

    func reply(inventory: Bool = false, agenda: Bool = true, locations: Bool = false, details: Bool = false,
               access: () -> String = { "fullAccess" }) throws -> NSDictionary {
        let key = ["source": "test", "calendar": work.calendarIdentifier]
        let selection: [String: Any] = ["id": "a", "key": key, "agenda": agenda, "locations": locations, "details": details]
        let frame: [String: Any] = ["v": 1, "id": "r", "op": inventory ? "inventory" : "query",
                                    "from": 0, "to": 180000, "selections": [selection]]
        let data = try readerReply(JSONSerialization.data(withJSONObject: frame), store: self, access: access)
        return try #require(JSONSerialization.jsonObject(with: data) as? NSDictionary)
    }
}

@Test func inventoryAndEventGrantsUseTheSameEventKitCalendar() throws {
    let store = TestStore()
    store.addMeeting()
    let inventory = try store.reply(inventory: true)
    let calendars = try #require(inventory["calendars"] as? [NSDictionary])
    #expect(calendars == [["name": "Work", "account": "Test account",
                           "writable": store.work.allowsContentModifications,
                           "key": ["source": "test", "calendar": store.work.calendarIdentifier]] as NSDictionary])
    #expect(store.reads == 0)
    for (agenda, locations) in [(false, false), (true, false), (true, true)] {
        let response = try store.reply(agenda: agenda, locations: locations)
        var event: [String: Any] = ["start": 60000, "end": 120000, "blocksTime": true]
        if agenda { event["title"] = "Review" }
        if locations { event["location"] = "Station" }
        let expected: NSDictionary = ["v": 1, "id": "r", "status": "ok",
                                      "results": [["calendarId": "a", "occurrences": [event]]]]
        #expect(response == expected)
    }
}

@Test func revokedPermissionDiscardsEventsAndRejectsTheNextRead() throws {
    let store = TestStore()
    store.addMeeting()
    let denied: NSDictionary = ["v": 1, "id": "r", "status": "denied"]
    for _ in 0..<2 {
        let reply = try store.reply(locations: true) { store.reads == 0 ? "fullAccess" : "denied" }
        #expect(reply == denied)
    }
    #expect(store.reads == 1)
    #expect(store.resets == 1)
}

@Test func nonReadingPermissionsNeverEnumerateCalendars() throws {
    let store = TestStore()
    for status in ["notDetermined", "restricted", "writeOnly", "denied", "unavailable"] {
        let response = try store.reply(inventory: true) { status }
        #expect(response == ["v": 1, "id": "r", "status": "denied"] as NSDictionary)
    }
    #expect(store.resets == 0)
}

@Test func disappearanceAfterFetchingDoesNotReturnPartialResults() throws {
    let store = TestStore()
    store.addMeeting()
    store.removed = true
    let response = try store.reply()
    #expect(store.reads == 1)
    #expect(response == ["v": 1, "id": "r", "status": "incomplete"] as NSDictionary)
}

@Test func allDayEventsHaveAnExclusiveEndForAgendaAndBusyReads() throws {
    let store = TestStore()
    store.addMeeting()
    let event = try #require(store.items.first)
    let calendar = Calendar(identifier: .gregorian)
    event.isAllDay = true
    event.startDate = calendar.startOfDay(for: Date(timeIntervalSince1970: 0))
    for days in [1, 2] {
        let midnight = try #require(calendar.date(byAdding: .day, value: days, to: event.startDate))
        event.endDate = midnight.addingTimeInterval(-1)
        for agenda in [false, true] {
            let response = try store.reply(agenda: agenda)
            let groups = try #require(response["results"] as? [NSDictionary])
            let items = try #require(groups.first?["occurrences"] as? [NSDictionary])
            let item = try #require(items.first)
            #expect(item["end"] as? Int64 == Int64(midnight.timeIntervalSince1970 * 1000))
            if agenda {
                let startDate = try #require(item["startDate"] as? String)
                let endDate = try #require(item["endDate"] as? String)
                #expect(startDate < endDate)
            } else {
                #expect(item["endDate"] == nil)
            }
        }
    }
}

@Test func privateMetadataRequiresExplicitDetailsAccess() throws {
    let store = TestStore()
    store.addMeeting()
    let event = try #require(store.items.first)
    event.notes = "Private agenda"
    event.url = URL(string: "https://meet.google.com/abc-defg-hij")
    for (agenda, locations, details) in [(false, false, true), (true, false, true), (true, true, false), (true, true, true)] {
        let response = try store.reply(agenda: agenda, locations: locations, details: details)
        let groups = try #require(response["results"] as? [NSDictionary])
        let items = try #require(groups.first?["occurrences"] as? [NSDictionary])
        let metadata = items.first?["details"] as? NSDictionary
        if agenda && locations && details {
            #expect(metadata?["notes"] as? String == event.notes)
            #expect(metadata?["eventUrl"] as? String == event.url?.absoluteString)
        } else {
            #expect(metadata == nil)
        }
    }
}

@Test func participantProjectionUsesOnlyMailAddressesAndPreservesRSVP() throws {
    let guest = Participant(name: "Sam", address: try #require(URL(string: "mailto:sam@example.org")),
                            status: .accepted, role: .optional, isCurrentUser: false)
    #expect(guest.email == "sam@example.org")
    #expect(guest.status == "accepted")
    #expect(guest.role == "optional")
    let owner = Participant(name: nil, address: try #require(URL(string: "urn:uuid:private")),
                            status: .tentative, role: .required, isCurrentUser: true)
    #expect(owner.email == nil)
    #expect(owner.isCurrentUser)
    #expect(owner.status == "tentative")
    #expect(owner.role == "required")
}

@MainActor @Test func probeRequiresAccessAndTwoCalendarsBeforeSelection() {
    let store = TestStore()
    let select: ([EKCalendar]) -> [CalendarKey]? = { _ in
        Issue.record("Unexpected calendar picker")
        return nil
    }
    for status in ["denied", "restricted", "writeOnly", "notDetermined"] {
        let reply = Whenkit.probe(store: store, authorization: { status }, select: select)
        #expect(reply.status == status)
        #expect(reply.counts == nil)
    }
    #expect(store.inventories == 0)
    let reply = Whenkit.probe(store: store, authorization: { "fullAccess" }, select: select)
    #expect(reply.status == "incomplete")
    #expect(store.reads == 0)
}

@MainActor @Test func probeHandlesCancellationInvalidSelectionAndDisappearance() {
    let store = TestStore()
    let other = store.addCalendar()
    let cancelled = Whenkit.probe(store: store, authorization: { "fullAccess" }, select: { _ in nil })
    #expect(cancelled.status == "cancelled")
    let duplicate = Whenkit.probe(store: store, authorization: { "fullAccess" },
                                 select: { _ in [other.key, other.key] })
    #expect(duplicate.status == "incomplete")
    #expect(store.reads == 0)
    let pair = [store.work.key, other.key]
    let success = Whenkit.probe(store: store, authorization: { "fullAccess" }, select: { _ in pair })
    #expect(success.status == "fullAccess")
    #expect(success.counts == [0, 0])
    #expect(store.reads == 2)
    store.removed = true
    let missing = Whenkit.probe(store: store, authorization: { "fullAccess" }, select: { _ in pair })
    #expect(missing.status == "incomplete")
    #expect(missing.counts == nil)
}

@MainActor @Test func probeStopsAsSoonAsAccessIsRevoked() {
    for after in [0, 1, 2] {
        let store = TestStore()
        store.addCalendar()
        var picked = false
        let reply = Whenkit.probe(store: store, authorization: {
            picked && store.reads >= after ? "denied" : "fullAccess"
        }, select: { calendars in
            picked = true
            return calendars.map(\.key)
        })
        #expect(reply.status == "denied")
        #expect(reply.counts == nil)
        #expect(store.reads == after)
        #expect(store.inventories == (after == 0 ? 1 : 2))
    }
}

@MainActor @Test func probeResolvesTheEndOfTomorrowAfterASkippedMidnight() throws {
    let store = TestStore()
    store.addCalendar()
    var clock = Calendar(identifier: .gregorian)
    clock.timeZone = try #require(TimeZone(identifier: "America/Sao_Paulo"))
    let iso = ISO8601DateFormatter()
    let now = try #require(iso.date(from: "2018-11-03T12:00:00Z"))
    let reply = Whenkit.probe(store: store, authorization: { "fullAccess" },
                              select: { $0.map(\.key) }, clock: clock, now: { now })
    #expect(reply.status == "fullAccess")
    #expect(store.windows.count == 2)
    for window in store.windows {
        #expect(iso.string(from: window.start) == "2018-11-04T03:00:00Z")
        #expect(iso.string(from: window.end) == "2018-11-05T02:00:00Z")
    }
}

@Test func readerRejectsDuplicateIDsAndStopsBetweenCalendarsOnRevocation() throws {
    let store = TestStore()
    let other = store.addCalendar()
    func request(_ id: String) throws -> Data {
        let selections: [[String: Any]] = zip([store.work, other], ["a", id]).map { calendar, label in
            ["id": label, "agenda": false, "locations": false,
             "key": ["source": "test", "calendar": calendar.calendarIdentifier]]
        }
        return try JSONSerialization.data(withJSONObject: [
            "v": 1, "id": "test", "op": "query", "from": 0, "to": 180000, "selections": selections
        ])
    }
    let invalid = try readerReply(request("a"), store: store, access: { "fullAccess" })
    #expect(try JSONSerialization.jsonObject(with: invalid) as? NSDictionary ==
            ["v": 1, "id": "test", "status": "incomplete"] as NSDictionary)
    #expect(store.reads == 0)
    let revoked = try readerReply(request("b"), store: store) {
        store.reads == 0 ? "fullAccess" : "denied"
    }
    #expect(try JSONSerialization.jsonObject(with: revoked) as? NSDictionary ==
            ["v": 1, "id": "test", "status": "denied"] as NSDictionary)
    #expect(store.reads == 1)
}

@MainActor @Test func ambiguousCalendarKeysPreventBothReads() throws {
    let store = TestStore()
    let other = store.addCalendar()
    store.extra.append(store.work)
    let query = try store.reply()
    #expect(query["status"] as? String == "incomplete")
    #expect(query["results"] == nil)
    let probe = Whenkit.probe(store: store, authorization: { "fullAccess" },
                              select: { _ in [store.work.key, other.key] })
    #expect(probe.status == "incomplete")
    #expect(probe.counts == nil)
    #expect(store.reads == 0)
}

@Test func allDayEventsInBirthdayAndSubscribedCalendarsDoNotBlockTime() throws {
    for (kind, ignored) in [(BirthdayCalendar.self as AnyClass, true), (SubscribedCalendar.self, true), (AccountCalendar.self, false)] {
        let store = TestStore()
        object_setClass(store.work, kind)
        store.addMeeting()
        store.items[0].isAllDay = true
        store.items[0].endDate = Date(timeIntervalSince1970: 86400)
        let results = try #require(try store.reply(agenda: false)["results"] as? [NSDictionary])
        let event = try #require((results[0]["occurrences"] as? [NSDictionary])?.first)
        #expect(event["blocksTime"] as? Bool == !ignored)
        #expect(event["ignored"] as? Bool == (ignored ? true : nil))
        // A timed event in the same calendar still counts.
        store.items[0].isAllDay = false
        let timed = try #require(try store.reply(agenda: false)["results"] as? [NSDictionary])
        #expect((timed[0]["occurrences"] as? [NSDictionary])?.first?["blocksTime"] as? Bool == true)
    }
}
