import Foundation

@main
struct DraftChecks {
  static func checkSubmissions(_ root: URL) throws {
    let a = root.appending(path: DraftFile.name("computer-a"))
    let b = root.appending(path: DraftFile.name("computer-b"))
    let photo = DraftRecord.Photo(jpeg: Data([1, 2, 3]), path: "picture.jpg")
    let next = DraftRecord.Photo(jpeg: Data([4, 5]), path: "later.jpg")
    let first = DraftSubmission(id: "local:1", threadId: "created", key: "new:/project",
      text: "Read @notes.md", paths: ["picture.jpg"])
    let second = DraftSubmission(id: "local:2", threadId: "second", key: "second",
      text: "Second", paths: [])
    let one = DraftFile.url(first.key, in: a)
    let two = DraftFile.url(second.key, in: a)

    // Ended before sending. The computer says no. Restore its id and photos, even
    // when the app ends once more before the person retries.
    var creating = first
    creating.threadId = ""
    try DraftRecord(text: "", photos: [photo], submission: creating).write(to: one)
    var beforeStart = try DraftRecord.read(one)
    beforeStart.resolve(false)
    precondition(beforeStart.submission?.id == first.id && beforeStart.submission?.key == first.key)
    precondition(beforeStart.text == first.text && beforeStart.photos.first?.jpeg == photo.jpeg)
    let queued = DraftRecord(text: "", photos: [photo], submission: first)
    try queued.write(to: one)
    var retry = try DraftRecord.read(one)
    retry.resolve(false)
    try retry.write(to: one)
    let reopened = try DraftRecord.read(one)
    precondition(reopened.submission?.id == first.id && reopened.submission?.checking == false)
    precondition(reopened.submission?.threadId == "created" && reopened.text == first.text)
    precondition(reopened.photos.first?.jpeg == photo.jpeg && reopened.photos.first?.path == photo.path)

    // The computer received the send and the reply was lost. Keep the next draft intact.
    try DraftRecord(text: "next", photos: [photo, next], submission: first).write(to: one)
    try DraftRecord(text: "", photos: [], submission: second).write(to: two)
    precondition(Set(DraftFile.submissions(in: a).map(\.id)) == [first.id, second.id])
    var confirmed = try DraftRecord.read(one)
    confirmed.resolve(true)
    try confirmed.write(to: one)
    let remaining = try DraftRecord.read(one)
    precondition(remaining.submission == nil && remaining.text == "next")
    precondition(remaining.photos.count == 1 && remaining.photos.first?.jpeg == next.jpeg)
    // A staged picture can still be on the phone with no computer path.
    let local = DraftRecord.Photo(jpeg: Data([6]), path: nil)
    let submission = try JSONDecoder().decode(DraftSubmission.self, from: Data(
      #"{"id":"local:3","threadId":"third","key":"third","text":"","paths":[],"checking":true,"photoCount":1}"#.utf8))
    var pending = DraftRecord(text: "next", photos: [local, next], submission: submission)
    pending.resolve(true)
    precondition(pending.photos.count == 1 && pending.photos.first?.jpeg == next.jpeg)
    precondition(DraftFile.submissions(in: a) == [second])

    // Ended after the reply. A cleared draft must never reappear.
    var complete = try DraftRecord.read(two)
    complete.resolve(true)
    try complete.write(to: two)
    precondition(!FileManager.default.fileExists(atPath: two.path))
    precondition(DraftFile.submissions(in: a).isEmpty)

    var old = queued
    old.resolve(nil)
    precondition(old.submission == nil && old.uncertain == true && old.text == first.text)
    precondition(old.photos.first?.jpeg == photo.jpeg)
    var removed = reopened
    removed.removeSubmission()
    try removed.write(to: one)
    precondition(!FileManager.default.fileExists(atPath: one.path))

    try queued.write(to: one)
    precondition(DraftFile.submissions(in: b).isEmpty)
    try DraftRecord(text: "", photos: [], submission: second).write(to: DraftFile.url(second.key, in: b))
    DraftFile.removeOtherComputers(in: root, keeping: b)
    precondition(DraftFile.submissions(in: a).isEmpty && DraftFile.submissions(in: b) == [second])
    DraftFile.removeOtherComputers(in: root, keeping: nil)
    precondition(DraftFile.submissions(in: b).isEmpty)
  }

  static func main() throws {
    var cache = ImageCache<Int> { $0 }
    let mb = 1024 * 1024
    cache["old"] = 48 * mb
    cache["new"] = 32 * mb
    precondition(cache["old"] == nil && cache["new"] == 32 * mb)
    cache["new"] = 8 * mb
    cache["next"] = 56 * mb
    precondition(cache["new"] != nil)
    cache["huge"] = 65 * mb
    precondition(cache["huge"] == nil)
    for n in 0...128 { cache[String(n)] = 1 }
    precondition(cache["0"] == nil && cache["128"] != nil)
    let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: root) }
    try checkSubmissions(root.appending(path: "computers"))
    let old = root.appending(path: DraftFile.name("new:"))
    try DraftFile.write(Data("legacy".utf8), to: old)
    let a = DraftFile.url("new:/one", in: root)
    let b = DraftFile.url("new:/two", in: root)
    try DraftFile.write(Data("existing".utf8), to: a)
    try DraftFile.migrate("new:/one", in: root)
    try DraftFile.migrate("new:/two", in: root)
    try DraftFile.migrate("new:/three", in: root)
    let first = try Data(contentsOf: a)
    let second = try Data(contentsOf: b)
    precondition(first == Data("existing".utf8) && second == Data("legacy".utf8))
    precondition(!FileManager.default.fileExists(atPath: old.path))
    let keys = [DraftFile.commit("/one", nil), DraftFile.commit("/one", "detached"),
      DraftFile.commit("/one", "main"), DraftFile.commit("/two", "main"),
      DraftFile.commit("/one", "dev")]
    precondition(Set(keys).count == keys.count)
    var edit = PendingWrite(value: Data("first".utf8))
    let stale = edit.id
    edit = PendingWrite(value: Data("second".utf8))
    let id = edit.id
    precondition(!edit.complete(stale, success: true))
    do {
      try DraftFile.write(edit.value, to: a.appending(path: "blocked"))
      preconditionFailure("A regular file cannot hold a directory")
    } catch { precondition(!edit.complete(id, success: false)) }
    precondition(edit.attempts == 1)
    try DraftFile.write(edit.value, to: a)
    let saved = try Data(contentsOf: a)
    precondition(saved == Data("second".utf8) && edit.complete(id, success: true))
    try DraftFile.write(nil, to: a)
    try DraftFile.write(nil, to: a)
    precondition(!FileManager.default.fileExists(atPath: a.path))
  }
}
