import EventKit

// A timed event, or whole days in the current time zone.
struct EventTime: Equatable {
    let from: Date
    let to: Date
    let allDay: Bool
    // The place whose clock the event follows. Without one, it follows this Mac.
    var zone: TimeZone?

    init(from: Date, to: Date, allDay: Bool) { (self.from, self.to, self.allDay) = (from, to, allDay) }

    init?(start: Int64?, end: Int64?, days: [String]?) {
        if let days {
            guard days.count == 2, let first = Self.day(days[0]), let last = Self.day(days[1]), last >= first
            else { return nil }
            (from, to, allDay) = (first, last, true)
        } else {
            guard let start, let end, end > start else { return nil }
            from = Date(timeIntervalSince1970: Double(start) / 1000)
            to = Date(timeIntervalSince1970: Double(end) / 1000)
            allDay = false
        }
    }

    static func day(_ text: String, in zone: TimeZone? = nil) -> Date? {
        let parts = text.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone ?? .current
        return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    static func text(day: Date) -> String {
        let parts = Calendar.current.dateComponents([.year, .month, .day], from: day)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    func text(locale: Locale = .current, zone: TimeZone = .current) -> String {
        let format = DateIntervalFormatter()
        format.locale = locale
        format.timeZone = zone
        format.dateTemplate = allDay ? "EEEEdMMMMyyyy" : "EEEEdMMMMyyyyjmm"
        let text = format.string(from: from, to: to) + (allDay ? ", all day" : "")
        // The owner's own time comes first. The other one is what stays fixed.
        guard let place = self.zone, !allDay, place.identifier != zone.identifier else { return text }
        format.timeZone = place
        format.dateTemplate = "EEEjmm"
        return text + "\n" + format.string(from: from, to: to) + ", " + placeName(place) + " time"
    }

    func apply(to event: EKEvent) {
        event.isAllDay = allDay
        if !allDay { event.timeZone = zone ?? .current }
        event.startDate = from
        event.endDate = to
    }

    // For the owner's eyes only. The reply never says what overlaps.
    func overlaps(in store: EKEventStore, except own: String? = nil) -> [String] {
        let until = allDay ? Calendar.current.date(byAdding: .day, value: 1, to: to) ?? to : to
        let predicate = store.predicateForEvents(withStart: from, end: until, calendars: nil)
        return store.events(matching: predicate).filter { event in
            guard !event.isAllDay, event.availability != .free, event.status != .canceled,
                  let start = event.startDate, let end = event.endDate else { return false }
            if let own, event.eventIdentifier == own { return false }
            let declined = event.attendees?.contains { $0.isCurrentUser && $0.participantStatus == .declined } == true
            return !declined && start < until && end > from
        }.map { $0.title ?? "Untitled event" }
    }
}

func placeName(_ zone: TimeZone) -> String {
    zone.identifier.split(separator: "/").last.map { $0.replacingOccurrences(of: "_", with: " ") } ?? zone.identifier
}

struct Repeat: Decodable {
    static let ordinals = [1: "first", 2: "second", 3: "third", 4: "fourth", -1: "last"]

    let every: String
    var interval: Int?
    // Sunday is 1, as in EventKit.
    var on: [Int]?
    var until: String?
    var times: Int?
    // With months: which of these weekdays. The last one is -1.
    var nth: Int?

    func rule(in zone: TimeZone? = nil) -> EKRecurrenceRule? {
        let kinds: [String: EKRecurrenceFrequency] = ["day": .daily, "week": .weekly, "month": .monthly, "year": .yearly]
        let step = interval ?? 1
        // EventKit raises an exception for a day it does not know.
        guard let kind = kinds[every], step > 0, on == nil || every == "week" || (nth != nil && every == "month"),
              nth == nil || (Self.ordinals[nth!] != nil && on?.count == 1 && every == "month"),
              on?.allSatisfy({ (1...7).contains($0) }) ?? true else { return nil }
        let days = on?.compactMap { EKWeekday(rawValue: $0).map { EKRecurrenceDayOfWeek($0, weekNumber: nth ?? 0) } }
        var end: EKRecurrenceEnd?
        if let until {
            var calendar = Calendar(identifier: .gregorian)
            calendar.timeZone = zone ?? .current
            guard let day = EventTime.day(until, in: zone), let next = calendar.date(byAdding: .day, value: 1, to: day)
            else { return nil }
            end = EKRecurrenceEnd(end: next.addingTimeInterval(-1))
        } else if let times {
            guard times > 0 else { return nil }
            end = EKRecurrenceEnd(occurrenceCount: times)
        }
        return EKRecurrenceRule(recurrenceWith: kind, interval: step, daysOfTheWeek: days, daysOfTheMonth: nil,
                                monthsOfTheYear: nil, weeksOfTheYear: nil, daysOfTheYear: nil, setPositions: nil, end: end)
    }

    func text(locale: Locale = .current) -> String {
        let step = interval ?? 1
        var text = "Repeats every " + (step == 1 ? every : "\(step) \(every)s")
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = locale
        if let on, !on.isEmpty {
            text += (nth.flatMap { Self.ordinals[$0] }.map { " on the \($0) " } ?? " on ") + on.filter { (1...7).contains($0) }.map { calendar.weekdaySymbols[$0 - 1] }.joined(separator: ", ")
        }
        if let until, let day = EventTime.day(until) {
            return text + ", until " + day.formatted(Date.FormatStyle(date: .long, time: .omitted, locale: locale))
        }
        return text + (times.map { ", \($0) times" } ?? ", with no end")
    }
}

func reminderText(_ minutes: Int) -> String {
    guard minutes > 0 else { return "Reminder at the start" }
    let format = DateComponentsFormatter()
    format.allowedUnits = [.day, .hour, .minute]
    format.unitsStyle = .full
    return "Reminder " + (format.string(from: Double(minutes) * 60) ?? "\(minutes) minutes") + " before"
}
