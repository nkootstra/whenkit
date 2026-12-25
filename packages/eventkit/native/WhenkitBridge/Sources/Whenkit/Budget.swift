import AppKit

// How many changes an agent can make in an hour without asking. A confused agent should not get far.
struct Budget: Codable, Equatable {
    static let usual = 50
    private static let vault = Vault(service: "hourly-limit")

    // Zero means no limit.
    var most = usual
    var times = [Int64]()

    mutating func spend(_ count: Int, now: Int64) -> Bool {
        guard most > 0 else { return true }
        times.removeAll { $0 <= now - 3_600_000 || $0 > now }
        guard times.count + count <= most else { return false }
        times += Array(repeating: now, count: count)
        return true
    }

    // If the count cannot be saved, the window decides.
    static func spend(_ agent: String, _ count: Int) -> Bool {
        var budget: Budget = vault.read(agent) ?? Budget()
        guard budget.spend(count, now: Receipt.milliseconds(Date())) else { return false }
        return budget.most == 0 || vault.write(budget, agent, label: "changes without asking in the past hour")
    }

    static func text(_ agent: String?) -> String {
        let most = agent.flatMap { vault.read($0) as Budget? }?.most ?? usual
        return most == 0 ? "There is no hourly limit." : "After \(most) in an hour, Whenkit asks again."
    }

    static func remove(_ agent: String) { vault.remove(agent) }

    struct Request: Decodable {
        let agent: String
        let client: String
        let most: Int

        @MainActor func ask(save: (Budget, String) -> Bool = { vault.write($0, $1, label: "changes without asking in the past hour") },
                            run: (NSAlert) -> NSApplication.ModalResponse = { $0.runModal() }) -> Reply {
            guard most >= 0 else { return Reply(status: "failed") }
            let alert = NSAlert()
            alert.messageText = most == 0 ? "Let \(client) make changes without an hourly limit?"
                : "Let \(client) make \(most) changes an hour without asking?"
            alert.informativeText = "This applies only where you already let it work without asking. "
                + (most == 0 ? "A confused agent could then change many events before you notice." : "After that, Whenkit asks again.")
            alert.addButton(withTitle: most == 0 ? "Remove Limit" : "Set Limit").keyEquivalent = ""
            alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
            guard run(alert) == .alertFirstButtonReturn else { return Reply(status: "cancelled") }
            let times = (Budget.vault.read(agent) as Budget?)?.times ?? []
            return Reply(status: save(Budget(most: most, times: times), agent) ? "approved" : "failed")
        }
    }

    @MainActor static func answer(path: String) -> Reply {
        guard let data = FileManager.default.contents(atPath: path),
              let request = try? JSONDecoder().decode(Request.self, from: data) else { return Reply(status: "failed") }
        return Suggestion.waiting(path: path) { request.ask() }
    }
}
