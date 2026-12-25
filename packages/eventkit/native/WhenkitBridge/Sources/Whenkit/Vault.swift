import Foundation
import Security

// Choices the owner made in a window. The keychain ties them to this signed app, while any agent
// with a shell can edit the settings files.
struct Vault {
    let service: String

    private func item(_ account: String) -> [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: "nl.nkootstra.whenkit." + service, kSecAttrAccount: account]
    }

    func read<T: Decodable>(_ account: String) -> T? {
        // macOS offers to unlock an item another program made. Never ask, so a planted one is refused.
        guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess else { return nil }
        var query = item(account)
        query[kSecReturnData] = true
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data
        else { return nil }
        return try? JSONDecoder().decode(T.self, from: data)
    }

    // macOS lets a newer build of the app change an item but not delete it, so empty it first.
    @discardableResult func remove(_ account: String) -> Bool {
        SecKeychainSetUserInteractionAllowed(false)
        let query = item(account) as CFDictionary
        let emptied = SecItemUpdate(query, [kSecValueData: Data()] as CFDictionary)
        let deleted = SecItemDelete(query)
        return [emptied, deleted].contains { $0 == errSecSuccess || $0 == errSecItemNotFound }
    }

    func write<T: Codable & Equatable>(_ value: T, _ account: String, label: String) -> Bool {
        SecKeychainSetUserInteractionAllowed(false)
        guard let data = try? JSONEncoder().encode(value) else { return false }
        let values: [CFString: Any] = [kSecValueData: data, kSecAttrLabel: "Whenkit: " + label]
        if SecItemUpdate(item(account) as CFDictionary, values as CFDictionary) == errSecItemNotFound {
            SecItemAdd(item(account).merging(values) { $1 } as CFDictionary, nil)
        }
        return read(account) == value
    }
}
