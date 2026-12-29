import Foundation

@main
struct OutboxCheck {
  static func main() async throws {
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    let disk = OutboxDisk(root: root)
    _ = try await disk.connect("one", keeping: ["one"])
    let commit = root.appending(path: "commit")
    for selection in [nil, [], ["warning.md"]] as [[String]?] {
      try DraftRecord(text: "Storm watch", photos: [], commitFiles: selection).write(to: commit)
      let reopened = try DraftRecord.read(commit)
      precondition(reopened.text == "Storm watch" && reopened.commitFiles == selection)
    }
    let items: [WaitingPrompt] = (0...3).map { (i: Int) -> WaitingPrompt in
      let photo = WaitingPrompt.Picture(upload: UUID(), bytes: Data([1, 2, 3]), path: nil)
      return WaitingPrompt(id: String(i), key: i == 3 ? "new:p" : "chat", threadId: i == 3 ? "" : "chat",
        text: String(i), pictures: [photo],
        source: "source", model: "model", effort: "high", tier: "", access: "ask", isolate: true, plan: true,
        sourceName: i == 3 ? "Studio" : nil, modelName: i == 3 ? "Pine" : nil, mark: i == 3 ? "custom" : nil)
    }
    _ = try await disk.change("one") { $0 = items }
    for i in items.indices {
      let next = OutboxDisk(root: root)
      let loaded = try await next.connect("one", keeping: ["one"])
      precondition(loaded.map(\.id) == items.map(\.id))
      precondition(loaded[0].modelName == nil)
      precondition(loaded[3].sourceName == "Studio" && loaded[3].modelName == "Pine")
      precondition(loaded[3].mark == "custom" && loaded[3].model == "model")
      precondition(loaded[i].pictures.first?.bytes == Data([1, 2, 3]))
      precondition(loaded.prefix(i).allSatisfy(\.attempted))
      _ = try await next.change("one") { $0[i].attempted = true }
    }
    let other = try await disk.connect("two", keeping: ["one", "two"])
    precondition(other.isEmpty)
    let summaries = await disk.inactive(["one", "two"])
    precondition(summaries["one"]?.count == 4 && summaries["two"] == nil)
    let drafts = root.appending(path: "draft-check")
    for key in ["one", "two"] {
      let folder = drafts.appending(path: DraftFile.name(key))
      try DraftFile.write(Data(key.utf8), to: DraftFile.url("same-chat", in: folder))
      try DraftFile.write(Data(key.utf8), to: folder.appending(path: "file.review"))
    }
    DraftFile.keepComputers(in: drafts, keys: ["one", "two"])
    for key in ["one", "two"] {
      let folder = drafts.appending(path: DraftFile.name(key))
      let message = try Data(contentsOf: DraftFile.url("same-chat", in: folder))
      let review = try Data(contentsOf: folder.appending(path: "file.review"))
      precondition(message == Data(key.utf8) && message == review)
    }
    DraftFile.keepComputers(in: drafts, keys: ["two"])
    precondition(!FileManager.default.fileExists(atPath: drafts.appending(path: DraftFile.name("one")).path))
    precondition(FileManager.default.fileExists(atPath: drafts.appending(path: DraftFile.name("two")).path))
    do {
      _ = try await disk.change("one") { $0.removeAll() }
      fatalError("stale worker")
    } catch is CancellationError {}
    let kept = try await disk.connect("one", keeping: ["one", "two"])
    precondition(kept.count == 4)
    _ = try await disk.connect("two", keeping: ["two"])
    let forgotten = try await disk.connect("one", keeping: ["one", "two"])
    precondition(forgotten.isEmpty)
    let file = root.appending(path: DraftFile.name("one"))
    let damaged = Data("truncated".utf8)
    try DraftFile.write(damaged, to: file)
    do {
      _ = try await disk.connect("one", keeping: ["one", "two"])
      fatalError("A damaged outbox looked empty")
    } catch is DecodingError {}
    do {
      _ = try await disk.change("one") { $0 = items }
      fatalError("A failed read allowed an overwrite")
    } catch is CancellationError {}
    let preserved = try Data(contentsOf: file)
    precondition(preserved == damaged)
    print("Saved four messages, reopened at each checkpoint, switched computers and forgot one.")
  }
}
