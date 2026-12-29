import UIKit

@MainActor
final class SearchResults {
  struct Hit: Decodable {
    struct Part: Decodable {
      let text: String
      let highlighted: Bool
    }
    let threadId: String
    let threadTitle: String
    let snippet: [Part]

    /// The words around the match, with the match in the text's own colour.
    func words(traits: UITraitCollection) -> NSAttributedString {
      let line = NSMutableAttributedString()
      for part in snippet {
        let font = UIFont.app(.footnote, weight: part.highlighted ? .semibold : .regular, traits: traits)
        // The words around a match can span paragraphs; a preview runs on.
        let text = part.text.replacing(#/\s*\n\s*/#, with: " ")
        line.append(NSAttributedString(string: text, attributes: [
          .font: font, .foregroundColor: part.highlighted ? UIColor.label : UIColor.secondaryLabel,
        ]))
      }
      return Self.nearest(line)
    }

    /// Three lines show about a hundred characters: a match further in is brought to the front.
    private static func nearest(_ line: NSMutableAttributedString) -> NSAttributedString {
      let whole = NSRange(location: 0, length: line.length)
      var first: Int?
      line.enumerateAttribute(.foregroundColor, in: whole) { value, range, stop in
        if value as? UIColor == .label { first = range.location; stop.pointee = true }
      }
      guard let first, first > 60 else { return line }
      let words = line.string as NSString
      let space = words.rangeOfCharacter(from: .whitespaces, options: [], range: NSRange(location: first - 40, length: 40))
      let start = space.location == NSNotFound ? words.rangeOfComposedCharacterSequence(at: first - 40).location : NSMaxRange(space)
      let cut = NSMutableAttributedString(string: "… ", attributes: line.attributes(at: 0, effectiveRange: nil))
      cut.append(line.attributedSubstring(from: NSRange(location: start, length: line.length - start)))
      return cut
    }
  }

  private struct Page: Decodable {
    let results: [Hit]
    let nextCursor: String?
  }

  private var query = ""
  private var project: String?
  private(set) var generation = 0
  private(set) var hits: [Hit] = []
  private(set) var loading = false
  private(set) var failed = false
  private var more = false
  var action: String? {
    if failed { return "Try Again" }
    if loading { return "Searching chats…" }
    return more ? "Show More" : nil
  }
  var changed: () -> Void = {}

  func update(_ text: String, project: String?, online: Bool) {
    let next = online ? text.trimmingCharacters(in: .whitespacesAndNewlines) : ""
    guard query != next || self.project != project else { return }
    generation += 1
    query = next
    self.project = project
    hits = []
    failed = false
    more = false
    loading = false
    if next.isEmpty {
      AppModel.shared.send(["type": "search", "query": "", "more": false])
    } else {
      load()
    }
  }

  func load() {
    guard !loading, !query.isEmpty else { return }
    loading = true
    failed = false
    let token = generation
    var action: [String: Any] = ["type": "search", "query": query, "more": more]
    action["projectPath"] = project
    Task {
      guard generation == token else { return }
      do {
        let data = try await AppModel.shared.request(action)
        let page = try await Task.detached {
          try JSONDecoder().decode(Page?.self, from: data)
        }.value
        guard generation == token else { return }
        if let page {
          // A result opens its chat, not the message, so a chat that says it often is still one row.
          var listed = Set(hits.map(\.threadId))
          hits.append(contentsOf: page.results.filter { listed.insert($0.threadId).inserted })
          more = page.nextCursor != nil
        }
      } catch {
        guard generation == token else { return }
        failed = true
      }
      loading = false
      changed()
    }
  }
}
