import Foundation
import CryptoKit

private extension Data {
  var url64: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
}

struct PushMessage: Codable {
  let chat, title, kind, event: String
  let issued: Double
  let sequence: Int64?

  static func open(_ text: String, key: Data, binding: Data) throws -> Self {
    guard text.count < 3000, let bytes = Data(base64Encoded: text),
      [589, 2125].contains(bytes.count), bytes.first == 1, binding.count == 32 else {
      throw CryptoKitError.incorrectParameterSize
    }
    let sender = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: bytes[1..<33])
    let secret = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: key)
      .sharedSecretFromKeyAgreement(with: sender)
    let symmetric = secret.hkdfDerivedSymmetricKey(using: SHA256.self, salt: bytes[33..<49],
      sharedInfo: Data("syntax-alert/1".utf8) + binding, outputByteCount: 32)
    let clear = try AES.GCM.open(AES.GCM.SealedBox(combined: Data(bytes.dropFirst(49))), using: symmetric)
    return try JSONDecoder().decode(Self.self, from: clear.prefix(while: { $0 != 0 }))
  }
}

func acceptsAlertTap(_ marker: String, current: String?, listed: Bool) -> Bool {
  !marker.isEmpty && marker == current && listed
}

struct AlertHistory: Codable {
  struct Mark: Codable { let number: Int64; let withdrawn: Bool }
  var marks: [String: Mark] = [:]
  mutating func accept(_ chat: String, _ number: Int64, withdrawn: Bool) -> Bool {
    guard number > (marks[chat]?.number ?? 0) else { return false }
    marks[chat] = Mark(number: number, withdrawn: withdrawn)
    if marks.count > 256, let oldest = marks.min(by: { $0.value.number < $1.value.number }) {
      marks.removeValue(forKey: oldest.key)
    }
    return true
  }
}

struct PendingRemovals: Codable {
  var receipts: [String: String] = [:]
  mutating func remember(owner: String, binding: Data) {
    let code = HMAC<SHA256>.authenticationCode(for: Data("syntax-remove/1".utf8), using: SymmetricKey(data: binding))
    receipts[Data(code).url64] = owner
  }
}

// Never discard the only copy of a cancellation receipt on a locked read.
func completeAlertRemoval(read: () throws -> (String, Data)?, remember: (String, Data) -> Void,
  erase: () -> Bool) -> Bool {
  do {
    if let (owner, binding) = try read() { remember(owner, binding) }
    return erase()
  } catch { return false }
}

// The relay and computer expire a grant after 14 days. Allow two days for
// clock differences, silent push delivery and another foreground retry.
private let grantRenewalAge: TimeInterval = 12 * 86_400

func canReuseAlertGrant(received: Date?, now: Date = Date()) -> Bool {
  guard let received else { return false }
  let age = now.timeIntervalSince(received)
  return age >= 0 && age < grantRenewalAge
}

func currentAttempt(_ attempt: String?, _ pending: String?, _ requested: Date?) -> Bool {
  guard let attempt, let requested else { return false }
  return pending == attempt && (-180...0).contains(requested.timeIntervalSinceNow)
}

#if os(iOS)
import Security
import UserNotifications

private enum AlertStore {
  static func query(_ name: String, shared: Bool = true) -> [String: Any]? {
    var query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: name, kSecAttrAccount as String: "current"]
    if shared {
      guard let group = Bundle.main.object(forInfoDictionaryKey: "SyntaxPushGroup") as? String,
        !group.isEmpty else { return nil }
      query[kSecAttrAccessGroup as String] = group
    }
    return query
  }

  enum AccessError: Error { case unavailable }

  static func checked<T: Decodable>(_ query: [String: Any]?) throws -> T? {
    guard var query else { throw AccessError.unavailable }
    query[kSecReturnData as String] = true
    var value: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &value)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = value as? Data else { throw AccessError.unavailable }
    return try JSONDecoder().decode(T.self, from: data)
  }

  static func read<T: Decodable>(_ query: [String: Any]?) -> T? { try? checked(query) }

  @discardableResult static func erase(_ query: [String: Any]?) -> Bool {
    guard let query else { return false }
    let status = SecItemDelete(query as CFDictionary)
    return status == errSecSuccess || status == errSecItemNotFound
  }

  static func save<T: Encodable>(_ item: T, _ query: [String: Any]?) -> Bool {
    guard var query, let data = try? JSONEncoder().encode(item) else { return false }
    let value = [kSecValueData as String: data]
    let status = SecItemUpdate(query as CFDictionary, value as CFDictionary)
    if status != errSecItemNotFound { return status == errSecSuccess }
    query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    query[kSecValueData as String] = data
    return SecItemAdd(query as CFDictionary, nil) == errSecSuccess
  }

  // The host and the extension are separate processes. Match the old revision
  // on update so a concurrent withdrawal cannot be overwritten by an older read.
  static func accept(_ message: PushMessage, chat: String) -> Bool {
    guard let query = query("syntax.alerts.history"), let number = message.sequence else { return false }
    for _ in 0..<3 {
      var read = query
      read[kSecReturnAttributes as String] = true
      read[kSecReturnData as String] = true
      var result: CFTypeRef?
      let status = SecItemCopyMatching(read as CFDictionary, &result)
      var match = query
      var history = AlertHistory()
      if status == errSecSuccess {
        guard let fields = result as? [String: Any], let revision = fields[kSecAttrLabel as String] as? String,
          let data = fields[kSecValueData as String] as? Data,
          let stored = try? JSONDecoder().decode(AlertHistory.self, from: data) else { return false }
        match[kSecAttrLabel as String] = revision
        history = stored
      } else if status != errSecItemNotFound { return false }
      guard history.accept(chat, number, withdrawn: message.kind == "withdraw"),
        let data = try? JSONEncoder().encode(history) else { return false }
      let change: [String: Any] = [kSecAttrLabel as String: UUID().uuidString, kSecValueData as String: data]
      if status == errSecItemNotFound {
        var add = query.merging(change) { _, value in value }
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        if SecItemAdd(add as CFDictionary, nil) == errSecSuccess { return true }
      } else if SecItemUpdate(match as CFDictionary, change as CFDictionary) == errSecSuccess { return true }
    }
    return false
  }
}

struct SharedAlert: Codable {
  let key, binding: Data
  let needs, finished: Bool
  let marker: String
  var computer: String?
  var name: String?

  private static var query: [String: Any]? { AlertStore.query("syntax.alerts.keys") }
  private static func records() throws -> [String: Self] {
    do { return try AlertStore.checked(query) ?? [:] }
    catch is DecodingError {
      guard let previous: Self = try AlertStore.checked(query) else { return [:] }
      return [previous.marker: previous]
    }
  }

  static func read(_ marker: String?) -> Self? {
    guard let marker else { return nil }
    return try? records()[marker]
  }

  static func removeLegacy(binding: Data) -> Bool {
    guard let stored = try? records() else { return false }
    guard let pair = stored.values.first(where: { $0.binding == binding }) else { return true }
    return update(nil, marker: pair.marker)
  }

  static func update(_ next: Self?, marker: String) -> Bool {
    guard var stored = try? records() else { return false }
    stored[marker] = next
    return stored.isEmpty ? AlertStore.erase(query) : AlertStore.save(stored, query)
  }

  // The relay cannot see a computer identifier. Only a verified message selects a record.
  static func matching(_ info: [AnyHashable: Any]) -> (Self, PushMessage)? {
    guard let stored = try? records() else { return nil }
    for pair in stored.values {
      if let message = pair.open(info) { return (pair, message) }
    }
    return nil
  }

  func identifier(_ chat: String) -> String {
    Data(HMAC<SHA256>.authenticationCode(for: Data(chat.utf8), using: SymmetricKey(data: binding))).url64
  }

  func open(_ info: [AnyHashable: Any]) -> PushMessage? {
    guard let text = info["ciphertext"] as? String,
      let message = try? PushMessage.open(text, key: key, binding: binding),
      abs(Date().timeIntervalSince1970 - message.issued / 1000) < 300 else { return nil }
    return message
  }
}

#if SYNTAX_EXTENSION
final class NotificationService: UNNotificationServiceExtension {
  private let lock = NSLock()
  private var finish: ((UNNotificationContent) -> Void)?
  private var fallback: UNNotificationContent?

  override func didReceive(_ request: UNNotificationRequest,
    withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
    lock.withLock {
      finish = handler
      fallback = request.content
    }
    guard let (pair, message) = SharedAlert.matching(request.content.userInfo),
      message.kind != "withdraw",
      AlertStore.accept(message, chat: pair.identifier(message.chat)),
      message.kind == "finished" ? pair.finished : pair.needs,
      let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
      complete(nil)
      return
    }
    switch message.kind {
    case "approval": content.body = "Needs your approval"
    case "input": content.body = "Needs your answer"
    case "failed": content.body = "Stopped with an error"
    case "finished": content.body = "Chat finished"
    default: complete(nil); return
    }
    content.title = message.title
    content.subtitle = pair.name ?? ""
    content.userInfo = ["chat": message.chat, "event": message.event, "kind": message.kind,
      "switch": message.kind == "finished" ? "alerts.finished" : "alerts.needs",
      "issued": message.issued, "sequence": message.sequence ?? 0, "pairing": pair.marker]
    if let computer = pair.computer {
      content.userInfo["computer"] = computer
      content.userInfo["switch"] = (message.kind == "finished" ? "alerts.finished." : "alerts.needs.") + computer
    }
    complete(content)
  }

  private func complete(_ content: UNNotificationContent?) {
    let handler = lock.withLock { defer { finish = nil }; return finish }
    if let result = content ?? fallback { handler?(result) }
  }

  override func serviceExtensionTimeWillExpire() { complete(nil) }
}
#else
import UIKit

@MainActor
struct PushPair: Codable {
  let owner, deviceId, relay: String
  let key, binding: Data
  var grant, tokenHash, pendingHash, attempt: String?
  var received, requested: Date?
  var submitted = false
  var needs, finished: Bool
  private static var query: [String: Any]? { AlertStore.query("syntax.alerts.registration", shared: false) }
  var marker: String?

  static func records() throws -> [String: Self] {
    do { return try AlertStore.checked(query) ?? [:] }
    catch is DecodingError {
      guard let previous: Self = try AlertStore.checked(query) else { return [:] }
      return [previous.owner: previous]
    }
  }

  static func read() -> Self? { try? checked() }
  static func checked() throws -> Self? {
    guard let owner = AppModel.shared.link?.cacheOwner else { return nil }
    return try records()[owner]
  }

  static func erase(_ owner: String) -> Bool {
    guard var stored = try? records() else { return false }
    let previous = stored.removeValue(forKey: owner)
    // Keep the registration until its shared key has gone, so removal can be retried.
    if let marker = previous?.marker {
      guard SharedAlert.update(nil, marker: marker) else { return false }
    } else if let previous {
      guard SharedAlert.removeLegacy(binding: previous.binding) else { return false }
    }
    if stored.isEmpty {
      return AlertStore.erase(AlertStore.query("syntax.alerts.history")) && AlertStore.erase(query)
    }
    return AlertStore.save(stored, query)
  }

  func save() -> Bool {
    guard let link = AppModel.shared.link, owner == link.cacheOwner, let marker = ClosedAlerts.marker,
      var stored = try? Self.records() else { return false }
    var next = self
    next.marker = marker
    stored[owner] = next
    guard AlertStore.save(stored, Self.query) else { return false }
    return SharedAlert.update(SharedAlert(key: key, binding: binding, needs: needs, finished: finished,
      marker: marker, computer: owner, name: link.computerName), marker: marker)
  }
}

@MainActor
final class ClosedAlerts {
  static let shared = ClosedAlerts()
  static let changed = Notification.Name("SyntaxPushChanged")
  private let defaults = UserDefaults.standard
  private let preference = "alerts.closed.owner"
  private var owner: String? { AppModel.shared.link?.cacheOwner }
  private var enabledOwners: Set<String> {
    get {
      if let old = defaults.string(forKey: preference) { return [old] }
      return Set(defaults.stringArray(forKey: preference) ?? [])
    }
    set { defaults.set(Array(newValue), forKey: preference) }
  }
  var enabled: Bool { owner.map { enabledOwners.contains($0) } ?? false }
  private var lastOwner: String?
  private struct Status: Decodable {
    let relay: String?
    let registered: Bool
    let deviceId: String
  }
  static var marker: String? {
    guard let link = AppModel.shared.link, let owner = link.cacheOwner, link.paired,
      link.phoneKey != "Unavailable" else { return nil }
    return Data(SHA256.hash(data: Data((owner + ":" + link.phoneKey).utf8))).url64
  }
  private var renewal: Task<Void, Never>?
  private var cleanup: Task<Void, Never>?
  private let pendingErase = "alerts.erasePending"

  private func finishErase() -> Bool {
    var pending = Set(defaults.stringArray(forKey: pendingErase) ?? [])
    if defaults.bool(forKey: pendingErase) {
      guard let legacy = try? PushPair.records() else { return false }
      pending.formUnion(legacy.keys)
    }
    for key in Array(pending) {
      let done = completeAlertRemoval(
        read: { try PushPair.records()[key].map { ($0.owner, $0.binding) } },
        remember: { removals.remember(owner: $0, binding: $1) },
        erase: { PushPair.erase(key) })
      if done { pending.remove(key) }
    }
    if pending.isEmpty { defaults.removeObject(forKey: pendingErase) }
    else { defaults.set(Array(pending), forKey: pendingErase) }
    return pending.isEmpty
  }

  private func retryErase() {
    guard !finishErase(), cleanup == nil else { return }
    cleanup = Task {
      defer { cleanup = nil }
      for delay in [1, 3, 10] {
        try? await Task.sleep(for: .seconds(delay))
        if finishErase() {
          if let owner { await drain(owner) }
          return
        }
      }
    }
  }

  private var removals: PendingRemovals {
    get {
      guard let data = defaults.data(forKey: "alerts.removals") else { return PendingRemovals() }
      return (try? JSONDecoder().decode(PendingRemovals.self, from: data)) ?? PendingRemovals()
    }
    set { defaults.set(try? JSONEncoder().encode(newValue), forKey: "alerts.removals") }
  }
  private func drain(_ owner: String) async {
    for (proof, computer) in removals.receipts where computer == owner {
      guard self.owner == owner, AppModel.shared.link?.phase == .open else { return }
      do {
        _ = try await AppModel.shared.request(["type": "push.unregister", "owner": owner, "proof": proof])
        removals.receipts.removeValue(forKey: proof)
      } catch { return }
    }
  }
  private var status: Status?
  private var registration: URLSessionDataTask?
  private var waiting: String?
  private var generation = 0
  private var confirmedUntil = Date.distantPast
  private(set) var ready: Bool {
    get {
      enabled && AppModel.shared.link?.phase == .open && confirmedUntil > Date()
    }
    set { confirmedUntil = newValue ? Date(timeIntervalSinceNow: 13 * 86400) : .distantPast }
  }
  private(set) var note = "Connect to your computer to check alerts." {
    didSet { NotificationCenter.default.post(name: Self.changed, object: nil) }
  }
  var available: Bool { status?.relay != nil && AppModel.shared.link?.phase == .open }
  private var active: Bool { UIApplication.shared.applicationState == .active }

  func set(_ on: Bool) {
    if on, !finishErase() {
      note = deviceCopy("Unlock this iPhone to finish removing the old alerts.")
      retryErase()
      return
    }
    if on, available, let owner {
      enabledOwners.insert(owner)
      sync()
    } else {
      reset()
      if let owner { Task { await drain(owner) } }
      note = "Choose which alerts you want above."
    }
  }

  func reset() {
    renewal?.cancel()
    generation += 1
    registration?.cancel()
    registration = nil
    waiting = nil
    ready = false
    if let owner, enabledOwners.remove(owner) != nil {
      if enabledOwners.isEmpty { UIApplication.shared.unregisterForRemoteNotifications() }
      var pending = Set(defaults.stringArray(forKey: pendingErase) ?? [])
      pending.insert(owner)
      defaults.set(Array(pending), forKey: pendingErase)
    }
    retryErase()
  }

  func forget() async {
    let previous = owner
    reset()
    if let previous, AppModel.shared.link?.phase == .open {
      await drain(previous)
    }
  }

  func link(_ link: LinkView) {
    retryErase()
    AlertStore.erase(AlertStore.query("syntax.alerts.v1"))
    ready = false
    renewal?.cancel()
    if lastOwner != owner {
      lastOwner = owner
      registration?.cancel()
      waiting = nil
    }
    if link.revoked == true { reset() }
    generation += 1
    status = nil
    if link.paired && link.phase == .open { sync() }
    else { note = "Connect to your computer to check alerts." }
  }

  func sync(front: Bool? = nil) {
    retryErase()
    if front == nil { ready = false }
    if front == nil, enabled, var saved = PushPair.read() {
      saved.needs = defaults.bool(forKey: ChatAlerts.needs)
      saved.finished = defaults.bool(forKey: ChatAlerts.finished)
      _ = saved.save()
    }
    guard let owner, AppModel.shared.link?.phase == .open else { return }
    generation += 1
    let revision = generation
    let foreground = front ?? active
    Task {
      await drain(owner)
      guard generation == revision else { return }
      if enabled {
        renewal?.cancel()
        renewal = Task {
          try? await Task.sleep(for: .seconds(3600))
          if !Task.isCancelled { self.sync() }
        }
      }
      let result = try? await AppModel.shared.request(Status.self,
        ["type": "push.status", "owner": owner, "foreground": foreground])
      guard generation == revision, owner == self.owner else { return }
      status = result
      guard let result, let relay = result.relay else {
        ready = false
        note = "Alerts while closed are not set up on this computer."
        return
      }
      guard enabled else {
        if result.registered { AppModel.shared.send(["type": "push.unregister", "owner": owner]) }
        note = "Choose which alerts you want above."
        return
      }
      guard finishErase() else { return }
      var pair: PushPair?
      do { pair = try PushPair.checked() }
      catch { ready = false; note = deviceCopy("Unlock this iPhone to check alerts."); return }
      if let pair, pair.owner != owner || pair.deviceId != result.deviceId || pair.relay != relay {
        set(false)
        note = "The computer or delivery service changed. Turn alerts on again to use it."
        return
      }
      if pair == nil {
        pair = PushPair(owner: owner, deviceId: result.deviceId, relay: relay,
          key: Curve25519.KeyAgreement.PrivateKey().rawRepresentation,
          binding: SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }, needs: false, finished: false)
        ready = false
        waiting = nil
      }
      guard var pair else { return }
      pair.needs = defaults.bool(forKey: ChatAlerts.needs)
      pair.finished = defaults.bool(forKey: ChatAlerts.finished)
      if (!result.registered && pair.submitted) || !canReuseAlertGrant(received: pair.received) {
        pair.grant = nil
        pair.submitted = false
        ready = false
      }
      guard pair.save() else { ready = false; note = "Could not save the alert key."; return }
      if let grant = pair.grant, let key = try? Curve25519.KeyAgreement.PrivateKey(rawRepresentation: pair.key) {
        do {
          _ = try await AppModel.shared.request(["type": "push.register", "owner": owner,
            "deviceId": result.deviceId, "grant": grant, "binding": pair.binding.url64,
            "publicKey": key.publicKey.rawRepresentation.url64, "needs": pair.needs, "finished": pair.finished])
          guard generation == revision else { return }
          if var current = PushPair.read(), current.grant == grant {
            current.submitted = true
            _ = current.save()
          }
          ready = true
          note = "Keep Syntax open on your computer."
        } catch {
          guard generation == revision else { return }
          ready = false
          note = "Could not save alerts. Reconnect and try again."
        }
      } else {
        note = deviceCopy("Waiting for Apple to confirm this iPhone.")
      }
      if foreground { UIApplication.shared.registerForRemoteNotifications() }
    }
  }

  func token(_ data: Data) {
    guard enabled, var pair = PushPair.read(), pair.owner == owner, pair.relay == status?.relay,
      let url = URL(string: pair.relay + "/v1/register"),
      url.scheme == "https" || (url.scheme == "http" && ["127.0.0.1", "[::1]"].contains(url.host)),
      let environment = Bundle.main.object(forInfoDictionaryKey: "SyntaxPushEnvironment") as? String else { return }
    let token = data.map { String(format: "%02x", $0) }.joined()
    let hash = SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
    if pair.tokenHash == hash, pair.grant != nil, canReuseAlertGrant(received: pair.received) { return }
    guard waiting == nil || pair.pendingHash != hash else { return }
    registration?.cancel()
    let attempt = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    pair.attempt = attempt
    pair.pendingHash = hash
    pair.requested = Date()
    guard pair.save() else { failed(); return }
    waiting = attempt
    var request = URLRequest(url: url, timeoutInterval: 8)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try? JSONEncoder().encode(["token": token, "environment": environment, "attempt": attempt])
    let session = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
    registration = session.dataTask(with: request) { _, response, _ in
      session.finishTasksAndInvalidate()
      Task { @MainActor in
        guard self.waiting == attempt else { return }
        if (response as? HTTPURLResponse)?.statusCode != 202 { self.failed(); return }
        try? await Task.sleep(for: .seconds(60))
        if self.waiting == attempt { self.failed() }
      }
    }
    registration?.resume()
  }

  func failed() {
    waiting = nil
    if enabled { note = deviceCopy("Could not confirm this iPhone. Open Syntax again to retry.") }
  }

  func receive(_ info: [AnyHashable: Any]) async -> UIBackgroundFetchResult {
    if var pair = PushPair.read(), enabledOwners.contains(pair.owner), let grant = info["grant"] as? String, let hash = info["tokenHash"] as? String,
      hash == pair.pendingHash, currentAttempt(info["attempt"] as? String, pair.attempt, pair.requested),
      (80...768).contains(grant.utf8.count) {
      pair.pendingHash = nil
      pair.attempt = nil
      pair.submitted = false
      pair.grant = grant
      pair.tokenHash = hash
      pair.received = Date()
      guard pair.save() else { return .failed }
      waiting = nil
      sync()
      return .newData
    }
    guard let (shared, message) = SharedAlert.matching(info), message.kind == "withdraw",
      AlertStore.accept(message, chat: shared.identifier(message.chat)) else { return .noData }
    let center = UNUserNotificationCenter.current()
    let delivered = await center.deliveredNotifications()
    center.removeDeliveredNotifications(withIdentifiers: delivered.compactMap {
      let data = $0.request.content.userInfo
      guard data["chat"] as? String == message.chat,
        data["pairing"] as? String == shared.marker, (data["sequence"] as? Int64 ?? 0) <= (message.sequence ?? 0) else { return nil }
      return $0.request.identifier
    })
    return .newData
  }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

extension EntrySubscriber {
  public func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
    ClosedAlerts.shared.token(token)
  }
  public func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    ClosedAlerts.shared.failed()
  }
  public func application(_ application: UIApplication, didReceiveRemoteNotification info: [AnyHashable: Any],
    fetchCompletionHandler done: @escaping (UIBackgroundFetchResult) -> Void) {
    Task { @MainActor in done(await ClosedAlerts.shared.receive(info)) }
  }
}
#endif
#endif
