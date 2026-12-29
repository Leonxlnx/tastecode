import CryptoKit
import Foundation
import Network
import zlib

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
    let hosts: [String]?
    let transport: String?
    let deflate: Bool?
    let batch: Bool?
    let token: String?
    let sequence: Int?
    let resumed: Bool?
  }

  var onState: ([String: Any]) -> Void = { _ in }
  var onBetterPath: () -> Void = {}
  var onFrames: (Int, [String]) -> Void = { _, _ in }

  private let queue = DispatchQueue(label: "dev.tastecode.link")
  /// Callbacks leave the link's queue, so a handler may call `send` or `connect` right away.
  private let callbacks = DispatchQueue(label: "dev.tastecode.link.callbacks")
  // An endpoint with no route says nothing about other networks. Only the
  // default path can tell us that the phone itself is offline.
  private let network = NWPathMonitor()
  private var offline = false

  init() {
    network.pathUpdateHandler = { [weak self] path in
      self?.offline = path.status == .unsatisfied && path.unsatisfiedReason == .notAvailable
    }
    network.start(queue: queue)
  }

  deinit { network.cancel() }

  private var attempt = 0
  private var candidates: [Candidate] = []
  private var failures: [(host: String, error: String, code: String)] = []
  private var active: Candidate?
  private var pending: [String] = []
  private var pendingBytes = 0
  private var flushScheduled = false

  private static let staggerMs = 180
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

  func cancelRead(_ id: String) {
    queue.async { [weak self] in
      guard let self, let active = self.active, active.parts, let session = active.session else { return }
      do {
        let marker = try session.send.encrypt(Data([254]) + Data(id.utf8))
        self.sendBinary(marker, to: active, attempt: self.attempt)
      } catch {
        self.close(active, reason: "The link could not encrypt a message", code: "encrypt")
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
    var timeout: DispatchWorkItem?
    var startedAt = DispatchTime.now()
    var parts = false
    var deflate = false
    var buffer = PhoneParts()
    var incoming = Data()
    var lastProgress = DispatchTime.now()
    var started = false
    var finished = false

    init(host: String, url: URL, makeInitiator: @escaping () -> NoiseInitiator, hello: Data) {
      self.host = host
      self.url = url
      self.makeInitiator = makeInitiator
      self.hello = hello
    }

    func cancel() {
      timeout?.cancel()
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
    tcp.connectionTimeout = 20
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

  // Measure each route separately. A slow but successful upgrade or IK
  // exchange buys another full interval for the next part of the handshake.
  private func arm(_ candidate: Candidate, attempt current: Int, exchanges: Int) {
    candidate.timeout?.cancel()
    let elapsed = Int((DispatchTime.now().uptimeNanoseconds - candidate.startedAt.uptimeNanoseconds) / 1_000_000)
    let wait = exchanges == 0 ? 20_000 : max(12_000, min(30_000, elapsed / exchanges * 10))
    let work = DispatchWorkItem { [weak self, weak candidate] in
      guard let self, let candidate, self.attempt == current, !candidate.finished else { return }
      self.fail(candidate, attempt: current, error: "The computer did not answer in time", code: "timeout")
    }
    candidate.timeout = work
    queue.asyncAfter(deadline: .now() + .milliseconds(wait), execute: work)
  }

  private func start(_ candidate: Candidate, attempt current: Int) {
    guard !candidate.started, !candidate.finished else { return }
    candidate.startedAt = .now()
    candidate.started = true
    arm(candidate, attempt: current, exchanges: 0)
    candidate.connection.stateUpdateHandler = { [weak self, weak candidate] state in
      guard let self, let candidate, self.attempt == current else { return }
      switch state {
      case .ready:
        self.arm(candidate, attempt: current, exchanges: 1)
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
          self.arm(candidate, attempt: current, exchanges: 2)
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
        guard answer.v == 1 else {
          self.fail(candidate, attempt: current, error: Self.refusal("update_required"), code: "update_required")
          return
        }
        guard answer.ok else {
          self.refused(candidate, code: answer.error ?? "refused")
          return
        }
        guard let id = answer.deviceId, !id.isEmpty, let name = answer.serverName, !name.isEmpty else {
          throw NoiseError.authenticationFailed
        }
        self.win(candidate, attempt: current, deviceId: id, serverName: name, answer: answer)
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

  private func win(_ candidate: Candidate, attempt current: Int, deviceId: String, serverName: String, answer: Answer) {
    candidate.parts = answer.transport == "parts1"
    candidate.deflate = candidate.parts && answer.deflate == true
    candidate.finished = true
    active = candidate
    candidate.timeout?.cancel()
    candidate.connection.betterPathUpdateHandler = { [weak self, weak candidate] better in
      guard let self, let candidate, better, self.active === candidate else { return }
      self.callbacks.async { [onBetterPath = self.onBetterPath] in onBetterPath() }
    }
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
      "hosts": answer.hosts ?? [],
      "token": answer.token ?? "",
      "sequence": answer.sequence ?? 0,
      "resumed": answer.resumed ?? false,
      "deflate": candidate.deflate,
      "batch": candidate.parts && answer.batch == true,
      "rtt": Int((DispatchTime.now().uptimeNanoseconds - candidate.startedAt.uptimeNanoseconds) / 3_000_000),
    ])
    receive(candidate, attempt: current)
  }

  private func fail(_ candidate: Candidate, attempt current: Int, error: String, code: String) {
    guard !candidate.finished else { return }
    let code = failureCode(code, for: candidate)
    candidate.cancel()
    failures.append((candidate.host, error, code))
    guard attempt == current, active == nil else { return }
    if let next = candidates.first(where: { !$0.started && !$0.finished }) {
      start(next, attempt: current)
      return
    }
    guard candidates.allSatisfy({ $0.finished }) else { return }
    candidates = []
    // Prefer a key mismatch or a permissions error to a generic network failure.
    let ranked = failures.sorted { Self.rank($0.code) > Self.rank($1.code) }
    let best = ranked.first ?? (candidate.host, error, code)
    report(["attempt": current, "state": "failed", "host": best.host, "error": best.error, "code": best.code])
  }

  private func receive(_ candidate: Candidate, attempt current: Int) {
    candidate.connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self, weak candidate] content, context, complete, error in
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
        guard let content, let session = candidate.session,
          candidate.incoming.count + content.count <= NoiseCipher.maxWireBytes else {
          throw NoiseError.invalidLength
        }
        candidate.incoming.append(content)
        let now = DispatchTime.now()
        if now.uptimeNanoseconds - candidate.lastProgress.uptimeNanoseconds >= 1_000_000_000 {
          candidate.lastProgress = now
          // An empty batch is progress only. Never expose unauthenticated bytes.
          self.callbacks.async { [onFrames = self.onFrames] in onFrames(current, []) }
        }
        if complete {
          guard metadata?.opcode == .binary else { throw NoiseError.authenticationFailed }
          let raw = try session.receive.decrypt(candidate.incoming)
          candidate.incoming = Data()
          if candidate.parts && raw == Data([254]) {
            candidate.buffer = PhoneParts()
          } else if candidate.parts && raw.first == 255 {
            let frame = try candidate.buffer.append(raw, deflate: candidate.deflate)
            self.sendBinary(try session.send.encrypt(Data([255])), to: candidate, attempt: current)
            if let frame { self.enqueue(frame, bytes: frame.utf8.count, attempt: current) }
          } else {
            guard let frame = String(data: raw, encoding: .utf8) else { throw NoiseError.authenticationFailed }
            self.enqueue(frame, bytes: raw.count, attempt: current)
          }
        }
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
    if frame.hasPrefix("{\"id\":") || pending.count >= 64 || pendingBytes >= 256 * 1024 {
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
    let code = failureCode(code, for: candidate)
    active = nil
    candidates = []
    candidate.cancel()
    // Deliver complete authenticated replies before the close event on the same callback queue.
    flush()
    report(["attempt": attempt, "state": "closed", "host": candidate.host, "error": reason, "code": code])
  }

  private func cancelAll() {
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

  private func failureCode(_ code: String, for candidate: Candidate) -> String {
    switch code {
    case "network", "unreachable", "not_found", "timeout":
      if let path = candidate.connection.currentPath, path.status == .unsatisfied,
        path.unsatisfiedReason == .localNetworkDenied { return "local_network_denied" }
      if offline { return "offline" }
      if code == "timeout", candidate.initiator != nil || candidate.session != nil {
        return "link_timeout"
      }
    default: break
    }
    return code
  }

  private static func rank(_ code: String) -> Int {
    switch code {
    case "update_required": return 6
    case "wrong_computer": return 5
    case "closed", "refused", "link_timeout": return 4
    case "offline": return 3
    case "local_network_denied": return 2
    case "timeout", "unreachable", "not_found": return 1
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
    // kDNSServiceErr_PolicyDenied: iOS says so outright when it blocks a .local name for want of permission.
    case .dns(let status) where status == -65570: return "local_network_denied"
    case .posix(.ECONNRESET), .posix(.EPIPE), .posix(.ECONNABORTED): return "closed"
    case .posix(.ECONNREFUSED): return "refused"
    case .posix(.ETIMEDOUT): return "timeout"
    case .posix(.ENETUNREACH), .posix(.EHOSTUNREACH), .posix(.ENETDOWN): return "unreachable"
    case .dns: return "not_found"
    default: return "network"
    }
  }

  private static func describe(_ error: NWError) -> String {
    switch code(error) {
    case "local_network_denied": return "Syntax may not use the local network. Allow it in Settings › Privacy › Local Network."
    case "refused": return "The computer is not accepting phone links. Is Syntax running with phone access on?"
    case "timeout": return "The computer did not answer."
    case "unreachable": return "The computer is not reachable from this network."
    case "not_found": return "The computer's address could not be found on this network."
    default: return error.localizedDescription
    }
  }
}

/// "parts1" is negotiated in the encrypted hello. The first byte cannot
/// begin UTF-8. A plain frame between parts is delivered immediately.
struct PhoneParts {
  private static let keys = [
    "id", "type", "threadId", "turnId", "itemId", "createdAt", "updatedAt", "status",
    "provider", "title", "running", "event", "seq", "item", "text", "role", "name",
    "attachments", "path", "model", "pinned", "unread", "agent", "accountId", "data",
    "channel", "sequence", "result", "events", "projectId", "connectionId",
  ].map { Data(("\"" + $0 + "\":").utf8) }
  private var bytes = Data()

  private var inflater: PhoneInflater?

  mutating func append(_ raw: Data, deflate: Bool = false) throws -> String? {
    guard (3...4098).contains(raw.count), raw.first == 255, raw[1] < 6 else {
      throw NoiseError.invalidLength
    }
    let flags = raw[1]
    if flags & 4 != 0 {
      guard deflate, bytes.isEmpty else { throw NoiseError.invalidLength }
      var payload = raw.dropFirst(2)
      if inflater == nil {
        inflater = try PhoneInflater(header: payload)
        payload = payload.dropFirst(8)
      }
      let frame = try inflater?.consume(payload, last: flags & 1 != 0)
      if frame != nil { inflater = nil }
      return frame
    }
    guard inflater == nil else { throw NoiseError.invalidLength }
    var part = Data()
    if flags & 2 == 0 {
      part = raw.dropFirst(2)
    } else {
      for byte in raw.dropFirst(2) {
        if byte == 0 { throw NoiseError.invalidLength }
        if byte <= 31 { part.append(Self.keys[Int(byte) - 1]) }
        else { part.append(byte) }
        guard part.count <= 4096 else { throw NoiseError.invalidLength }
      }
    }
    guard bytes.count + part.count <= 64 * 1024 * 1024 else { throw NoiseError.invalidLength }
    bytes.append(part)
    if flags & 1 == 0 { return nil }
    guard let text = String(data: bytes, encoding: .utf8) else { throw NoiseError.authenticationFailed }
    bytes = Data()
    return text
  }
}

/// One raw DEFLATE stream per authenticated reply, on the link queue. Neither
/// the claimed size nor the compressed input controls the scratch allocation.
private final class PhoneInflater {
  private let stream = UnsafeMutablePointer<z_stream>.allocate(capacity: 1)
  private let expected: Int
  private var remaining: Int
  private let padding: Int
  private var output = Data()
  private var scratch = [UInt8](repeating: 0, count: 16 * 1024)

  init(header: Data) throws {
    guard header.count >= 8 else {
      stream.deallocate()
      throw NoiseError.invalidLength
    }
    expected = header.prefix(4).reduce(0) { ($0 << 8) | Int($1) }
    remaining = header.dropFirst(4).prefix(4).reduce(0) { ($0 << 8) | Int($1) }
    padding = (256 - (remaining + 8) % 256) % 256
    stream.initialize(to: z_stream())
    guard expected <= 64 * 1024 * 1024, remaining > 0, remaining + padding + 8 < expected,
      inflateInit2_(stream, -MAX_WBITS, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size)) == Z_OK
    else { throw NoiseError.invalidLength }
  }

  deinit {
    if stream.pointee.state != nil { inflateEnd(stream) }
    stream.deinitialize(count: 1)
    stream.deallocate()
  }

  func consume(_ data: Data, last: Bool) throws -> String? {
    guard last ? data.count == remaining + padding : data.count < remaining else {
      throw NoiseError.invalidLength
    }
    let count = min(data.count, remaining)
    remaining -= count
    try data.withUnsafeBytes { input in
      stream.pointee.next_in = UnsafeMutablePointer(mutating: input.bindMemory(to: Bytef.self).baseAddress)
      stream.pointee.avail_in = uInt(count)
      defer { stream.pointee.next_in = nil }
      repeat {
        let status = scratch.withUnsafeMutableBufferPointer { buffer -> Int32 in
          stream.pointee.next_out = buffer.baseAddress
          stream.pointee.avail_out = uInt(buffer.count)
          defer { stream.pointee.next_out = nil }
          return inflate(stream, Z_NO_FLUSH)
        }
        let produced = scratch.count - Int(stream.pointee.avail_out)
        guard output.count + produced <= expected else { throw NoiseError.invalidLength }
        output.append(contentsOf: scratch.prefix(produced))
        if status == Z_STREAM_END {
          guard last, stream.pointee.avail_in == 0, output.count == expected else {
            throw NoiseError.invalidLength
          }
          return
        }
        guard status == Z_OK else { throw NoiseError.invalidLength }
      } while stream.pointee.avail_in > 0 || last
    }
    if !last { return nil }
    guard let text = String(data: output, encoding: .utf8) else { throw NoiseError.invalidLength }
    return text
  }
}
