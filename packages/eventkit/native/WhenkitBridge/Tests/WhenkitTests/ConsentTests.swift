import AppKit
import Testing
@testable import Whenkit

@Test func consentRequiresTheSelectedCalendarAndExplicitApproval() {
    let request = Consent(name: "planner", alias: "Office", access: .locations,
                          calendars: ["Work", "Home"])
    #expect(request.reply(selection: 0, approved: false).status == "cancelled")
    #expect(request.reply(selection: -1, approved: true).index == nil)
    #expect(request.reply(selection: 2, approved: true).index == nil)
    #expect(request.reply(selection: 1, approved: true).index == 1)
}

@Test func consentCannotApproveAnEmptyListOrReturnAnIndexOnDenial() {
    for access in [Consent.Access.discover, .busy, .titles, .locations, .everything] {
        let empty = Consent(name: "planner", alias: "Office", access: access, calendars: [])
        #expect(empty.reply(selection: 0, approved: true).status == "cancelled")
        let request = Consent(name: "planner", alias: "Office", access: access, calendars: ["Work"])
        #expect(request.reply(selection: 0, approved: false).index == nil)
        #expect(request.reply(selection: 0, approved: true).status == "approved")
    }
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
            #expect(alert.informativeText.contains("only with your approval"))
            return response
        }
        #expect(confirmed == (response == .alertFirstButtonReturn))
    }
}

@MainActor private func picker(_ alert: NSAlert) -> CalendarPicker? { alert.accessoryView as? CalendarPicker }

@MainActor private func pick(_ menu: NSPopUpButton, _ title: String) {
    menu.menu?.performActionForItem(at: menu.indexOfItem(withTitle: title))
}

private func consent(_ access: Consent.Access, _ calendars: [String] = ["Work", "Work", "Home"],
                     client: String? = nil) -> Consent {
    Consent(name: "planner", alias: "Office", access: access, calendars: calendars, client: client)
}

@MainActor @Test func oneQuestionGrantsExactlyTheRequestedAccess() {
    _ = NSApplication.shared
    for (access, words) in [(Consent.Access.busy, "No titles"), (.titles, "No locations"), (.locations, "No guests")] {
        for response in [NSApplication.ModalResponse.alertFirstButtonReturn, .alertThirdButtonReturn, .abort] {
            var shown = 0
            let reply = consent(access).present { alert in
                shown += 1
                #expect(alert.buttons.map(\.title) == ["Allow All 3 Calendars", "Choose Calendars…", "Don’t Allow"])
                #expect(alert.buttons.allSatisfy { $0.keyEquivalent != "\r" })
                #expect(alert.messageText.contains("“planner”"))
                #expect(alert.informativeText.contains("all 3 calendars"))
                #expect(alert.informativeText.contains(words))
                #expect(alert.informativeText.contains("can’t verify"))
                return response
            }
            #expect(shown == 1)
            #expect(reply.grants == (response == .alertFirstButtonReturn
                ? (0..<3).map { .init(index: $0, access: access) } : nil))
        }
    }
}

@MainActor @Test func choosingCalendarsStartsFromTheQuestionAndGrantsOnlyWhatIsTicked() {
    _ = NSApplication.shared
    for approve in [true, false] {
        let reply = consent(.busy).present { alert in
            guard let list = picker(alert) else { return .alertSecondButtonReturn }
            #expect(alert.buttons.map(\.title) == ["Allow 3 Calendars", "Don’t Allow"])
            #expect(alert.buttons.allSatisfy { $0.keyEquivalent != "\r" })
            #expect(alert.informativeText.contains("can’t verify"))
            #expect(list.levels == [1, 1, 1] && list.all.state == .on)
            list.boxes[0].performClick(nil)
            #expect(list.all.state == .mixed)
            #expect(alert.buttons[0].title == "Allow 2 Calendars")
            list.boxes[1].performClick(nil)
            #expect(alert.buttons[0].title == "Allow 1 Calendar")
            list.boxes[1].performClick(nil)
            pick(list.shared, "Titles")
            #expect(list.example.stringValue.contains("Dentist"))
            return approve ? .alertFirstButtonReturn : .alertSecondButtonReturn
        }
        #expect(reply.grants == (approve
            ? [.init(index: 1, access: .titles), .init(index: 2, access: .titles)] : nil))
    }
}

@MainActor @Test func eachCalendarCanHaveItsOwnAccess() {
    _ = NSApplication.shared
    let reply = consent(.busy).present { alert in
        guard let list = picker(alert) else { return .alertSecondButtonReturn }
        #expect(list.menus.map(\.isHidden) == [true, true, true])
        list.separate.performClick(nil)
        #expect(list.levels == [1, 1, 1] && list.shared.isHidden)
        list.boxes[1].performClick(nil)
        #expect(list.menus.map(\.isHidden) == [false, true, false])
        pick(list.menus[2], "Everything")
        return .alertFirstButtonReturn
    }
    #expect(reply.grants == [.init(index: 0, access: .busy), .init(index: 2, access: .everything)])
    // Going back to one level must not keep a hidden per-calendar choice.
    let shared = consent(.busy).present { alert in
        guard let list = picker(alert) else { return .alertSecondButtonReturn }
        list.separate.performClick(nil)
        pick(list.menus[2], "Everything")
        list.separate.performClick(nil)
        return .alertFirstButtonReturn
    }
    #expect(shared.grants == (0..<3).map { .init(index: $0, access: .busy) })
}

@MainActor @Test func everythingStartsEmptyAndCannotBeApprovedThatWay() {
    _ = NSApplication.shared
    let reply = consent(.everything).present { alert in
        #expect(picker(alert)?.levels == [0, 0, 0])
        #expect(alert.buttons[0].isEnabled == false)
        picker(alert)?.all.performClick(nil)
        #expect(picker(alert)?.levels == [4, 4, 4])
        #expect(picker(alert)?.example.stringValue.contains("private notes") == true)
        #expect(alert.buttons[0].isEnabled)
        picker(alert)?.all.performClick(nil)
        #expect(alert.buttons[0].isEnabled == false)
        return .alertFirstButtonReturn
    }
    #expect(reply.status == "cancelled")
    #expect(reply.grants == nil)
    #expect(consent(.busy, []).present { _ in .alertFirstButtonReturn }.status == "cancelled")
}

@MainActor @Test func aSingleCalendarIsNamedAndLongListsScroll() throws {
    _ = NSApplication.shared
    let reply = consent(.titles, ["Work"]).present { alert in
        #expect(alert.informativeText.contains("from Work"))
        return .alertFirstButtonReturn
    }
    let json = try #require(String(data: JSONEncoder().encode(reply.grants), encoding: .utf8))
    #expect(json.contains(#""access":"titles""#) && json.contains(#""index":0"#))
    _ = consent(.everything, (1...80).map { "Calendar \($0)" }).present { alert in
        #expect(picker(alert)?.boxes.count == 80)
        #expect((alert.accessoryView?.frame.height ?? 999) <= 460)
        return .alertSecondButtonReturn
    }
}

@MainActor @Test func consentNamesTheClientWhoseSettingsWillChange() throws {
    _ = NSApplication.shared
    let json = #"{"name":"planner","alias":"Office","access":"busy","calendars":["Work"],"client":"Claude Code"}"#
    let request = try JSONDecoder().decode(Consent.self, from: Data(json.utf8))
    _ = request.present { alert in
        #expect(alert.messageText == "Let Claude Code see when you’re busy, so it can find free time?")
        #expect(alert.informativeText.contains("added to Claude Code"))
        return .alertThirdButtonReturn
    }
}

@MainActor @Test func changingAccessStartsFromTheCurrentChoices() throws {
    _ = NSApplication.shared
    let json = #"{"name":"claude","alias":"Calendar","access":"busy","calendars":["Home","Work"],"client":"Claude Code","current":[null,"titles"]}"#
    let request = try JSONDecoder().decode(Consent.self, from: Data(json.utf8))
    for save in [true, false] {
        let reply = request.present { alert in
            #expect(alert.buttons.map(\.title) == ["Save", "Cancel"])
            #expect(!alert.informativeText.contains("will be added"))
            #expect(picker(alert)?.levels == [0, 2])
            #expect(picker(alert)?.separate.state == .off)
            return save ? .alertFirstButtonReturn : .alertSecondButtonReturn
        }
        #expect(reply.grants == (save ? [.init(index: 1, access: .titles)] : nil))
    }
}

@MainActor @Test func groupsReorderRowsButNotTheCalendarsTheyGrant() throws {
    _ = NSApplication.shared
    let json = ##"{"name":"claude","alias":"Calendar","access":"busy","calendars":["A — Work","B — Work","A — Home"],"rows":[{"group":"A","name":"Work","color":"#1badf8"},{"group":"B","name":"Work"},{"group":"A","name":"Home"}]}"##
    let reply = try JSONDecoder().decode(Consent.self, from: Data(json.utf8)).present { alert in
        guard let list = picker(alert) else { return .alertSecondButtonReturn }
        #expect(list.boxes.map { $0.title.split(separator: " ").last } == ["Work", "Work", "Home"])
        #expect(list.boxes[0].accessibilityLabel() == "A — Work")
        #expect(list.boxes[1].toolTip == "B — Work")
        list.boxes[1].performClick(nil)
        return .alertFirstButtonReturn
    }
    #expect(reply.grants?.map(\.index) == [0, 2])
}

@MainActor @Test func changingMixedAccessShowsEachLevel() {
    _ = NSApplication.shared
    var request = consent(.busy, client: "Claude Code")
    request.current = [.busy, nil, .everything]
    let reply = request.present { alert in
        #expect(picker(alert)?.separate.state == .on)
        return .alertFirstButtonReturn
    }
    #expect(reply.grants == [.init(index: 0, access: .busy), .init(index: 2, access: .everything)])
}

@MainActor @Test func discoveryAlertOffersOnlyTheCalendarNameAndAccount() {
    _ = NSApplication.shared
    let request = Consent(name: "planner", alias: "Office", access: .discover, calendars: ["Work"])
    let reply = request.present { alert in
        #expect(alert.buttons.map(\.title) == ["Deny", "Share Name"])
        #expect(alert.informativeText == Consent.discovery)
        return .alertSecondButtonReturn
    }
    #expect(reply.status == "approved")
    #expect(reply.index == 0)
}

@Test func calendarColorsBecomeHexOrNothing() {
    #expect(hexColor(NSColor(srgbRed: 27 / 255, green: 173 / 255, blue: 248 / 255, alpha: 1)) == "#1badf8")
    #expect(hexColor(nil) == nil)
}

@MainActor @Test func theQuestionWarnsAboutCalendarsThatAreNotConnected() {
    _ = NSApplication.shared
    for note in [nil, "No Google or Outlook calendar found."] {
        var request = consent(.busy)
        request.note = note
        let reply = request.present { alert in
            #expect(alert.informativeText.contains("No Google") == (note != nil))
            #expect(!alert.informativeText.contains("\n\n\n"))
            return .abort
        }
        // An unanswered window is aborted, which shares nothing.
        #expect(reply.status == "cancelled")
        #expect(reply.grants == nil)
    }
}
