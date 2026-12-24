import CryptoKit
import Foundation
import Network

/// The encrypted link to one computer.
///
/// `connect` races every address the computer gave (its local name, LAN and
/// tailnet addresses), staggered while a connection is pending. The first
/// computer to prove its key and accept the phone wins. The caller handles
/// reconnection after `failed` or `closed`.
final class LinkClient {
  private struct Answer: Decodable {
    let v: Int
    let ok: Bool
    let deviceId: String?
    let serverName: String?
    let error: String?
  }

  var onState: ([String: Any]) -> Void = { _ in }
  var onFrames: (Int, [String]) -> Void = { _, _ in }

  private let queue = DispatchQueue(label: "dev.tastecode.link")
  /// Callbacks leave the link's queue, so a handler may call `send` or `connect` right away.
  private let callbacks = DispatchQueue(label: "dev.tastecode.link.callbacks")
  private var attempt = 0
  private var candidates: [Candidate] = []
  private var failures: [(host: String, error: String, code: String)] = []
  private var active: Candidate?
  private var pending: [String] = []
  private var pendingBytes = 0
  private var flushScheduled = false
  private var deadline: DispatchWorkItem?

  private static let staggerMs = 180
  private static let handshakeTimeout: DispatchTimeInterval = .seconds(10)
  private static let maxHandshakeBytes = 4096

  /// Starts a new attempt and returns its number; events for older attempts are never sent.
  func connect(
    serverKey: Data,
    hosts: [String],
    port: UInt16,
    hello: Data,
    deviceKey: Curve25519.KeyAgreement.PrivateKey? = nil
  ) throws -> Int {
    guard port != 0, serverKey.count == 32, (1...16).contains(hosts.count),
      hello.count <= Self.maxHandshakeBytes - 16 else { throw NoiseError.invalidLength }
    let staticKey = try deviceKey ?? LinkStore.deviceKey()
    return queue.sync { () -> Int in
      cancelAll()
      attempt += 1
      let current = attempt
      failures = []
      let unique = hosts.reduce(into: [String]()) { list, host in
        if !host.isEmpty && !list.contains(host) { list.append(host) }
      }
      let endpoints = unique.compactMap { host -> (host: String, url: URL)? in
        let valid = host.utf8.count <= 253 && host.allSatisfy {
          $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == ".")
        }
        guard valid,
          let url = URL(string: "ws://\(host):\(port)/link"), url.host?.lowercased() == host.lowercased() else { return nil }
        return (host, url)
      }
      guard !endpoints.isEmpty else {
        report(["attempt": current, "state": "failed", "code": "no_address", "error": "No address to reach the computer"])
        return current
      }
      for (index, endpoint) in endpoints.enumerated() {
        let candidate = Candidate(
          host: endpoint.host,
          url: endpoint.url,
          makeInitiator: { NoiseInitiator(staticKey: staticKey, remoteStatic: serverKey) },
          hello: hello
        )
        candidates.append(candidate)
        queue.asyncAfter(deadline: .now() + .milliseconds(index * Self.staggerMs)) { [weak self, weak candidate] in
          guard let self, let candidate, self.attempt == current, self.active == nil else { return }
          self.start(candidate, attempt: current)
        }
      }
      let timeout = DispatchWorkItem { [weak self] in
        guard let self, self.attempt == current, self.active == nil else { return }
        for candidate in self.candidates where !candidate.finished {
          self.fail(candidate, attempt: current, error: "The computer did not answer in time", code: "timeout")
        }
      }
      deadline = timeout
      queue.asyncAfter(deadline: .now() + Self.handshakeTimeout, execute: timeout)
      return current
    }
  }

  func send(_ frame: String) -> Bool {
    queue.sync { () -> Bool in
      guard let active, let session = active.session else { return false }
      do {
        let message = try session.send.encrypt(Data(frame.utf8))
        sendBinary(message, to: active, attempt: attempt)
        return true
      } catch {
        close(active, reason: "The link could not encrypt a message", code: "encrypt")
        return false
      }
    }
  }

  func close() {
    queue.sync {
      attempt += 1
      cancelAll()
    }
  }

  // MARK: - Candidates

  private final class Candidate {
    let host: String
    let url: URL
    lazy var connection = LinkClient.connection(url: url)
    var makeInitiator: (() -> NoiseInitiator)?
    var initiator: NoiseInitiator?
    var hello: Data
    var session: NoiseSession?
    var started = false
    var finished = false

    init(host: String, url: URL, makeInitiator: @escaping () -> NoiseInitiator, hello: Data) {
      self.host = host
      self.url = url
      self.makeInitiator = makeInitiator
      self.hello = hello
    }

    func cancel() {
      finished = true
      guard started else { return }
      connection.stateUpdateHandler = nil
      connection.cancel()
    }
  }

  private static func connection(url: URL) -> NWConnection {
    let websocket = NWProtocolWebSocket.Options()
    websocket.autoReplyPing = true
    websocket.maximumMessageSize = NoiseCipher.maxWireBytes
    let tcp = NWProtocolTCP.Options()
    tcp.noDelay = true
    tcp.connectionTimeout = 6
    let parameters = NWParameters(tls: nil, tcp: tcp)
    parameters.defaultProtocolStack.applicationProtocols.insert(websocket, at: 0)
    return NWConnection(to: .url(url), using: parameters)
  }

  private func sendBinary(_ data: Data, to candidate: Candidate, attempt current: Int) {
    let metadata = NWProtocolWebSocket.Metadata(opcode: .binary)
    let context = NWConnection.ContentContext(identifier: "frame", metadata: [metadata])
    candidate.connection.send(content: data, contentContext: context, isComplete: true,
      completion: .contentProcessed { [weak self, weak candidate] error in
        guard let self, let candidate, let error, self.attempt == current else { return }
        if self.active === candidate {
          self.close(candidate, reason: Self.describe(error), code: Self.code(error))
        } else {
          self.fail(candidate, attempt: current, error: Self.describe(error), code: Self.code(error))
        }
      })
  }

  private func start(_ candidate: Candidate, attempt current: Int) {
    guard !candidate.started, !candidate.finished else { return }
    candidate.started = true
    candidate.connection.stateUpdateHandler = { [weak self, weak candidate] state in
      guard let self, let candidate, self.attempt == current else { return }
      switch state {
      case .ready:
        self.handshake(candidate, attempt: current)
      case .waiting(let error), .failed(let error):
        if candidate === self.active {
          self.close(candidate, reason: Self.describe(error), code: Self.code(error))
        } else {
          self.fail(candidate, attempt: current, error: Self.describe(error), code: Self.code(error))
        }
      case .cancelled:
        if candidate === self.active { self.close(candidate, reason: "The link closed", code: "closed") }
      default:
        break
      }
    }
    candidate.connection.start(queue: queue)
  }

  private func handshake(_ candidate: Candidate, attempt current: Int) {
    guard !candidate.finished, let initiator = candidate.makeInitiator?() else { return }
    candidate.makeInitiator = nil
    candidate.initiator = initiator
    let first: Data
    do {
      first = try initiator.writeMessage1(payload: Data())
    } catch {
      fail(candidate, attempt: current, error: "The pairing key is not valid", code: "bad_key")
      return
    }
    sendBinary(first, to: candidate, attempt: current)
    receiveHandshake(candidate, attempt: current)
  }

  private func receiveHandshake(_ candidate: Candidate, attempt current: Int) {
    candidate.connection.receiveMessage { [weak self, weak candidate] content, context, complete, error in
      guard let self, let candidate, self.attempt == current, !candidate.finished else { return }
      let metadata = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata
      if error == nil && (metadata?.opcode == .ping || metadata?.opcode == .pong) {
        self.receiveHandshake(candidate, attempt: current)
        return
      }
      guard error == nil, complete, metadata?.opcode == .binary, let content, content.count <= Self.maxHandshakeBytes else {
        self.fail(candidate, attempt: current, error: error.map(Self.describe) ?? "The computer closed the link", code: error.map(Self.code) ?? "closed")
        return
      }
      do {
        if let initiator = candidate.initiator {
          let (payload, session) = try initiator.readMessage2(content)
          candidate.initiator = nil
          guard payload.isEmpty else {
            self.refused(candidate, code: "update_required")
            return
          }
          // Neither the device name nor the one-time code goes into replayable IK early data.
          candidate.session = session
          let hello = try session.send.encrypt(candidate.hello)
          candidate.hello = Data()
          self.sendBinary(hello, to: candidate, attempt: current)
          self.receiveHandshake(candidate, attempt: current)
          return
        }
        guard let session = candidate.session else { throw NoiseError.authenticationFailed }
        let answer = try JSONDecoder().decode(Answer.self, from: session.receive.decrypt(content))
        guard answer.v == 1 else { throw NoiseError.authenticationFailed }
        guard answer.ok else {
          self.refused(candidate, code: answer.error ?? "refused")
          return
        }
        guard let id = answer.deviceId, !id.isEmpty, let name = answer.serverName, !name.isEmpty else {
          throw NoiseError.authenticationFailed
        }
        self.win(candidate, attempt: current, deviceId: id, serverName: name)
      } catch {
        // Only the computer holding the pinned key can answer; anything else is not it.
        self.fail(candidate, attempt: current, error: "Something else answered at this address", code: "wrong_computer")
      }
    }
  }

  /// Only a response authenticated by the pinned key can stop the other attempts.
  private func refused(_ candidate: Candidate, code: String) {
    cancelAll()
    report(["attempt": attempt, "state": "failed", "host": candidate.host, "error": Self.refusal(code), "code": code])
  }

  private func win(_ candidate: Candidate, attempt current: Int, deviceId: String, serverName: String) {
    candidate.finished = true
    active = candidate
    deadline?.cancel()
    for other in candidates where other !== candidate {
      other.cancel()
    }
    candidates = [candidate]
    report([
      "attempt": current,
      "state": "open",
      "host": candidate.host,
      "deviceId": deviceId,
      "serverName": serverName,
    ])
    receive(candidate, attempt: current)
  }

  private func fail(_ candidate: Candidate, attempt current: Int, error: String, code: String) {
    guard !candidate.finished else { return }
    candidate.cancel()
    failures.append((candidate.host, error, code))
    guard attempt == current, active == nil else { return }
    if let next = candidates.first(where: { !$0.started && !$0.finished }) {
      start(next, attempt: current)
      return
    }
    guard candidates.allSatisfy({ $0.finished }) else { return }
    candidates = []
    deadline?.cancel()
    // Prefer a key mismatch or a permissions error to a generic network failure.
    let ranked = failures.sorted { Self.rank($0.code) > Self.rank($1.code) }
    let best = ranked.first ?? (candidate.host, error, code)
    report(["attempt": current, "state": "failed", "host": best.host, "error": best.error, "code": best.code])
  }

  private func receive(_ candidate: Candidate, attempt current: Int) {
    candidate.connection.receiveMessage { [weak self, weak candidate] content, context, complete, error in
      guard let self, let candidate, self.active === candidate else { return }
      if let error {
        self.close(candidate, reason: Self.describe(error), code: Self.code(error))
        return
      }
      let metadata = context?.protocolMetadata(definition: NWProtocolWebSocket.definition)
        as? NWProtocolWebSocket.Metadata
      if metadata?.opcode == .close {
        self.close(candidate, reason: "The computer closed the link", code: "closed")
        return
      }
      if metadata?.opcode == .ping || metadata?.opcode == .pong {
        self.receive(candidate, attempt: current)
        return
      }
      do {
        guard complete, let content, metadata?.opcode == .binary, let session = candidate.session,
          let frame = String(data: try session.receive.decrypt(content), encoding: .utf8) else {
          throw NoiseError.authenticationFailed
        }
        self.enqueue(frame, bytes: content.count, attempt: current)
      } catch {
        self.close(candidate, reason: "The link failed an integrity check", code: "integrity")
        return
      }
      self.receive(candidate, attempt: current)
    }
  }

  private func enqueue(_ frame: String, bytes: Int, attempt current: Int) {
    pending.append(frame)
    pendingBytes += bytes
    // Keep batches small even when a large history reply arrives during a burst.
    if pending.count >= 64 || pendingBytes >= 256 * 1024 {
      flush()
      return
    }
    guard !flushScheduled else { return }
    flushScheduled = true
    // Streamed replies arrive as hundreds of small frames; hand them over in batches.
    queue.asyncAfter(deadline: .now() + .milliseconds(8)) { [weak self] in
      guard let self, self.attempt == current else { return }
      self.flushScheduled = false
      self.flush()
    }
  }

  private func flush() {
    guard !pending.isEmpty else { return }
    let frames = pending
    pending = []
    pendingBytes = 0
    callbacks.async { [onFrames, attempt] in onFrames(attempt, frames) }
  }

  private func close(_ candidate: Candidate, reason: String, code: String) {
    guard active === candidate else { return }
    active = nil
    candidates = []
    candidate.cancel()
    // Deliver complete authenticated replies before the close event on the same callback queue.
    flush()
    report(["attempt": attempt, "state": "closed", "host": candidate.host, "error": reason, "code": code])
  }

  private func cancelAll() {
    deadline?.cancel()
    deadline = nil
    for candidate in candidates { candidate.cancel() }
    candidates = []
    active = nil
    pending = []
    pendingBytes = 0
    flushScheduled = false
  }

  private func report(_ event: [String: Any]) {
    let onState = self.onState
    callbacks.async { onState(event) }
  }

  // MARK: - Errors in words

  private static func rank(_ code: String) -> Int {
    switch code {
    case "wrong_computer": return 3
    case "local_network_denied": return 2
    case "refused", "timeout": return 1
    default: return 0
    }
  }

  private static func refusal(_ code: String) -> String {
    switch code {
    case "update_required": return "Update the desktop app to connect."
    case "not_paired": return "This computer no longer knows this phone. Pair again."
    case "pairing_expired": return "The pairing code has expired or was already used. Show a new one."
    case "disabled": return "Phone access is turned off on the computer."
    default: return "The computer refused the link."
    }
  }

  private static func code(_ error: NWError) -> String {
    switch error {
    case .dns(let status) where status == -65570: return "local_network_denied"
    case .posix(.ECONNREFUSED): return "refused"
    case .posix(.ETIMEDOUT): return "timeout"
    case .posix(.ENETUNREACH), .posix(.EHOSTUNREACH), .posix(.ENETDOWN): return "unreachable"
    case .dns: return "not_found"
    default: return "network"
    }
  }

  private static func describe(_ error: NWError) -> String {
    switch code(error) {
    case "local_network_denied": return "TasteCode may not use the local network. Allow it in Settings › Privacy › Local Network."
    case "refused": return "The computer is not accepting phone links. Is TasteCode running with phone access on?"
    case "timeout": return "The computer did not answer."
    case "unreachable": return "The computer is not reachable from this network."
    case "not_found": return "The computer's address could not be found on this network."
    default: return error.localizedDescription
    }
  }
}
