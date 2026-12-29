import Foundation

// The connection sheet is not linked in this Foundation-only test.
struct LinkIssue: Decodable, Equatable {}

@main
struct TranscriptTests {
  struct Examples: Decodable {
    let patch: String
    let paths: [[String]]
    let milliseconds: [Double]
  }
  static func main() throws {
    let decoder = JSONDecoder()
    let cases = try decoder.decode(Examples.self, from: FileHandle.standardInput.readDataToEndOfFile())
    var first = ThreadDelivery()
    let patch = try decoder.decode(ThreadPatch.self, from: Data(cases.patch.utf8))
    precondition(patch.rows.map(\.key) == ["a", "bad", "b", "missing"])
    precondition(patch.rows.map(\.text) == ["one", "This step can't be shown", "two", "This step can't be shown"])
    precondition(!first.needsRefresh(false))
    precondition(first.needsRefresh(patch.damaged))
    precondition(!first.needsRefresh(patch.damaged))
    precondition(first.accepts(first.id))
    precondition(!ThreadDelivery().accepts(first.id))
    let active = """
      {"key":"work:t","kind":"steps","live":true,"stepStartedAt":1000,"waiting":true,
       "summary":"Waiting for you","runs":[{"id":"run:c","steps":[
       {"id":"c","icon":"run","title":"Run","detail":"npm test","running":false,"failed":false}]}]}
      """
    let work = try decoder.decode(RowView.self, from: Data(active.utf8))
    precondition(work.waiting == true && work.stepStartedAt == 1000)
    precondition(work.runs?.first?.steps.first?.detail == "npm test")
    let saved = #"{"key":"work:t","kind":"steps","settled":true,"summary":"Worked for 3s","behind":1}"#
    let ended = try decoder.decode(RowView.self, from: Data(saved.utf8))
    precondition(ended.key == work.key && ended.waiting == nil && ended.stepStartedAt == nil)
    let words = cases.milliseconds.map { WorkNow.duration(milliseconds: $0) }
    let folders = cases.paths.map { WorkFile.savedFolder($0[0], root: $0[1]) }
    FileHandle.standardOutput.write(try JSONEncoder().encode([words, folders]))
  }
}
