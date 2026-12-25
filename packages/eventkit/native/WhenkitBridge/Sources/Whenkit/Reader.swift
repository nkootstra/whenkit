import AppKit
import Foundation
import EventKit
import CoreLocation

struct Position: Encodable {
    let latitude: Double
    let longitude: Double
}

struct Occurrence: Encodable {
    let start: Int64
    let end: Int64
    let blocksTime: Bool
    var details: EventDetails?
    var startDate: String?
    var endDate: String?
    let title: String?
    let location: String?
    let coordinates: Position?
    var ignored: Bool?
    // Lets an agent change this event later.
    var key: String?

    init(start: Int64, end: Int64, blocksTime: Bool, agenda: Bool, locations: Bool,
         title: @autoclosure () -> String?, location: @autoclosure () -> String?,
         coordinates: @autoclosure () -> Position?) {
        self.start = start
        self.end = end
        self.blocksTime = blocksTime
        self.title = agenda ? title() ?? "" : nil
        self.location = agenda && locations ? location() : nil
        self.coordinates = agenda && locations ? coordinates() : nil
    }
}

private struct InventoryItem: Encodable {
    let key: CalendarKey
    let name: String
    let account: String
    let color: String?
    let writable: Bool
}

func hexColor(_ color: NSColor?) -> String? {
    guard let rgb = color?.usingColorSpace(.sRGB) else { return nil }
    let parts = [rgb.redComponent, rgb.greenComponent, rgb.blueComponent]
    return "#" + parts.map { String(format: "%02x", Int((min(max($0, 0), 1) * 255).rounded())) }.joined()
}

private struct CalendarResult: Encodable {
    let calendarId: String
    let occurrences: [Occurrence]
}

private struct Selection: Decodable {
    let id: String
    let key: CalendarKey
    let agenda: Bool
    let locations: Bool
    let details: Bool?
    // Versions before 0.5 refuse a reply with keys.
    let keys: Bool?
}

private struct Request: Decodable {
    let v: Int
    let id: String
    let op: String
    let from: Int64?
    let to: Int64?
    let selections: [Selection]?
    // Only events with every one of these words.
    let search: String?
    let add: Suggestion?
    let change: Change?
}

private struct Response: Encodable {
    let v = 1
    let id: String
    var status = "ok"
    var calendars: [InventoryItem]?
    var results: [CalendarResult]?
    var reply: Reply?
}

func matches(_ search: String, _ fields: [String?]) -> Bool {
    func fold(_ text: String) -> String { text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
    let text = fold(fields.compactMap { $0 }.joined(separator: "\n"))
    return fold(search).split(whereSeparator: \.isWhitespace).allSatisfy { text.contains($0) }
}

private func position(_ event: EKEvent) -> Position? {
    guard let point = event.structuredLocation?.geoLocation?.coordinate,
          CLLocationCoordinate2DIsValid(point) else { return nil }
    return Position(latitude: point.latitude, longitude: point.longitude)
}

func background(_ type: EKCalendarType) -> Bool { type == .birthday || type == .subscription }

private func query(_ request: Request, store: EKEventStore, access: () -> String) -> Response {
    let id = request.id
    guard request.v == 1, access() == "fullAccess" else { return Response(id: id, status: "denied") }
    store.reset()
    // The companion can stay open while its owner travels.
    NSTimeZone.resetSystemTimeZone()
    let calendars = store.calendars(for: .event)
    // Starting the app again for each silent change takes longer than the change. A window needs its own
    // process, so without permission to skip it the answer is "ask".
    if ["add", "change"].contains(request.op) {
        // The reader runs on the main thread, where AppKit code belongs.
        nonisolated(unsafe) let store = store
        let reply = MainActor.assumeIsolated {
            request.add?.add(store: store, access: permission, run: nil)
                ?? request.change?.run(store: store, access: permission, ask: nil)
        }
        return Response(id: id, status: reply == nil ? "incomplete" : "ok", reply: reply)
    }
    if request.op == "inventory" {
        return Response(id: id, calendars: calendars.map {
            InventoryItem(key: $0.key, name: $0.title, account: $0.source.title, color: hexColor($0.color),
                          writable: $0.allowsContentModifications)
        })
    }
    let incomplete = Response(id: id, status: "incomplete")
    guard request.op == "query", let from = request.from, let to = request.to,
          to > from, Double(to) - Double(from) <= 401 * 24 * 3600000,
          let selections = request.selections, !selections.isEmpty,
          Set(selections.map(\.id)).count == selections.count,
          Set(selections.map(\.key)).count == selections.count else { return incomplete }
    guard let available = calendarIndex(calendars),
          selections.allSatisfy({ available[$0.key] != nil }) else { return incomplete }
    let lower = Date(timeIntervalSince1970: Double(from) / 1000)
    let upper = Date(timeIntervalSince1970: Double(to) / 1000)
    let day = DateFormatter()
    day.locale = Locale(identifier: "en_US_POSIX")
    day.timeZone = .current
    day.dateFormat = "yyyy-MM-dd"
    var groups = [CalendarResult]()
    var count = 0
    for selection in selections {
        guard access() == "fullAccess" else { return Response(id: id, status: "denied") }
        guard let calendar = available[selection.key] else { return incomplete }
        var items = [Occurrence]()
        let predicate = store.predicateForEvents(withStart: lower, end: upper, calendars: [calendar])
        let events = store.events(matching: predicate)
        guard access() == "fullAccess" else { return Response(id: id, status: "denied") }
        for event in events {
            guard event.calendar?.key == selection.key, let start = event.startDate,
                  var end = event.endDate, end >= start else { return incomplete }
            if event.status == .canceled || event.attendees?.contains(where: {
                $0.isCurrentUser && $0.participantStatus == .declined
            }) == true { continue }
            // EventKit can represent an all-day end as the last second of the day.
            if event.isAllDay, let dayEnd = Calendar.current.dateInterval(of: .day, for: end)?.end,
               end == dayEnd.addingTimeInterval(-1) {
                end = dayEnd
            }
            let occupies = event.availability != .free && end > start
            // Birthdays and holidays fill a day without keeping anyone busy. The reply says so.
            let ignored = occupies && event.isAllDay && background(calendar.type)
            let blocks = occupies && !ignored
            if !selection.agenda && !occupies { continue }
            if let search = request.search {
                guard selection.agenda else { return incomplete }
                let place = selection.locations ? event.location ?? event.structuredLocation?.title : nil
                guard matches(search, [event.title, place]) else { continue }
            }
            guard count < 1000 else { return Response(id: id, status: "too_large") }
            var item = Occurrence(start: Int64((start.timeIntervalSince1970 * 1000).rounded()),
                                  end: Int64((end.timeIntervalSince1970 * 1000).rounded()),
                                  blocksTime: blocks, agenda: selection.agenda, locations: selection.locations,
                                  title: event.title, location: event.location ?? event.structuredLocation?.title,
                                  coordinates: position(event))
            if ignored { item.ignored = true }
            if selection.agenda && selection.locations && selection.details == true {
                item.details = EventDetails(event)
            }
            if selection.agenda && selection.keys == true { item.key = Own.key(event) }
            if event.isAllDay && selection.agenda {
                item.startDate = day.string(from: start)
                item.endDate = day.string(from: end)
            }
            items.append(item)
            count += 1
        }
        groups.append(CalendarResult(calendarId: selection.id, occurrences: items))
    }
    guard selections.allSatisfy({store.calendar(withIdentifier: $0.key.calendar)?.key == $0.key})
    else { return incomplete }
    return Response(id: id, results: groups)
}

func readerReply(_ frame: Data, store: EKEventStore, access: () -> String) throws -> Data {
    let request = try JSONDecoder().decode(Request.self, from: frame)
    var response = autoreleasepool { query(request, store: store, access: access) }
    if access() != "fullAccess" { response = Response(id: request.id, status: "denied") }
    let result = try JSONEncoder().encode(response)
    if result.count > 4194304 {
        return try JSONEncoder().encode(Response(id: request.id, status: "too_large"))
    }
    return result
}

// Launch Services owns the permission identity. The CLI owns this private socket.
func serveReader(path: String) throws {
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    guard path.utf8.count < MemoryLayout.size(ofValue: address.sun_path) else { return }
    withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: path.utf8) }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return }
    let stream = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
    defer { try? stream.close() }
    let connected = withUnsafePointer(to: &address) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
            connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
        }
    }
    guard connected == 0 else { return }
    var uid = uid_t()
    var gid = gid_t()
    guard getpeereid(fd, &uid, &gid) == 0, uid == geteuid() else { return }
    let store = EKEventStore()
    var buffer = Data()
    while true {
        let chunk = stream.availableData
        guard !chunk.isEmpty else { return }
        // A socket read can contain part of a request or several complete requests.
        var remaining = chunk[...]
        while !remaining.isEmpty {
            let frame = remaining.prefix { $0 != 10 }
            guard buffer.count + frame.count < 262144 else { return }
            buffer.append(frame)
            remaining = remaining.dropFirst(frame.count)
            if remaining.isEmpty { break }
            remaining = remaining.dropFirst()
            var result = try readerReply(buffer, store: store, access: permission)
            buffer.removeAll(keepingCapacity: true)
            result.append(10)
            try stream.write(contentsOf: result)
        }
    }
}
