import CryptoKit
import Foundation

struct PendingWrite<Value> {
  let id = UUID()
  let value: Value
  var attempts = 0

  mutating func complete(_ revision: UUID, success: Bool) -> Bool {
    guard revision == id else { return false }
    if !success { attempts += 1 }
    return success
  }
}

// The first photos belong to the send. Anything typed or attached while it
// waits is a separate draft, kept even when the computer confirms delivery.
struct DraftSubmission: Codable, Equatable {
  let id: String
  // Empty only while a new chat is being created. No prompt has gone out yet.
  var threadId: String
  let key: String
  let text: String
  let paths: [String]
  // Older drafts staged only uploaded photos. Offline photos have no path yet.
  var photoCount: Int?
  var stagedPhotos: Int { max(0, photoCount ?? paths.count) }
  var checking = true

  func matches(_ text: String, _ paths: [String]) -> Bool {
    self.text == text && self.paths == paths
  }
}

struct DraftRecord: Codable {
  struct Photo: Codable {
    let jpeg: Data
    let path: String?
  }
  var text: String
  var photos: [Photo]
  var commitFiles: [String]?
  var submission: DraftSubmission?
  var uncertain: Bool?

  mutating func resolve(_ received: Bool?) {
    guard var sent = submission, sent.checking else { return }
    submission = nil
    if received == true {
      photos = Array(photos.dropFirst(sent.stagedPhotos))
    } else {
      text = [sent.text, text].filter { !$0.isEmpty }.joined(separator: "\n\n")
      if received == nil { uncertain = true }
      else {
        sent.checking = false
        submission = sent
      }
    }
  }

  mutating func removeSubmission() {
    guard let send = submission else { return }
    if !send.checking && send.matches(text.trimmingCharacters(in: .whitespacesAndNewlines), photos.compactMap(\.path)) {
      text = ""
      photos = []
    } else if send.checking {
      resolve(true)
    }
    submission = nil
  }

  func write(to file: URL) throws {
    let empty = text.isEmpty && photos.isEmpty && submission == nil
    try DraftFile.write(empty ? nil : PropertyListEncoder().encode(self), to: file)
  }

  static func read(_ file: URL) throws -> Self {
    try PropertyListDecoder().decode(Self.self, from: Data(contentsOf: file))
  }
}

enum DraftFile {
  static func commit(_ path: String, _ branch: String?) -> String {
    "commit:\(path.utf8.count):\(path):" + (branch.map { "branch:" + $0 } ?? "detached")
  }

  static func name(_ key: String) -> String {
    SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  static func url(_ key: String, in directory: URL) -> URL {
    let extra = key.hasPrefix("new:") || key.hasPrefix("commit:") ? ".draft" : ""
    return directory.appending(path: name(key) + extra)
  }

  static func submissions(in directory: URL) -> [DraftSubmission] {
    struct Header: Decodable { let submission: DraftSubmission? }
    let entries = (try? FileManager.default.contentsOfDirectory(at: directory,
      includingPropertiesForKeys: nil)) ?? []
    return entries.compactMap { file in
      guard file.pathExtension.isEmpty || file.pathExtension == "draft",
        let data = try? Data(contentsOf: file, options: .mappedIfSafe),
        let saved = try? PropertyListDecoder().decode(Header.self, from: data).submission,
        url(saved.key, in: directory).lastPathComponent == file.lastPathComponent else { return nil }
      return saved
    }
  }

  static func keepComputers(in root: URL, keys: [String]) {
    removeUnpaired(in: root, keeping: Set(keys.map(name)))
  }

  static func removeOtherComputers(in root: URL, keeping directory: URL?) {
    removeUnpaired(in: root, keeping: Set([directory?.lastPathComponent].compactMap { $0 }))
  }

  private static func removeUnpaired(in root: URL, keeping names: Set<String>) {
    let folders = (try? FileManager.default.contentsOfDirectory(at: root,
      includingPropertiesForKeys: nil)) ?? []
    for folder in folders where !names.contains(folder.lastPathComponent) {
      try? FileManager.default.removeItem(at: folder)
    }
  }

  static func migrate(_ key: String, in directory: URL) throws {
    guard key.hasPrefix("new:"), key != "new:" else { return }
    let old = directory.appending(path: name("new:"))
    let target = url(key, in: directory)
    if FileManager.default.fileExists(atPath: old.path), !FileManager.default.fileExists(atPath: target.path) {
      try FileManager.default.moveItem(at: old, to: target)
    }
  }

  static func write(_ data: Data?, to file: URL) throws {
    let manager = FileManager.default
    guard let data else {
      do { try manager.removeItem(at: file) } catch CocoaError.fileNoSuchFile {}
      return
    }
    var folder = file.deletingLastPathComponent()
    #if os(macOS)
    try manager.createDirectory(at: folder, withIntermediateDirectories: true)
    #else
    try manager.createDirectory(at: folder, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.complete])
    #endif
    var flags = URLResourceValues()
    flags.isExcludedFromBackup = true
    try folder.setResourceValues(flags)
    #if os(macOS)
    // The host-side storage checks run without iOS file protection.
    try data.write(to: file, options: .atomic)
    #else
    try data.write(to: file, options: [.atomic, .completeFileProtection])
    #endif
  }
}

#if canImport(UIKit)
import UIKit
import BackgroundTasks
import Observation

@Observable
@MainActor
final class Drafts {
  static let shared = Drafts()
  struct Snapshot {
    var text: String
    var images: [PendingImage]
    var commitFiles: [String]?
    var submission: DraftSubmission?
    var uncertain = false

    mutating func resolve(_ received: Bool?) {
      guard let send = submission else { return }
      var record = DraftRecord(text: text, photos: [], submission: send)
      record.resolve(received)
      if received == true { images = Array(images.dropFirst(send.stagedPhotos)) }
      text = record.text
      submission = record.submission
      uncertain = record.uncertain == true
    }
  }

  private let disk = DispatchQueue(label: "phone.drafts", qos: .utility)
  private let root = URL.applicationSupportDirectory.appending(path: "Drafts", directoryHint: .isDirectory)
  private(set) var computer: String?
  private var sending: Set<String> = []
  private var firstMessages: [String: String] = [:]
  private var recovering: [String: Task<Bool?, Error>] = [:]

  struct Receipt: Decodable { let received: Bool? }

  func check(_ send: DraftSubmission) async throws -> Bool? {
    guard let owner = computer else { throw CancellationError() }
    if try await PhoneQueue.shared.contains(send.id, on: owner) { return true }
    if send.threadId.isEmpty { return false }
    if let task = recovering[send.id] { return try await task.value }
    let task = Task {
      try await AppModel.shared.request(Receipt.self, ["type": "delivery.check",
        "threadId": send.threadId, "submissionId": send.id, "owner": owner]).received
    }
    recovering[send.id] = task
    defer { recovering[send.id] = nil }
    return try await task.value
  }

  // Never send until the exact submission and its attachments are on disk.
  func stage(_ key: String, _ draft: Snapshot, lease: UUID) async throws {
    guard owns(key, lease), directory != nil else { throw CancellationError() }
    sending.insert(key)
    if key.hasPrefix("new:"), let thread = draft.submission?.threadId, !thread.isEmpty { firstMessages[key] = thread }
    save(key, draft)
    let saved = await withCheckedContinuation { result in
      flush(key) { result.resume(returning: $0) }
    }
    guard owns(key, lease) else { throw CancellationError() }
    guard saved else { throw ActionError(message: "Draft not saved. Check available storage and try again.") }
  }

  func finishedSending(_ key: String) { sending.remove(key) }

  private enum Payload {
    case message(Snapshot)
    case review([SavedReviewNote], @MainActor () -> Void)
  }
  @ObservationIgnored private var pending: [String: PendingWrite<Payload>] = [:]
  private(set) var failures: Set<String> = []
  private var transfers: [String: UUID] = [:]

  private func waiting(_ key: String) -> Snapshot? {
    if case .message(let value) = pending[key]?.value { return value }
    return nil
  }
  private var jobs: [String: Task<Void, Never>] = [:]
  private var known: Set<String> = []
  private var leases: [String: UUID] = [:]
  private var reviewLeases: [String: UUID] = [:]

  /// An old upload or a late send completion must not overwrite a reopened field.
  func claim(_ key: String) -> UUID {
    let lease = UUID()
    leases[key] = lease
    return lease
  }

  func owns(_ key: String, _ lease: UUID) -> Bool { leases[key] == lease }
  private var directory: URL? { computer.map { root.appending(path: DraftFile.name($0)) } }

  private init() {
    NotificationCenter.default.addObserver(
      self, selector: #selector(flushAll), name: UIApplication.didEnterBackgroundNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(flushAll), name: UIApplication.didBecomeActiveNotification, object: nil)
  }

  private var savedComputers: [String]?
  func connect(_ key: String?, keeping: [String]?) {
    if computer != key { flushAll() }
    if savedComputers != keeping, let keeping {
      savedComputers = keeping
      disk.async { [root] in DraftFile.keepComputers(in: root, keys: keeping) }
    }
    guard computer != key else { return }
    computer = key
    sending.removeAll()
    firstMessages.removeAll()
    recovering.values.forEach { $0.cancel() }
    recovering.removeAll()
    known.removeAll()
    leases.removeAll()
    reviewLeases.removeAll()
    jobs.values.forEach { $0.cancel() }
    jobs.removeAll()
    pending.removeAll()
    endBackgroundSave()
    transfers.removeAll()
    failures.removeAll()

  }

  /// Recover closed chats too. A field opened during the read owns its own recovery.
  func recover() {
    guard let directory else { return }
    disk.async {
      let submissions = DraftFile.submissions(in: directory)
      Task { @MainActor in
        for send in submissions {
          guard self.directory == directory else { return }
          let key = send.key
          if key.hasPrefix("new:"), !send.threadId.isEmpty {
            self.firstMessages[key] = send.threadId
            if !self.known.isEmpty && !self.known.contains(send.threadId) && !self.sending.contains(key) {
              self.removeFirst(key, thread: send.threadId, in: directory)
              continue
            }
          }
          guard send.checking, self.leases[key] == nil, self.pending[key] == nil,
            !self.sending.contains(key) else { continue }
          do {
            let received = try await self.check(send)
            guard self.directory == directory, self.leases[key] == nil else { continue }
            self.read(key) { snapshot in
              guard self.directory == directory, self.leases[key] == nil,
                snapshot.submission == send, self.pending[key] == nil else { return }
              var result = snapshot
              result.resolve(received)
              self.save(key, result)
              self.flush(key)
            }
          } catch { continue }
        }
      }
    }
  }

  private func removeFirst(_ key: String, thread: String, in directory: URL) {
    firstMessages[key] = nil
    read(key) { [weak self] value in
      guard let self, self.directory == directory, value.submission?.threadId == thread else { return }
      var rest = value
      var record = DraftRecord(text: value.text, photos: value.images.map { .init(jpeg: Data(), path: $0.path) },
        submission: value.submission)
      record.removeSubmission()
      rest.images = Array(value.images.suffix(record.photos.count))
      rest.text = record.text
      rest.submission = nil
      self.save(key, rest)
      self.flush(key)
    }
  }

  func keep(_ keys: [String]) {
    guard let directory else { return }
    let keys = Set(keys + ["new:"])
    reviewLeases = reviewLeases.filter { keys.contains($0.key) }
    for key in known.subtracting(keys) { leases[key] = nil }
    for (key, thread) in firstMessages where !keys.contains(thread) && !sending.contains(key) {
      removeFirst(key, thread: thread, in: directory)
    }
    known = keys
    for key in pending.keys where !key.hasPrefix("new:") && !key.hasPrefix("commit:") &&
      !keys.contains(key.hasPrefix("review:") ? String(key.dropFirst(7)) : key) {
      failures.remove(key)
      transfers[key] = nil
      jobs.removeValue(forKey: key)?.cancel()
      pending[key] = nil
    }
    disk.async {
      let names = Set(keys.map(DraftFile.name))
      for url in Self.contents(directory) where url.pathExtension != "draft" && !names.contains(url.deletingPathExtension().lastPathComponent) {
        try? FileManager.default.removeItem(at: url)
      }
    }
  }

  func openReview(_ key: String) -> UUID {
    let lease = UUID()
    reviewLeases[key] = lease
    return lease
  }

  func readReview(_ key: String, lease: UUID) async throws -> [SavedReviewNote] {
    guard let directory, reviewLeases[key] == lease else { throw CancellationError() }
    if case .review(let notes, _) = pending["review:" + key]?.value { return notes }
    let notes: [SavedReviewNote] = try await withCheckedThrowingContinuation { continuation in
      disk.async {
        do {
          let data = try Data(contentsOf: directory.appending(path: DraftFile.name(key) + ".review"))
          continuation.resume(returning: try PropertyListDecoder().decode([SavedReviewNote].self, from: data))
        } catch CocoaError.fileReadNoSuchFile {
          continuation.resume(returning: [])
        } catch { continuation.resume(throwing: error) }
      }
    }
    guard reviewLeases[key] == lease else { throw CancellationError() }
    return notes
  }

  func saveReview(_ key: String, lease: UUID, notes: [SavedReviewNote], failed: @escaping @MainActor () -> Void) {
    guard directory != nil, reviewLeases[key] == lease else { return }
    transfers[key] = nil
    pending["review:" + key] = PendingWrite(value: .review(notes, failed))
    flush("review:" + key)
  }

  func read(_ key: String, done: @escaping (Snapshot) -> Void) {
    guard let directory else { return done(Snapshot(text: "", images: [])) }
    if let current = waiting(key) { return done(current) }
    disk.async {
      let url = DraftFile.url(key, in: directory)
      do { try DraftFile.migrate(key, in: directory) } catch {
        DispatchQueue.main.async { if self.directory == directory { self.failures.insert(key) } }
      }
      var snapshot = Snapshot(text: "", images: [])
      if let record = try? DraftRecord.read(url) {
        snapshot.submission = record.submission
        snapshot.uncertain = record.uncertain == true
        snapshot.text = record.text
        snapshot.commitFiles = record.commitFiles
        snapshot.images = record.photos.compactMap { photo in
          guard let image = UIImage(data: photo.jpeg) else { return nil }
          return PendingImage(image: image, path: photo.path, jpeg: photo.jpeg)
        }
      }
      let loaded = snapshot
      DispatchQueue.main.async {
        guard self.directory == directory else { return done(Snapshot(text: "", images: [])) }
        done(self.waiting(key) ?? loaded)
      }
    }
  }

  func save(_ key: String, _ snapshot: Snapshot) {
    guard directory != nil else { return }
    pending[key] = PendingWrite(value: .message(snapshot))
    jobs[key]?.cancel()
    if snapshot.text.isEmpty && snapshot.images.isEmpty && snapshot.submission == nil {
      flush(key)
      return
    }
    jobs[key] = Task {
      try? await Task.sleep(for: .milliseconds(300))
      if !Task.isCancelled { flush(key) }
    }
  }

  private var backgroundTask = UIBackgroundTaskIdentifier.invalid

  private func endBackgroundSave() {
    guard backgroundTask != .invalid else { return }
    let task = backgroundTask
    backgroundTask = .invalid
    UIApplication.shared.endBackgroundTask(task)
  }

  @objc private func flushAll() {
    guard !pending.isEmpty else { endBackgroundSave(); return }
    if UIApplication.shared.applicationState != .active, backgroundTask == .invalid {
      backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "Save drafts") { [weak self] in
        MainActor.assumeIsolated { self?.endBackgroundSave() }
      }
    }
    for key in Array(pending.keys) { flush(key) }
  }

  func flush(_ key: String, clearingReview lease: UUID? = nil, done: (@MainActor @Sendable (Bool) -> Void)? = nil) {
    jobs.removeValue(forKey: key)?.cancel()
    guard let write = pending[key], let directory else { done?(false); return }
    if let lease, reviewLeases[key] == lease { transfers[key] = lease }
    disk.async {
      do {
        switch write.value {
        case .message(let value):
          let file = DraftFile.url(key, in: directory)
          if value.text.isEmpty && value.images.isEmpty && value.submission == nil {
            try DraftFile.write(nil, to: file)
          } else {
            let photos = try value.images.map { image -> DraftRecord.Photo in
              guard let data = image.jpeg ?? image.image.scaledForUpload().jpegData(compressionQuality: 0.8)
              else { throw CocoaError(.fileWriteUnknown) }
              return DraftRecord.Photo(jpeg: data, path: image.path)
            }
            try DraftRecord(text: value.text, photos: photos, commitFiles: value.commitFiles,
              submission: value.submission, uncertain: value.uncertain).write(to: file)
          }
        case .review(let notes, _):
          let file = directory.appending(path: DraftFile.name(String(key.dropFirst(7))) + ".review")
          try DraftFile.write(notes.isEmpty ? nil : PropertyListEncoder().encode(notes), to: file)
        }
        DispatchQueue.main.async { self.finished(key, write.id, success: true); done?(true) }
      } catch {
        DispatchQueue.main.async { self.finished(key, write.id, success: false); done?(false) }
      }
    }
  }

  private func finished(_ key: String, _ id: UUID, success: Bool) {
    defer {
      if backgroundTask != .invalid && !pending.values.contains(where: { $0.attempts <= 3 }) {
        endBackgroundSave()
      }
    }
    guard pending[key]?.id == id else { return }
    if pending[key]?.complete(id, success: success) == true {
      pending[key] = nil
      failures.remove(key)
      if let lease = transfers.removeValue(forKey: key), reviewLeases[key] == lease {
        saveReview(key, lease: lease, notes: []) {}
      }
    } else {
      if failures.insert(key).inserted, case .review(_, let failed) = pending[key]?.value { failed() }
      guard let attempt = pending[key]?.attempts, attempt <= 3 else { return }
      jobs[key]?.cancel()
      jobs[key] = Task {
        try? await Task.sleep(for: .seconds(attempt))
        if !Task.isCancelled, pending[key]?.id == id { flush(key) }
      }
    }
  }

  nonisolated private static func contents(_ folder: URL) -> [URL] {
    (try? FileManager.default.contentsOfDirectory(at: folder,
      includingPropertiesForKeys: [.fileSizeKey, .contentModificationDateKey])) ?? []
  }

}
#endif

struct WaitingPrompt: Codable, Identifiable, Sendable {
  struct Picture: Codable, Sendable {
    let upload: UUID
    let bytes: Data
    var path: String?
  }
  let id: String
  let key: String
  var threadId: String
  var text: String
  var pictures: [Picture]
  let source, model, effort, tier, access: String
  let isolate, plan: Bool
  var attempted = false
  var problem: String?
  var chatTitle: String?
  var conversation: String?
  var created: Double?
  // Keep the labels chosen on the phone even when the catalog is unavailable.
  var sourceName, modelName, mark: String?
  var group: String { threadId.isEmpty ? conversation ?? id : threadId }
  var shortTitle: String { text.isEmpty ? "Picture" : String(text.prefix(56)) }
  var project: String { String(key.dropFirst(4)) }
  var projectName: String { project.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? project }
}

// A single writer serializes edits, delivery checkpoints and forget. A failed
// read must never be treated as an empty queue, including while iOS is locked.
actor OutboxDisk {
  let root: URL
  private var owner: String?
  private var items: [WaitingPrompt] = []
  init(root: URL) { self.root = root }

  func connect(_ key: String?, keeping: [String]?) throws -> [WaitingPrompt] {
    owner = nil
    items = []
    if let keeping, FileManager.default.fileExists(atPath: root.path) {
      let names = Set(keeping.map(DraftFile.name))
      for file in try FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)
        where !names.contains(file.lastPathComponent) { try FileManager.default.removeItem(at: file) }
    }
    guard let key else { return [] }
    let file = root.appending(path: DraftFile.name(key))
    do { items = try PropertyListDecoder().decode([WaitingPrompt].self, from: Data(contentsOf: file)) }
    catch CocoaError.fileReadNoSuchFile {}
    owner = key
    return items
  }

  struct Summary: Decodable, Sendable {
    let id, threadId, text: String
    let conversation, chatTitle: String?
    var group: String { threadId.isEmpty ? conversation ?? id : threadId }
  }

  func inactive(_ keys: [String]) -> [String: [Summary]] {
    var summaries: [String: [Summary]] = [:]
    for key in keys where key != owner {
      let file = root.appending(path: DraftFile.name(key))
      if let data = try? Data(contentsOf: file, options: .mappedIfSafe),
        let saved = try? PropertyListDecoder().decode([Summary].self, from: data), !saved.isEmpty {
        summaries[key] = saved
      }
    }
    return summaries
  }

  func change(_ key: String, _ apply: @Sendable (inout [WaitingPrompt]) throws -> Void) throws -> [WaitingPrompt] {
    guard owner == key else { throw CancellationError() }
    var next = items
    try apply(&next)
    try DraftFile.write(next.isEmpty ? nil : PropertyListEncoder().encode(next),
      to: root.appending(path: DraftFile.name(key)))
    items = next
    return next
  }
}

#if canImport(UIKit)
extension WaitingPrompt {
  var setup: SetupView {
    var value = SetupView.empty
    value.sourceKey = source
    value.model = model
    value.sourceName = sourceName
    value.mark = mark
    value.modelName = modelName ?? model
    value.effort = effort
    value.tier = tier
    value.access = access
    return value
  }
}

@MainActor
final class PhoneQueue {
  static let shared = PhoneQueue()
  static let changed = Notification.Name("SyntaxQueueChanged")
  private let disk = OutboxDisk(root: URL.applicationSupportDirectory.appending(path: "Outbox", directoryHint: .isDirectory))
  private var owner: String?
  private var generation = UUID()
  private(set) var ready = false
  private var loading: Task<Void, Never>?
  private var worker: Task<Void, Never>?
  private var pendingEdits = 0
  private var grace = UIBackgroundTaskIdentifier.invalid
  private(set) var items: [WaitingPrompt] = [] { didSet { notify() } }
  private(set) var inactive: [String: [OutboxDisk.Summary]] = [:]
  private(set) var active: String? { didSet { notify() } }
  private var immediate = Set<String>()
  private let model = AppModel.shared
  func notify() { NotificationCenter.default.post(name: Self.changed, object: nil) }

  private var known: [String]?
  private var online = false
  func connect(_ key: String?, keeping: [String]?) {
    let open = model.link?.phase == .open
    if !open { immediate.removeAll() }
    if open != online {
      online = open
      if key == owner { notify() }
    }
    if key != owner { endGrace() }
    if owner == key && ready && known == keeping { drain(); return }
    known = keeping
    generation = UUID()
    let token = generation
    owner = key
    ready = false
    worker?.cancel()
    worker = nil
    active = nil
    immediate.removeAll()
    inactive = [:]
    items = []
    loading = Task {
      guard generation == token else { return }
      do {
        let saved = try await disk.connect(key, keeping: keeping)
        let other = await disk.inactive(keeping ?? [])
        guard generation == token else { return }
        inactive = other
        ready = true
        items = saved
        drain()
      } catch { if generation == token { ready = false; notify() } }
    }
  }

  // Draft recovery can finish reading before the outbox does on a cold launch.
  func contains(_ id: String, on key: String) async throws -> Bool {
    let token = generation
    if !ready { await loading?.value }
    guard token == generation, owner == key else { throw CancellationError() }
    guard ready else { throw ActionError(message: "Could not read the waiting messages. Unlock this phone and try again.") }
    return items.contains { $0.id == id }
  }

  private func change(_ key: String, _ apply: @escaping @Sendable (inout [WaitingPrompt]) throws -> Void) async throws {
    guard ready, key == owner else { throw ActionError(message: "Unlock this phone and try again.") }
    let token = generation
    let saved = try await disk.change(key, apply)
    guard generation == token else { throw CancellationError() }
    items = saved
  }

  func newChat(_ id: String) -> WaitingPrompt? {
    items.first { $0.threadId.isEmpty && $0.group == id }
  }

  func append(_ item: WaitingPrompt, owner: String, steer: Bool) async throws {
    try await change(owner) { queue in
      guard !queue.contains(where: { $0.id == item.id }) else { return }
      var next = item
      if let conversation = item.conversation, conversation != item.id {
        guard let parent = queue.first(where: { $0.conversation == conversation || $0.id == conversation }) else {
          throw ActionError(message: "This chat just opened. Check your draft.")
        }
        next.threadId = parent.threadId
      }
      queue.append(next)
    }
    if UIApplication.shared.applicationState == .background { background() }
    if steer && model.link?.phase == .open { immediate.insert(item.id) }
    drain()
  }

  enum Edit: Sendable { case replace(String), remove, move(Int), retry }
  func edit(_ id: String, _ edit: Edit) async throws {
    guard let owner, active != id else { throw ActionError(message: "Sending. Wait for the computer.") }
    // A reconnect can start the worker while the disk actor is saving this edit.
    pendingEdits += 1
    defer { pendingEdits -= 1; drain() }
    try await change(owner) { list in
      guard let index = list.firstIndex(where: { $0.id == id }) else { throw CancellationError() }
      var item = list[index]
      if item.attempted, case .retry = edit {} else if item.attempted {
        throw ActionError(message: "Check delivery first. Tap Retry.")
      }
      switch edit {
      case .remove: list.remove(at: index)
      case .replace(let text): list[index].text = text
      case .move(let to):
        let positions = list.indices.filter { list[$0].group == item.group }
        var rows = positions.map { list[$0] }.filter { $0.id != id }
        rows.insert(item, at: max(0, min(rows.count, to)))
        for (i, row) in zip(positions, rows) { list[i] = row }
      case .retry:
        item.problem = nil
        list[index] = item
      }
    }
  }

  private let identifier = "dev.tastecode.mobile.outbox"
  private var registered = false
  private var refresh: BGTask?

  func registerRefresh() {
    guard let ids = Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String],
      ids.contains(identifier) else { return }
    registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
      MainActor.assumeIsolated { self.refreshOutbox(task) }
    }
  }

  private func scheduleRefresh() {
    guard registered, !items.isEmpty else { return }
    let request = BGAppRefreshTaskRequest(identifier: identifier)
    request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
    try? BGTaskScheduler.shared.submit(request)
  }

  // Expo does not start the JS link on a headless launch. A resident bridge
  // can reconnect and check receipts while iOS grants this refresh time.
  private func refreshOutbox(_ task: BGTask) {
    guard model.emit != nil, refresh == nil, UIApplication.shared.applicationState == .background,
      UIApplication.shared.isProtectedDataAvailable, !items.isEmpty else {
      scheduleRefresh()
      task.setTaskCompleted(success: false)
      return
    }
    refresh = task
    task.expirationHandler = {
      Task { @MainActor in
        if self.refresh === task { self.finishRefresh(task, success: false) }
      }
    }
    Task {
      _ = try? await model.request(["type": "alerts.resume"])
      if model.link?.phase == .waiting { model.send(["type": "reconnect"]) }
      for _ in 0..<80 {
        guard refresh === task else { return }
        if UIApplication.shared.applicationState != .background || items.isEmpty { break }
        if model.link?.phase == .open {
          drain()
          if worker == nil { break }
        }
        try? await Task.sleep(for: .milliseconds(250))
      }
      if refresh === task { finishRefresh(task, success: items.isEmpty) }
    }
  }
  private func finishRefresh(_ task: BGTask, success: Bool) {
    refresh = nil
    if UIApplication.shared.applicationState == .background { model.send(["type": "alerts.pause"]) }
    scheduleRefresh()
    task.setTaskCompleted(success: success)
  }

  func background() {
    scheduleRefresh()
    guard !items.isEmpty || active != nil, grace == .invalid else { return }
    grace = UIApplication.shared.beginBackgroundTask(withName: "Send messages") { self.endGrace() }
  }
  private func endGrace() {
    guard grace != .invalid else { return }
    UIApplication.shared.endBackgroundTask(grace)
    grace = .invalid
  }

  func drain() {
    guard ready, let owner, pendingEdits == 0, worker == nil, model.link?.phase == .open,
      items.contains(where: { $0.problem == nil }) else { return }
    let token = generation
    worker = Task {
      var attempts = 0
      var lastID: String?
      defer {
        if token == generation { worker = nil; active = nil; endGrace() }
      }
      while token == generation, pendingEdits == 0, model.link?.phase == .open, !Task.isCancelled {
        var seen = Set<String>()
        guard var item = items.first(where: { seen.insert($0.group).inserted && $0.problem == nil }) else { break }
        if lastID != item.id { attempts = 0; lastID = item.id }
        active = item.id
        do {
          var request: [String: Any] = ["owner": owner, "id": item.id, "threadId": item.threadId,
            "projectPath": String(item.key.dropFirst(4)), "text": item.text, "source": item.source,
            "model": item.model, "effort": item.effort, "tier": item.tier, "access": item.access,
            "plan": item.plan, "isolate": item.isolate]
          if item.threadId.isEmpty {
            request["type"] = "outbox.prepare"
            item.threadId = try await model.request(StartedChat.self, request).threadId
            request["threadId"] = item.threadId
            let temporary = item.conversation ?? item.id
            let thread = item.threadId
            try await change(owner) { list in
              for index in list.indices where list[index].group == temporary { list[index].threadId = thread }
            }
            NotificationCenter.default.post(name: Self.started, object: nil, userInfo: ["id": temporary, "thread": thread])
          }
          for i in item.pictures.indices where item.pictures[i].path == nil {
            let picture = item.pictures[i]
            let data = await Task.detached { picture.bytes.base64EncodedString() }.value
            let saved = try await model.request(SavedImage.self, ["type": "outbox.image", "owner": owner,
              "threadId": item.threadId, "upload": picture.upload.uuidString, "data": data])
            guard generation == token else { return }
            if let local = model.images[picture.upload.uuidString] { model.images[saved.path] = local }
            item.pictures[i].path = saved.path
            try await checkpoint(item, owner)
          }
          request["type"] = "outbox.send"
          request["paths"] = item.pictures.compactMap(\.path)
          request["retry"] = item.attempted
          request["steer"] = immediate.remove(item.id) != nil
          item.attempted = true
          try await checkpoint(item, owner)
          try Task.checkCancellation()
          guard model.link?.phase == .open else { break }
          _ = try await model.request(request)
          let id = item.id
          try await change(owner) { $0.removeAll { $0.id == id } }

        } catch {
          guard generation == token, model.link?.phase == .open, !Task.isCancelled else { break }
          if (error as? ActionError)?.message == "delivery_interrupted", attempts < 3 {
            attempts += 1
            try? await Task.sleep(for: .seconds(attempts))
            continue
          }
          if item.attempted, let received = try? await model.request(Drafts.Receipt.self,
            ["type": "delivery.check", "owner": owner, "threadId": item.threadId, "submissionId": item.id]) {
            if received.received == true {
              let id = item.id
              do { try await change(owner) { $0.removeAll { $0.id == id } } } catch { break }
              continue
            }
            if received.received == false { item.attempted = false }
          }
          item.problem = (error as? ActionError)?.message == "delivery_interrupted"
            ? "Connection interrupted." : error.localizedDescription
          do { try await checkpoint(item, owner) } catch { break }
        }
      }
    }
  }
  static let started = Notification.Name("SyntaxQueueStarted")
  private func checkpoint(_ item: WaitingPrompt, _ owner: String) async throws {
    try Task.checkCancellation()
    try await change(owner) { list in
      guard let i = list.firstIndex(where: { $0.id == item.id }) else { throw CancellationError() }
      list[i] = item
    }
  }
}
#endif
