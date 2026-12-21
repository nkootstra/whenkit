import Testing
@testable import Whenkit

@Test func consentRequiresTheSelectedCalendarAndExplicitApproval() {
    let request = Consent(name: "planner", alias: "Office", access: .travel,
                          calendars: ["Work", "Home"])
    #expect(request.reply(selection: 0, approved: false).status == "cancelled")
    #expect(request.reply(selection: -1, approved: true).index == nil)
    #expect(request.reply(selection: 2, approved: true).index == nil)
    #expect(request.reply(selection: 1, approved: true).index == 1)
    #expect(request.access.details.contains("coordinates"))
    #expect(Consent.Access.busy.details.contains("No titles or locations"))
}

@Test func consentCannotApproveAnEmptyListOrReturnAnIndexOnDenial() {
    for access in [Consent.Access.discover, .busy, .agenda, .travel, .details] {
        let empty = Consent(name: "planner", alias: "Office", access: access, calendars: [])
        #expect(empty.reply(selection: 0, approved: true).status == "cancelled")
        let request = Consent(name: "planner", alias: "Office", access: access, calendars: ["Work"])
        #expect(request.reply(selection: 0, approved: false).index == nil)
        #expect(request.reply(selection: 0, approved: true).status == "approved")
    }
    #expect(Consent.Access.details.details.contains("invitees"))
    #expect(Consent.Access.details.details.contains("notes"))
    #expect(Consent.Access.discover.details.contains("No events"))
    #expect(Consent.Access.agenda.details.contains("No locations"))
}
