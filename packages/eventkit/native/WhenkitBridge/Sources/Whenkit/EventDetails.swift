import EventKit
import Foundation

struct Participant: Encodable {
    let name: String?
    let email: String?
    let status: String?
    let role: String?
    let isCurrentUser: Bool

    init(_ person: EKParticipant) {
        self.init(name: person.name, address: person.url, status: person.participantStatus,
                  role: person.participantRole, isCurrentUser: person.isCurrentUser)
    }

    init(name: String?, address: URL, status: EKParticipantStatus, role: EKParticipantRole, isCurrentUser: Bool) {
        self.name = name
        email = address.scheme?.lowercased() == "mailto" ? address.path : nil
        self.isCurrentUser = isCurrentUser
        self.status = switch status {
        case .accepted: "accepted"
        case .declined: "declined"
        case .tentative: "tentative"
        case .pending: "pending"
        case .delegated: "delegated"
        default: nil
        }
        self.role = switch role {
        case .required: "required"
        case .optional: "optional"
        case .chair: "chair"
        case .nonParticipant: "nonParticipant"
        default: nil
        }
    }
}

struct EventDetails: Encodable {
    let organizer: Participant?
    let attendees: [Participant]?
    let notes: String?
    let eventUrl: String?

    init(_ event: EKEvent) {
        organizer = event.organizer.map(Participant.init)
        attendees = event.attendees?.map(Participant.init)
        notes = event.notes
        eventUrl = event.url?.absoluteString
    }
}
