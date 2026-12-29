import CryptoKit
import Foundation
import Security

/// What the phone keeps about its link: its own X25519 key and the computer it
/// paired with, both in the Keychain, available after first unlock and never
/// synced or backed up to another device.
enum LinkStore {
  private static let service = (Bundle.main.bundleIdentifier ?? "dev.tastecode.mobile") + ".link"
  private static let deviceKeyAccount = "device-key"
  private static let pairingAccount = "pairing"

  static func deviceKey() throws -> Curve25519.KeyAgreement.PrivateKey {
    if let data = try read(deviceKeyAccount) {
      return try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: data)
    }
    // A locked Keychain or a missing key must not silently change a paired phone's identity.
    guard try read(pairingAccount) == nil else { throw LinkStoreError.keychain(errSecItemNotFound) }
    let key = Curve25519.KeyAgreement.PrivateKey()
    try insert(deviceKeyAccount, key.rawRepresentation)
    return key
  }

  static func pairing() throws -> String? {
    guard let data = try read(pairingAccount) else { return nil }
    guard let json = String(data: data, encoding: .utf8) else { throw LinkStoreError.keychain(errSecDecode) }
    return json
  }

  static func setPairing(_ json: String) throws {
    try write(pairingAccount, Data(json.utf8))
  }

  static func forgetLastComputer() throws {
    // This service contains only the pairing list and the device key. Delete them together.
    let items = [kSecClass as String: kSecClassGenericPassword as String, kSecAttrService as String: service]
    let status = SecItemDelete(items as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw LinkStoreError.keychain(status) }
  }

  private static func query(_ account: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccount as String: account,
    ]
  }

  private static func read(_ account: String) throws -> Data? {
    var item = query(account)
    item[kSecReturnData as String] = true
    item[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: AnyObject?
    let status = SecItemCopyMatching(item as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess else { throw LinkStoreError.keychain(status) }
    guard let data = result as? Data else { throw LinkStoreError.keychain(errSecDecode) }
    return data
  }

  private static func write(_ account: String, _ data: Data) throws {
    let update = [kSecValueData as String: data]
    let status = SecItemUpdate(query(account) as CFDictionary, update as CFDictionary)
    if status == errSecSuccess { return }
    guard status == errSecItemNotFound else { throw LinkStoreError.keychain(status) }
    try insert(account, data)
  }

  private static func insert(_ account: String, _ data: Data) throws {
    var item = query(account)
    item[kSecValueData as String] = data
    item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    let added = SecItemAdd(item as CFDictionary, nil)
    guard added == errSecSuccess else { throw LinkStoreError.keychain(added) }
  }

}

enum LinkStoreError: Error, CustomStringConvertible {
  case keychain(OSStatus)

  var description: String {
    switch self {
    case .keychain(let status): return "The Keychain refused the link key (\(status))"
    }
  }
}
