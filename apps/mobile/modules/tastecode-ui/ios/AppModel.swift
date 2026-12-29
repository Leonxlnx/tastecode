import Foundation
import Observation

struct ImageCache<Image>: Sequence {
  private var values: [String: Image] = [:]
  private var order: [String] = []
  private var bytes = 0

  let cost: (Image) -> Int
  init(cost: @escaping (Image) -> Int) { self.cost = cost }

  subscript(key: String) -> Image? {
    get { values[key] }
    set {
      if let old = values.removeValue(forKey: key) {
        bytes -= cost(old)
        order.removeAll { $0 == key }
      }
      guard let newValue else { return }
      values[key] = newValue
      order.append(key)
      bytes += cost(newValue)
      while bytes > 64 * 1024 * 1024 || order.count > 128 {
        if let old = values.removeValue(forKey: order.removeFirst()) { bytes -= cost(old) }
      }
    }
  }

  func makeIterator() -> Dictionary<String, Image>.Iterator { values.makeIterator() }
}

#if canImport(UIKit)
import UIKit
import ImageIO

private func imageCache() -> ImageCache<UIImage> {
  ImageCache { image in
    if let cg = image.cgImage { return cg.bytesPerRow * cg.height }
    return Int(image.size.width * image.size.height * image.scale * image.scale * 4)
  }
}

struct ActionError: LocalizedError {
  let message: String
  var errorDescription: String? { message }
}

/// Everything the screens show, as the phone's logic last sent it, and the way
/// back: actions it performs and requests it answers. The logic lives in
/// TypeScript (shared with Android); this side only draws and asks.
@MainActor @Observable
final class AppModel {
  static let shared = AppModel()

  /// Nil until the logic first reports; the screens stay blank instead of flashing pairing.
  var commandRevision = 0
  /// State of the areas that keep their own shapes (`src/bridge/areas.ts`), by name, as sent.
  private var areas: [String: Data] = [:]
  var link: LinkView?
  var chats = ChatsView.empty
  var catalog = CatalogView.empty
  var newChat = NewChatView.empty

  @ObservationIgnored var emit: ((String, String) -> Void)?
  @ObservationIgnored private let cache = ViewCache()
  @ObservationIgnored private var threads: [String: ThreadStore] = [:]
  @ObservationIgnored private var openCounts: [String: Int] = [:]
  @ObservationIgnored private var pending: [String: CheckedContinuation<Data, Error>] = [:]
  @ObservationIgnored private var nextRequest = 0
  /// Pictures in chats, by the path the computer keeps them under: the ones
  /// this phone attached, and the ones read from the computer to show.
  var images = imageCache()
  @ObservationIgnored private var loadingImages: [String: UUID] = [:]

  @objc private func applyPhoneTheme() { PhoneTheme.apply() }

  private init() {
    NotificationCenter.default.addObserver(self, selector: #selector(applyPhoneTheme),
      name: UIWindow.didBecomeKeyNotification, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(clearImages),
      name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
  }

  @objc private func clearImages() {
    images = imageCache()
    loadingImages.removeAll()
  }
  /// The computer the pictures came from.
  @ObservationIgnored private var imageOwner: String?
  /// Paths the computer could not give, so a row does not ask again and again.
  private(set) var missingImages: Set<String> = []

  private let decoder = JSONDecoder()

  /// State the logic sent, read from its JSON off the main thread.
  enum Update {
    case alerts(AlertBatch)
    case entry(SystemEntry)
    case commands
    case draftKeys([String])
    case area(String, Data)
    case link(LinkView)
    case chats(ChatsView)
    case catalog(CatalogView)
    case newChat(NewChatView)
    case thread(String, ThreadPatch)
  }

  private nonisolated(unsafe) static let backgroundDecoder = JSONDecoder()

  /// Reads one piece of state. Called on one serial queue only, so a long
  /// chat's first page never holds up the main thread.
  nonisolated static func decode(_ key: String, _ json: String) -> Update? {
    let data = Data(json.utf8)
    let decoder = backgroundDecoder
    do {
      switch key {
      case "alerts": return .alerts(try decoder.decode(AlertBatch.self, from: data))
      case "entry": return .entry(try decoder.decode(SystemEntry.self, from: data))
      case "commands": return .commands
      case let name where name.hasPrefix("area:"): return .area(String(name.dropFirst(5)), data)
      case "draftKeys": return .draftKeys(try decoder.decode([String].self, from: data))
      case "link": return .link(try decoder.decode(LinkView.self, from: data))
      case "chats": return .chats(try decoder.decode(ChatsView.self, from: data))
      case "catalog": return .catalog(try decoder.decode(CatalogView.self, from: data))
      case "newChat": return .newChat(try decoder.decode(NewChatView.self, from: data))
      default:
        guard key.hasPrefix("thread:") else { return nil }
        return .thread(String(key.dropFirst("thread:".count)), try decoder.decode(ThreadPatch.self, from: data))
      }
    } catch {
      NSLog("TasteUI: could not read %@: %@", key, String(describing: error))
      return nil
    }
  }

  func apply(_ update: Update) {
    switch update {
    case .alerts(let batch): ChatAlerts.shared.apply(batch)
    case .entry(let entry): entry.open()
    case .commands: commandRevision += 1
    case .draftKeys(let keys): Drafts.shared.keep(keys)
    case .area(let name, let data):
      areas[name] = data
      if name == "queues" { PhoneQueue.shared.notify() }
    case .link(var next):
      next.error = next.error.map { deviceCopy($0) }
      if let issue = next.issue {
        next.issue = LinkIssue(title: deviceCopy(issue.title), message: deviceCopy(issue.message), action: issue.action)
      }
      let owner = next.revoked == true ? nil : next.cacheOwner
      Drafts.shared.connect(owner, keeping: next.computers?.map(\.key))
      if next.phase == .open, link?.phase != .open { Drafts.shared.recover() }
      // Pictures are kept by their path on the computer, which another computer may use too.
      if owner != imageOwner {
        let defaults = UserDefaults.standard
        if let old = imageOwner, let saved = next.computers, !saved.contains(where: { $0.key == old }) {
          defaults.removeObject(forKey: "seenChats." + old)
        }
        if let owner {
          let key = "seenChats." + owner
          if let legacy = defaults.dictionary(forKey: "seenChats"), next.paired {
            defaults.set(legacy, forKey: key)
            defaults.removeObject(forKey: "seenChats")
          }
          seenChats = defaults.dictionary(forKey: key) as? [String: Double] ?? [:]
        } else { seenChats = [:] }
        areas.removeAll()
        threads.removeAll()
        openCounts.removeAll()
        newChat = .empty
        catalog = .empty
        imageOwner = owner
        clearImages()
        missingImages.removeAll()
      }
      let retryImages = next.phase == .open && link?.phase != .open &&
        (!missingImages.isEmpty || !loadingImages.isEmpty)
      if link != next { link = next }
      PhoneQueue.shared.connect(owner, keeping: next.computers?.map(\.key))
      if retryImages {
        missingImages.removeAll()
        loadingImages.removeAll()
        // The text did not change, so the normal patch would leave failed previews in place.
        for store in threads.values { store.onChange?(ThreadChange(reset: true)) }
      }
      cache.connect(next, model: self, stores: threads)
      ChatAlerts.shared.linkChanged(next)
    case .chats(let next): cache.receive(next, model: self)
    case .catalog(let next): if catalog != next { catalog = next }
    case .newChat(let next): if newChat != next { newChat = next }
    case .thread(let id, let patch):
      guard let store = threads[id], store.delivery.accepts(patch.opening) else { return }
      cache.receive(patch, store: store)
      if store.delivery.needsRefresh(patch.damaged) {
        send(["type": "thread.resend", "threadId": id, "opening": store.delivery.id])
      }
    }
  }

  /// One area's state as last sent. Read in `updateProperties`, it runs that again on a change.
  func area<T: Decodable>(_ name: String, as type: T.Type) -> T? {
    guard let data = areas[name] else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }

  // MARK: Chats on screen

  /// The chat's state as last sent; it fills in once the chat is opened.
  func thread(_ id: String) -> ThreadStore {
    if let store = threads[id] { return store }
    let store = ThreadStore(id: id)
    threads[id] = store
    return store
  }

  /// Each chat's last activity when it was last on screen here, so a chat that
  /// failed leaves Needs You once seen and comes back only when something new
  /// happens in it. Kept on this phone across launches.
  private(set) var seenChats: [String: Double] = [:]

  /// Whether the chat was on screen here since its last activity.
  func seen(_ chat: ChatView) -> Bool {
    chat.quiet == true || (seenChats[chat.id] ?? -1) >= chat.at
  }

  func markSeen(_ id: String) {
    guard link?.phase == .open || cache.contains(id) else { return }
    guard let chat = chats.chats.first(where: { $0.id == id }), seenChats[id] != chat.at else { return }
    seenChats[id] = chat.at
    // Chats gone from the computer are forgotten here too.
    let known = Set(chats.chats.map(\.id))
    seenChats = seenChats.filter { known.contains($0.key) }
    if let owner = imageOwner { UserDefaults.standard.set(seenChats, forKey: "seenChats." + owner) }
  }

  func openThread(_ id: String) {
    ChatAlerts.shared.opened(id)
    let count = openCounts[id, default: 0]
    openCounts[id] = count + 1
    if count == 0 { send(["type": "thread.open", "threadId": id, "opening": thread(id).delivery.id]) }
  }

  func closeThread(_ id: String) {
    let count = openCounts[id, default: 0] - 1
    if count > 0 {
      openCounts[id] = count
      return
    }
    openCounts[id] = nil
    guard let store = threads.removeValue(forKey: id) else { return }
    cache.capture(store)
    send(["type": "thread.close", "threadId": id, "opening": store.delivery.id])
  }

  // MARK: Actions and requests

  /// Tells the logic to do something without waiting for it.
  func send(_ action: [String: Any]) {
    emitAction("", action)
  }

  /// Asks the logic for something; throws its error sentence when it fails.
  func request(_ action: [String: Any]) async throws -> Data {
    nextRequest += 1
    let id = "r\(nextRequest)"
    return try await withCheckedThrowingContinuation { continuation in
      pending[id] = continuation
      if !emitAction(id, action) {
        pending[id] = nil
        continuation.resume(throwing: ActionError(message: "The app could not send that request."))
      }
    }
  }

  func request<T: Decodable>(_ type: T.Type, _ action: [String: Any]) async throws -> T {
    try decoder.decode(T.self, from: try await request(action))
  }

  /// Reads a picture a chat's message attached from the computer, once.
  func loadImage(threadId: String, path: String) async {
    guard images[path] == nil, !missingImages.contains(path), loadingImages[path] == nil else { return }
    guard link?.phase == .open else { missingImages.insert(path); return }
    let token = UUID()
    loadingImages[path] = token
    defer { if loadingImages[path] == token { loadingImages[path] = nil } }
    let screen = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.screen }.first
    let pixels = min(2048, max(1, Int(screen?.nativeBounds.width ?? 1536)))
    do {
      let read = try await request(
        AttachedImage.self, ["type": "attachment.read", "threadId": threadId, "path": path])
      // Decoded off the main thread and ready to draw, so the frame that first
      // shows it does not stop to unpack it.
      let decoded = await Task.detached(priority: .userInitiated) { () -> UIImage? in
        guard let data = Data(base64Encoded: read.data),
          let source = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
          ] as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
      }.value
      guard loadingImages[path] == token else { return }
      guard let decoded else {
        missingImages.insert(path)
        return
      }
      images[path] = decoded
    } catch {
      if loadingImages[path] == token { missingImages.insert(path) }
    }
  }

  /// Fire-and-report: runs a request and hands any failure to `onError`.
  func perform(_ action: [String: Any], onError: @escaping (String) -> Void) {
    Task {
      do {
        _ = try await request(action)
      } catch {
        onError(error.localizedDescription)
      }
    }
  }

  func resolve(_ id: String, _ json: String?, _ error: String?) {
    guard let continuation = pending.removeValue(forKey: id) else { return }
    if let error {
      continuation.resume(throwing: ActionError(message: error))
    } else {
      continuation.resume(returning: Data((json ?? "null").utf8))
    }
  }

  @discardableResult
  private func emitAction(_ id: String, _ action: [String: Any]) -> Bool {
    if let type = action["type"] as? String, type.hasPrefix("thread."),
      type != "thread.open", type != "thread.close", type != "thread.resend", let thread = action["threadId"] as? String,
      link?.phase != .open || threads[thread]?.showingSavedRows == true { return false }
    guard let emit, JSONSerialization.isValidJSONObject(action),
      let data = try? JSONSerialization.data(withJSONObject: action),
      let json = String(data: data, encoding: .utf8)
    else { return false }
    emit(id, json)
    return true
  }
}

/// One open chat: its setup and state, and its rows. The transcript hears
/// exactly which rows changed, so a streaming reply lays out only itself.
@MainActor @Observable
final class ThreadStore {
  @ObservationIgnored var delivery = ThreadDelivery()
  let id: String
  var meta: ThreadMetaView?
  var order: [String] = []
  @ObservationIgnored var showingSavedRows = false

  func clearSavedRows() {
    showingSavedRows = false
    meta = nil
    rows.removeAll()
    order = []
    var change = ThreadChange(reset: true)
    change.orderChanged = true
    change.metaChanged = true
    onChange?(change)
  }

  @ObservationIgnored private(set) var rows: [String: RowModel] = [:]
  @ObservationIgnored var onChange: ((ThreadChange) -> Void)?

  init(id: String) {
    self.id = id
  }

  func apply(_ patch: ThreadPatch) {
    var change = ThreadChange(reset: patch.reset)
    for row in patch.rows {
      if let existing = rows[row.key] {
        guard existing.row != row else { continue }
        existing.row = row
      } else {
        rows[row.key] = RowModel(row: row)
      }
      change.rows.insert(row.key)
    }
    if let next = patch.order {
      let keep = Set(next)
      rows = rows.filter { keep.contains($0.key) }
      // Rows only go away when a turn folds its work under "Worked for"; that change is animated.
      change.folding = !patch.reset && order.contains { !keep.contains($0) }
      if order != next {
        order = next
        change.orderChanged = true
      }
    }
    if meta != patch.meta {
      meta = patch.meta
      change.metaChanged = true
    }
    onChange?(change)
  }
}

@MainActor @Observable
final class RowModel {
  var row: RowView
  /// Which of its folds are open: kept here, since the transcript drops rows
  /// scrolled out of view and would close them on the way back.
  var expanded = false
  var openRuns: Set<String> = []

  init(row: RowView) {
    self.row = row
  }
}
#endif
