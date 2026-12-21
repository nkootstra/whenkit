import Foundation
import Testing
@testable import Whenkit

@Test func locationRequiresAgendaAndExplicitPermission() throws {
    for agenda in [false, true] {
        for locations in [false, true] {
            let item = Occurrence(start: 1, end: 2, blocksTime: true,
                                  agenda: agenda, locations: locations,
                                  title: "Test title", location: "Test address",
                                  coordinates: Position(latitude: 52, longitude: 6))
            let json = String(decoding: try JSONEncoder().encode(item), as: UTF8.self)
            #expect(json.contains("Test title") == agenda)
            #expect(json.contains("Test address") == (agenda && locations))
            #expect(json.contains("latitude") == (agenda && locations))
        }
    }
}

@Test func restrictedFieldsAreNeverRead() {
    func forbidden<T>() -> T? {
        Issue.record("Read a restricted field")
        return nil
    }
    _ = Occurrence(start: 1, end: 2, blocksTime: true, agenda: false, locations: true,
                   title: forbidden(), location: forbidden(), coordinates: forbidden())
    _ = Occurrence(start: 1, end: 2, blocksTime: true, agenda: true, locations: false,
                   title: "Test", location: forbidden(), coordinates: forbidden())
}
