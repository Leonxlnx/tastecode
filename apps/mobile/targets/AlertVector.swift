import Foundation

@main
struct AlertVector {
  struct Vector: Decodable {
    let key, binding: Data
    let ciphertext: String
  }

  static func main() throws {
    let vectors = try JSONDecoder().decode([Vector].self, from: FileHandle.standardInput.readDataToEndOfFile())
    precondition(acceptsAlertTap("this", current: "this", listed: true))
    precondition(!acceptsAlertTap("old", current: "this", listed: true))
    precondition(!acceptsAlertTap("this", current: "this", listed: false))
    var queue = PendingRemovals()
    enum Locked: Error { case unavailable }
    precondition(!completeAlertRemoval(read: { throw Locked.unavailable },
      remember: { _, _ in fatalError() }, erase: { fatalError() }))
    precondition(!completeAlertRemoval(read: { ("computer", vectors[0].binding) },
      remember: { queue.remember(owner: $0, binding: $1) }, erase: { false }))
    precondition(completeAlertRemoval(read: { ("computer", vectors[0].binding) },
      remember: { queue.remember(owner: $0, binding: $1) }, erase: { true }))
    precondition(completeAlertRemoval(read: { nil }, remember: { _, _ in fatalError() }, erase: { true }))
    let saved = try JSONEncoder().encode(queue)
    let restored = try JSONDecoder().decode(PendingRemovals.self, from: saved)
    precondition(restored.receipts == queue.receipts && restored.receipts.count == 1)
    precondition(!currentAttempt("late", "current", Date()))
    precondition(!currentAttempt("current", "current", Date(timeIntervalSinceNow: -200)))
    precondition(currentAttempt("current", "current", Date()))
    let received = Date(timeIntervalSince1970: 1_700_000_000)
    let renewal = received.addingTimeInterval(12 * 86_400)
    precondition(!canReuseAlertGrant(received: nil, now: renewal))
    precondition(canReuseAlertGrant(received: received, now: renewal.addingTimeInterval(-1)))
    precondition(!canReuseAlertGrant(received: received, now: renewal))
    precondition(!canReuseAlertGrant(received: received, now: renewal.addingTimeInterval(1)))
    for skew: TimeInterval in [-300, 300] {
      let phoneTime = received.addingTimeInterval(skew)
      precondition(canReuseAlertGrant(received: phoneTime, now: renewal.addingTimeInterval(-600)))
      precondition(!canReuseAlertGrant(received: phoneTime, now: renewal.addingTimeInterval(600)))
      precondition(!canReuseAlertGrant(received: phoneTime, now: received.addingTimeInterval(14 * 86_400)))
    }
    var history = AlertHistory()
    precondition(history.accept("chat", 2, withdrawn: true))
    precondition(!history.accept("chat", 1, withdrawn: false))
    precondition(history.accept("chat", 3, withdrawn: false))
    precondition(!history.accept("chat", 3, withdrawn: false))
    for n in 4...300 { _ = history.accept(String(n), Int64(n), withdrawn: false) }
    precondition(history.marks.count == 256)
    let results = vectors.map { try? PushMessage.open($0.ciphertext, key: $0.key, binding: $0.binding) }
    FileHandle.standardOutput.write(try JSONEncoder().encode(results))
  }
}
