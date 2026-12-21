import Testing
@testable import Whenkit

@Test func duplicateNamesDoNotChangeSelection() throws {
    let a = CalendarKey(source: "A", calendar: "1")
    let b = CalendarKey(source: "B", calendar: "2")
    let calendars = [a: ("Home", 1), b: ("Home", 0)]
    let counts = try readCounts([b, a], from: calendars) { $0.1 }
    #expect(counts == [0, 1])
}

@Test func incompleteSelectionNeverQueries() {
    let a = CalendarKey(source: "A", calendar: "1")
    let b = CalendarKey(source: "B", calendar: "1")
    for selection in [[], [a], [a, a], [a, b]] {
        #expect(throws: ReadFailure.incomplete) {
            try readCounts(selection, from: [a: 1]) { _ in
                Issue.record("Unexpected query")
                return 0
            }
        }
    }
}
