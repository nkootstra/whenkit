import AppKit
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

@MainActor @Test func existingAuthorizationNeverPromptsAgain() async {
    for status in ["fullAccess", "denied", "restricted", "unavailable"] {
        let reply = await Whenkit.authorize(status: { status }, confirm: {
            Issue.record("Unexpected confirmation")
            return false
        }, request: { Issue.record("Unexpected permission request") })
        #expect(reply.status == status)
        #expect(reply.counts == nil)
        #expect(reply.index == nil)
    }
}

@MainActor @Test func authorizationNeedsConfirmationAndUsesTheFinalSystemStatus() async {
    for initial in ["notDetermined", "writeOnly"] {
        let cancelled = await Whenkit.authorize(status: { initial }, confirm: { false },
                                                 request: { Issue.record("Request after cancellation") })
        #expect(cancelled.status == "cancelled")
        for final in ["fullAccess", "denied"] {
            var status = initial
            let reply = await Whenkit.authorize(status: { status }, confirm: { true }) {
                status = final
            }
            #expect(reply.status == final)
        }
        let failed = await Whenkit.authorize(status: { initial }, confirm: { true }) {
            throw ReadFailure.denied
        }
        #expect(failed.status == "unavailable")
    }
}

@MainActor @Test func calendarPermissionAlertRequiresContinue() {
    _ = NSApplication.shared
    for response in [NSApplication.ModalResponse.alertFirstButtonReturn, .alertSecondButtonReturn, .abort] {
        let confirmed = Whenkit.confirmAccess { alert in
            #expect(alert.buttons.map(\.title) == ["Continue", "Cancel"])
            #expect(alert.informativeText.contains("full access"))
            #expect(alert.informativeText.contains("does not change events"))
            return response
        }
        #expect(confirmed == (response == .alertFirstButtonReturn))
    }
}

@MainActor @Test func consentAlertRequiresExplicitApprovalAndMapsTheChosenCalendar() {
    _ = NSApplication.shared
    let request = Consent(name: "planner", alias: "Office", access: .details,
                          calendars: ["Work", "Work"])
    let missing = request.present { _ in .alertSecondButtonReturn }
    #expect(missing.status == "cancelled")
    for response in [NSApplication.ModalResponse.alertFirstButtonReturn, .alertSecondButtonReturn, .abort] {
        let reply = request.present { alert in
            #expect(alert.buttons.map(\.title) == ["Deny", "Allow Access"])
            #expect(alert.informativeText.contains("planner"))
            #expect(alert.informativeText.contains("Office"))
            #expect(alert.informativeText.contains("invitees"))
            #expect(alert.informativeText.contains("until revoked"))
            let menu = alert.accessoryView as? NSPopUpButton
            #expect(menu?.itemTitles == ["Choose a calendar", "1. Work", "2. Work"])
            menu?.selectItem(at: 2)
            return response
        }
        #expect(reply.index == (response == .alertSecondButtonReturn ? 1 : nil))
    }
}

@MainActor @Test func discoveryAlertOffersOnlyTheCalendarNameAndAccount() {
    _ = NSApplication.shared
    let request = Consent(name: "planner", alias: "Office", access: .discover, calendars: ["Work"])
    let reply = request.present { alert in
        #expect(alert.buttons.map(\.title) == ["Deny", "Share Name"])
        #expect(alert.informativeText == Consent.Access.discover.details)
        return .alertSecondButtonReturn
    }
    #expect(reply.status == "approved")
    #expect(reply.index == 0)
}
