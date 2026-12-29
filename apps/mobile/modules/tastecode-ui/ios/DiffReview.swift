import UIKit
import CryptoKit
import CoreText

struct ReviewFile {
  enum Row {
    case line(Int)
    case note(Int)
    case context(Range<Int>)
    case message(String)
    case summary(String)
  }
  let path: String
  let version: String
  let kept: Bool
  let hunks: [DiffHunk]
  let key: String
  let fingerprint: String
  let ext: String
  let added: Int
  let removed: Int
  let summary: String?
  let lines: [DiffLine]
  let pairs: [Int: Int]
  let breaks: Set<Int>
  var rows: [Row] = []
  var viewed = false
  var folded = false
  var expanded = false
  var visibleContext = Set<Int>()

  init(_ file: DiffFile, thread: String, version: String) {
    path = file.path
    self.version = version
    kept = file.decision == "accept"
    hunks = file.hunks
    ext = (file.path as NSString).pathExtension.lowercased()
    key = Data(SHA256.hash(data: Data((thread + "\0" + file.path).utf8))).base64EncodedString()
    // Binary patches carry no bytes. Invalidate conservatively on a new checkout version.
    var hash = SHA256()
    func feed(_ text: String) { hash.update(data: Data((text + "\0").utf8)) }
    feed(file.status)
    feed(file.previousPath ?? "")
    if file.hunks.isEmpty { feed(version) }
    var flat: [DiffLine] = []
    var pair = [Int: Int]()
    var gaps = Set<Int>()
    var plus = 0, minus = 0
    var oversized = false
    for hunk in file.hunks {
      feed(hunk.id)
      feed("\(hunk.oldStart),\(hunk.newStart)")
      if !flat.isEmpty { gaps.insert(flat.count) }
      var deletions = flat.count
      var remaining = 0
      for line in hunk.lines {
        feed(line.kind)
        feed(line.text)
        if line.noNewlineAtEnd == true { feed("no newline") }
        oversized = oversized || line.text.utf8.count > 4096
        switch line.kind {
        case "deletion":
          if flat.last?.kind != "deletion" || gaps.contains(flat.count) {
            deletions = flat.count
            remaining = 0
          }
          remaining += 1
          minus += 1
        case "addition":
          if remaining > 0 {
            pair[flat.count] = deletions
            pair[deletions] = flat.count
            deletions += 1
            remaining -= 1
          }
          plus += 1
        default: remaining = 0
        }
        flat.append(line)
      }
    }
    added = plus
    removed = minus
    fingerprint = Data(hash.finalize()).base64EncodedString()
    lines = flat
    pairs = pair
    breaks = gaps
    let name = (file.path as NSString).lastPathComponent.lowercased()
    let generated = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "cargo.lock", "go.sum", "bun.lock"].contains(name)
      || name.contains(".min.") || name.contains(".generated.") || ext == "map"
      || flat.prefix(5).contains { $0.text.lowercased().contains("@generated") }
    var details: [String] = []
    if let previous = file.previousPath { details.append("Renamed from \(previous)") }
    if file.status == "deleted" { details.append("Deleted") }
    if ["jpg","jpeg","png","gif","webp","heic","avif","bmp","ico","svg"].contains(ext) {
      details.append("Image · No preview")
    } else if file.binary { details.append("Binary file") }
    else if flat.isEmpty && details.isEmpty { details.append("No text changes") }
    else if generated { details.append("Generated file") }
    else if flat.count > 1500 || oversized { details.append("Large file") }
    summary = details.isEmpty ? nil : details.joined(separator: " · ")
  }

  mutating func layout(notes: Set<Int> = []) {
    rows.removeAll(keepingCapacity: true)
    guard !folded else { return }
    if let summary {
      rows.append(.summary(summary))
      if !expanded { return }
    }
    var index = 0
    while index < lines.count {
      if breaks.contains(index) { rows.append(.message("⋯")) }
      if lines[index].kind == "context" {
        var end = index + 1
        while end < lines.count && !breaks.contains(end) && lines[end].kind == "context" { end += 1 }
        // The few lines git keeps around a change are what makes it readable; only a long run folds.
        if end - index > 8 {
          rows.append(.context(index..<end))
          if !visibleContext.contains(index) { index = end; continue }
        }
        for i in index..<end {
          rows.append(.line(i))
          if notes.contains(i) { rows.append(.note(i)) }
        }
        index = end
      } else {
        rows.append(.line(index))
        if notes.contains(index) { rows.append(.note(index)) }
        index += 1
      }
    }
  }
}

struct ReviewNote {
  let section: Int
  let range: ClosedRange<Int>
  var text: String

  func location(_ file: ReviewFile) -> String {
    let lines = file.lines[range]
    func span(_ numbers: [Int], _ side: String) -> String? {
      guard let first = numbers.first, let last = numbers.last else { return nil }
      return "\(side) L\(first)" + (first == last ? "" : "–L\(last)")
    }
    let old = lines.contains { $0.kind == "deletion" } ? span(lines.compactMap(\.oldLine), "old") : nil
    let new = span(lines.compactMap(\.newLine), "new")
    return ([file.path] + [old, new].compactMap { $0 }).joined(separator: " · ")
  }

  func message(_ file: ReviewFile) -> String {
    let quote = file.lines[range].map { "> " + $0.text }.joined(separator: "\n")
    return "\(location(file))\n\(quote)\n\n\(text)"
  }
}

/// Only measure visible rows. Wrap between words, and inside one only when it alone is wider than the line.
enum ReviewLayout {
  /// Above and below a line of code. A row is as tall as its text, not as a button: code is read far
  /// more than it is tapped, and the note's title names the line that was hit.
  static let padding: CGFloat = 2

  static func preview(_ text: String) -> String {
    text.utf8.count > 4096 ? String(decoding: text.utf8.prefix(512), as: UTF8.self) + "… (copy for full line)" : text
  }

  static func height(_ text: String, font: CTFont, width: CGFloat, indent: CGFloat, lineHeight: CGFloat) -> CGFloat {
    let string = NSAttributedString(string: text, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
    let setter = CTTypesetterCreateWithAttributedString(string)
    var offset = 0, count = 0
    while offset < string.length {
      let available = max(1, width - (count == 0 ? 0 : indent))
      let length = CTTypesetterSuggestLineBreak(setter, offset, Double(available))
      offset += max(1, length)
      count += 1
    }
    return CGFloat(max(1, count)) * lineHeight + padding * 2
  }
}

final class ReviewLineCell: UITableViewCell {
  private let gutter = UILabel()
  private let scroll = UIScrollView()
  private let code = UILabel()
  private let stripe = UIView()
  private var work: Task<DiffHighlighter.Marks, Never>?
  private var wrap = true
  private var inset: CGFloat = 0

  override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
    super.init(style: style, reuseIdentifier: reuseIdentifier)
    selectionStyle = .none
    isAccessibilityElement = true
    accessibilityTraits = .button
    gutter.textColor = .secondaryLabel
    gutter.textAlignment = .right
    gutter.adjustsFontSizeToFitWidth = true
    code.numberOfLines = 0
    code.isUserInteractionEnabled = false
    scroll.showsHorizontalScrollIndicator = false
    contentView.addSubview(scroll)
    scroll.addSubview(code)
    contentView.addSubview(gutter)
    contentView.addSubview(stripe)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func cancel() {
    work?.cancel()
    work = nil
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let bounds = contentView.bounds
    stripe.frame = CGRect(x: 0, y: 0, width: 3, height: bounds.height)
    gutter.frame = CGRect(x: 4, y: ReviewLayout.padding, width: inset - 12, height: ceil(code.font.lineHeight))
    scroll.frame = CGRect(x: inset, y: 0, width: max(1, bounds.width - inset - 10), height: bounds.height)
    let width = wrap ? scroll.bounds.width : max(scroll.bounds.width, ceil(code.intrinsicContentSize.width) + 2)
    code.frame = CGRect(x: 0, y: 0, width: width, height: bounds.height)
    scroll.contentSize = code.frame.size
  }

  func display(_ file: ReviewFile, index: Int, font: UIFont, inset: CGFloat, wrap: Bool,
               cache: NSCache<NSString, DiffHighlighter.Marks>) {
    cancel()
    self.inset = inset
    self.wrap = wrap
    let line = file.lines[index]
    let side = line.kind == "deletion" ? "Old" : "New"
    let number = line.newLine ?? line.oldLine ?? 0
    gutter.font = .monospacedDigitSystemFont(ofSize: font.pointSize * 0.9, weight: .regular)
    gutter.text = String(number)
    let tint: UIColor = line.kind == "addition" ? .systemGreen : line.kind == "deletion" ? .systemRed : .clear
    stripe.backgroundColor = tint
    let fill: UIColor = line.kind == "context" ? .clear : tint.withAlphaComponent(0.10)
    backgroundColor = fill
    contentView.backgroundColor = .clear
    accessibilityLabel = "\(line.kind), \(side) line \(number), \(ReviewLayout.preview(line.text))"
    accessibilityHint = "Tap to copy or comment. Hold and drag to select lines."
    code.font = font
    code.numberOfLines = wrap ? 0 : 1
    scroll.isUserInteractionEnabled = !wrap
    scroll.contentOffset = .zero
    let paragraph = NSMutableParagraphStyle()
    paragraph.headIndent = wrap ? font.pointSize : 0
    paragraph.lineBreakMode = wrap ? .byWordWrapping : .byClipping
    paragraph.baseWritingDirection = .leftToRight
    let text = ReviewLayout.preview(line.text)
    let base = NSMutableAttributedString(string: text, attributes: [
      .font: font, .foregroundColor: UIColor.label, .paragraphStyle: paragraph,
    ])
    func apply(_ marks: DiffHighlighter.Marks) {
      for (range, ink) in marks.tokens {
        base.addAttribute(.foregroundColor, value: ink.color, range: range)
      }
      for range in marks.changes {
        base.addAttribute(.backgroundColor, value: tint.withAlphaComponent(0.28), range: range)
      }
    }
    let key = "\(file.key):\(file.fingerprint):\(index)" as NSString
    if let marks = cache.object(forKey: key) {
      apply(marks)
      code.attributedText = base
    } else {
      code.attributedText = base
      let paired = file.pairs[index].map { file.lines[$0].text }
      let ext = file.ext
      let task = Task.detached(priority: .userInitiated) { DiffHighlighter.scan(text, ext: ext, paired: paired) }
      work = task
      Task { [weak self] in
        let marks = await task.value
        guard !task.isCancelled, let self else { return }
        cache.setObject(marks, forKey: key, cost: 32 * (marks.tokens.count + marks.changes.count + 1))
        apply(marks)
        self.code.attributedText = base
      }
    }
    setNeedsLayout()
  }
}

private extension DiffHighlighter.Ink {
  var color: UIColor {
    if self == .comment { return .secondaryLabel }
    return UIColor { traits in
      let dark = traits.userInterfaceStyle == .dark
      let rgb: Int
      switch self {
      case .keyword: rgb = dark ? 0xD5B4FF : 0x67319B
      case .literal: rgb = dark ? 0xF5CE97 : 0x794511
      case .number: rgb = dark ? 0x83DBE9 : 0x075C68
      default: rgb = dark ? 0xA6CAFF : 0x184D96
      }
      return UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                     blue: CGFloat(rgb & 255) / 255, alpha: 1)
    }
  }
}

/// Keep the selected lines and just enough context to find them after an edit.
struct SavedReviewNote: Codable {
  let path, version, fingerprint, text, message: String
  let start: Int
  let quote: [DiffLine]
  let before, after: [String]

  init(_ note: ReviewNote, file: ReviewFile) {
    path = file.path
    version = file.version
    fingerprint = file.fingerprint
    text = note.text
    message = note.message(file)
    start = note.range.lowerBound
    quote = Array(file.lines[note.range])
    before = file.lines[..<note.range.lowerBound].suffix(3).reversed().map(\.text)
    after = file.lines[(note.range.upperBound + 1)...].prefix(3).map(\.text)
  }

  /// Numbering shifts after a reject. Prefer the same surrounding lines, then the closest match.
  func moved(to file: ReviewFile, section: Int) -> ReviewNote? {
    guard let prior = quote.first, file.lines.count >= quote.count else { return nil }
    if fingerprint == file.fingerprint, start >= 0, start <= file.lines.count - quote.count {
      return ReviewNote(section: section, range: start...(start + quote.count - 1), text: text)
    }
    var best: (start: Int, score: Int, distance: Int)?
    for start in 0...(file.lines.count - quote.count) {
      let end = start + quote.count - 1
      guard file.lines[start...end].elementsEqual(quote, by: { $0.kind == $1.kind && $0.text == $1.text }),
        !file.breaks.contains(where: { $0 > start && $0 <= end }) else { continue }
      var score = 0
      for (a, b) in zip(before, file.lines[..<start].reversed()) where a == b.text { score += 1 }
      for (a, b) in zip(after, file.lines[(end + 1)...]) where a == b.text { score += 1 }
      let line = file.lines[start]
      let distance = abs((line.newLine ?? line.oldLine ?? 0) - (prior.newLine ?? prior.oldLine ?? 0))
      if let best, best.score > score || (best.score == score && best.distance <= distance) { continue }
      best = (start, score, distance)
    }
    guard let best else { return nil }
    return ReviewNote(section: section, range: best.start...(best.start + quote.count - 1), text: text)
  }
}
