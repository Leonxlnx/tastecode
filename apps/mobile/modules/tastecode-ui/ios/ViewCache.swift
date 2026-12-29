import Foundation

/// Only rendered rows survive a launch. Decisions, queued work, attachments
/// and thread controls always come from a fresh session.
@MainActor
final class ViewCache {
  private struct Recent: Codable {
    let id: String
    let rows: [RowView]
  }

  private struct Snapshot: Codable {
    let owner: String
    var list: ChatsView
    var recent: [Recent]
  }

  private static let io = DispatchQueue(label: "Syntax.savedViews", qos: .utility)
  private nonisolated static var directory: URL {
    URL.cachesDirectory.appending(path: "SavedViews", directoryHint: .isDirectory)
  }
  private nonisolated static func file(_ owner: String) -> URL {
    directory.appending(path: DraftFile.name(owner) + ".json")
  }
  private nonisolated static let limit = 6 * 1024 * 1024

  private var owner: String?
  private var generation = 0
  private var pending: DispatchWorkItem?
  private var recent: [Recent] = []
  private var list: ChatsView?
  private var restored = false

  func connect(_ link: LinkView, model: AppModel, stores: [String: ThreadStore]) {
    let next = link.paired && link.phase != .refused ? link.cacheOwner : nil
    guard next != owner || generation == 0 else { return }
    generation += 1
    pending?.cancel()
    if pending != nil, let owner, let list {
      let snapshot = Snapshot(owner: owner, list: list, recent: recent)
      Self.io.async { Self.write(snapshot) }
    }
    pending = nil
    recent.removeAll()
    list = nil
    restored = false
    if next == nil || owner != nil {
      model.chats = .empty
      for store in stores.values { store.clearSavedRows() }
      // Only a confirmed Forget may erase a snapshot. A locked Keychain, a
      // refused link and a new code in progress must leave every other file alone.
      if let owner, let saved = link.computers, !saved.contains(where: { $0.key == owner }),
        next != nil || (!link.paired && !link.pairing) {
        Self.io.async { try? FileManager.default.removeItem(at: Self.file(owner)) }
      }
    }
    owner = next
    guard let next else { return }
    let token = generation
    Self.io.async {
      let file = Self.file(next)
      let legacy = Self.directory.appending(path: "inbox.json")
      let source = FileManager.default.fileExists(atPath: file.path) ? file : legacy
      guard let size = try? source.resourceValues(forKeys: [.fileSizeKey]).fileSize,
        size <= Self.limit, let data = try? Data(contentsOf: source),
        let saved = try? JSONDecoder().decode(Snapshot.self, from: data), saved.owner == next
      else { return }
      if source == legacy { try? FileManager.default.moveItem(at: legacy, to: file) }
      DispatchQueue.main.async {
        guard token == self.generation else { return }
        if self.recent.isEmpty { self.recent = saved.recent }
        guard self.list == nil else { return }
        self.restored = true
        var copy = saved.list
        copy.status = model.chats.status
        copy.error = model.chats.error
        model.chats = copy
      }
    }
  }

  func receive(_ next: ChatsView, model: AppModel) {
    guard owner != nil else { return }
    if next.status != .ready && (restored || list != nil) {
      model.chats.status = next.status
      model.chats.error = next.error
      return
    }
    guard model.chats != next else { return }
    model.chats = next
    guard next.status == .ready, next.error == nil, model.link?.phase == .open else { return }
    restored = false
    list = next
    let ids = Set(next.chats.map(\.id))
    recent.removeAll { !ids.contains($0.id) }
    schedule()
  }

  func contains(_ id: String) -> Bool {
    recent.contains { $0.id == id && !$0.rows.isEmpty }
  }

  func receive(_ patch: ThreadPatch, store: ThreadStore) {
    guard owner != nil else { return }
    if patch.meta.status != .ready, store.meta?.status != .ready,
      // Connected and still refused the chat: say so with its Try Again, not with an old copy.
      !(patch.meta.status == .error && AppModel.shared.link?.phase == .open),
      let saved = recent.first(where: { $0.id == store.id }), !saved.rows.isEmpty {
      guard !store.showingSavedRows else { return }
      var meta = patch.meta
      if let chat = AppModel.shared.chats.chats.first(where: { $0.id == store.id }) {
        meta.title = chat.title
        meta.projectName = chat.projectName
        meta.projectPath = chat.projectPath
      }
      meta.approval = nil
      meta.questions = nil
      meta.waiting = false
      meta.hasOlder = false
      meta.running = false
      meta.queue = []
      meta.plan = []
      meta.changes = nil
      let notice = RowView(key: "§saved", kind: .notice, text: "Saved copy · Read only")
      let rows = saved.rows.map { Self.relativeFiles($0, root: meta.projectPath) } + [notice]
      store.showingSavedRows = true
      store.apply(ThreadPatch(meta: meta, rows: rows, order: rows.map(\.key), reset: true))
      return
    }
    let settled = store.meta?.running != patch.meta.running
    if store.showingSavedRows {
      store.showingSavedRows = false
      var live = patch
      live.order = patch.order ?? patch.rows.map(\.key)
      live.reset = false
      store.apply(live)
    } else {
      store.apply(patch)
    }
    // The project can arrive after the initial rows. The corrected file titles keep their row IDs.
    if patch.meta.status == .ready && (patch.order != nil || settled || patch.rows.contains { $0.kind == .files }) {
      capture(store)
    }
  }

  private static func relativeFiles(_ row: RowView, root: String?) -> RowView {
    guard let files = row.files, let root, !root.isEmpty else { return row }
    var copy = row
    copy.files = files.map { file in
      let folder = WorkFile.savedFolder(file.folder, root: root)
      return WorkFile(path: file.path, name: file.name, folder: folder,
                      added: file.added, removed: file.removed, created: file.created, opens: file.opens)
    }
    return copy
  }

  func capture(_ store: ThreadStore) {
    guard owner != nil, store.meta?.status == .ready, !store.showingSavedRows else { return }
    let rows = store.order.suffix(80).compactMap { key -> RowView? in
      guard var row = store.rows[key]?.row else { return nil }
      row.attachments = nil
      row.streaming = false
      row.live = false
      return row
    }
    recent.removeAll { $0.id == store.id }
    recent.insert(Recent(id: store.id, rows: rows), at: 0)
    if recent.count > 5 { recent.removeLast() }
    schedule()
  }

  private func schedule() {
    guard let owner, let list else { return }
    pending?.cancel()
    let snapshot = Snapshot(owner: owner, list: list, recent: recent)
    let write = DispatchWorkItem { Self.write(snapshot) }
    pending = write
    Self.io.asyncAfter(deadline: .now() + 0.6, execute: write)
  }

  private nonisolated static func write(_ snapshot: Snapshot) {
    do {
      let file = Self.file(snapshot.owner)
      var folder = directory
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
        attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try folder.setResourceValues(values)
      var copy = snapshot
      for index in copy.list.chats.indices { copy.list.chats[index].requestPreview = nil }
      let encoder = JSONEncoder()
      var data = try encoder.encode(copy)
      while data.count > limit && !copy.recent.isEmpty {
        copy.recent.removeLast()
        data = try encoder.encode(copy)
      }
      guard data.count <= limit else {
        try? FileManager.default.removeItem(at: file)
        return
      }
      try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    } catch {
      // A full or locked phone can still use the live list.
    }
  }
}
