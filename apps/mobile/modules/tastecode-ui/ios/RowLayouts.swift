import UIKit

/// A row's open folds, copied off the row so its layout can be made anywhere.
struct RowUI: Sendable, Equatable {
  var bodies: [String: StepBody] = [:]
  var expanded = false
  var openRuns: Set<String> = []
  /// A queued message shows all its words: tapping it opens its menu instead of unfolding it.
  var whole = false
}

/// One transcript row laid out at one width: its height, the space it leaves
/// below, and what its cell places.
struct RowLayout: @unchecked Sendable {
  enum Content {
    case assistant(DocLayout)
    case user(UserLayout)
    case steps(StepsLayout)
    case notice(NSAttributedString)
    case error(NSAttributedString, text: CGRect)
    case files(FilesLayout)
    case plan(PlanLayout)
    case older(loading: Bool)
    case placeholder(PlaceholderLayout)
  }

  let content: Content
  var height: CGFloat
  var waiting: WaitingBubble?
  var check: CheckReport?
  /// Added to the gap below the row: an answer follows its work closely.
  var after: CGFloat = 0
}

extension RowLayout {
  /// The pictures a row shows; it is laid out again when one of them arrives.
  var images: Set<String> {
    switch content {
    case .assistant(let doc): return doc.images
    case .user(let user): return Set(user.attachments.map(\.path))
    case .steps(let steps):
      return steps.pieces.reduce(into: Set<String>()) { result, placed in
        if case .note(let doc) = placed.piece { result.formUnion(doc.images) }
      }
    default: return []
    }
  }
}

struct UserLayout {
  /// The whole message, to select or copy.
  let text: NSAttributedString?
  /// The same text in pieces, placed inside the bubble.
  let doc: DocLayout
  let bubble: CGRect
  let attachments: [(path: String, frame: CGRect)]
  /// Where Show more sits inside the bubble of a long message; nothing for a short one.
  var more: CGRect?
  var expanded = false
  static let padding = UIEdgeInsets(top: 10, left: 15, bottom: 10, right: 15)
}

struct PlanLayout {
  let title: NSAttributedString
  let items: [(status: String, text: NSAttributedString, frame: CGRect)]
  let lineHeight: CGFloat
}

struct PlaceholderLayout {
  let loading: Bool
  let message: NSAttributedString?
  let messageFrame: CGRect
  let buttonY: CGFloat
}

enum RowLayouts {
  static func make(
    _ row: RowView, ui: RowUI, width: CGFloat, style: TranscriptStyle, images: ImageSizes, scale: CGFloat
  ) -> RowLayout {
    switch row.kind {
    case .assistant:
      if let check = row.check {
        let doc = DocumentBuilder.layout(row.text ?? "", width: max(1, width - 24), style: style.noteStyle ?? style,
          images: images, scale: scale, streaming: false)
        let button = check.action == nil ? 0 : max(44, ceil(style.subheadline.lineHeight * 2) + 10)
        return RowLayout(content: .assistant(doc), height: doc.height + 24 + button, check: check)
      }
      let doc = DocumentBuilder.layout(row.text ?? "", width: width, style: style, images: images, scale: scale, streaming: row.streaming == true, visuals: true, selections: ui.openRuns)
      return RowLayout(content: .assistant(doc), height: doc.height)
    case .user:
      let layout = user(row, ui: ui, width: width, style: style, scale: scale)
      return RowLayout(content: .user(layout), height: layout.bubble.maxY)
    case .steps:
      let layout = steps(row, ui: ui, width: width, style: style, images: images, scale: scale)
      return RowLayout(content: .steps(layout), height: layout.height, after: -16)
    case .files:
      let card = FilesLayout(row: row, ui: ui, width: width, style: style, scale: scale)
      return RowLayout(content: .files(card), height: card.height)
    case .notice:
      let paragraph = NSMutableParagraphStyle()
      paragraph.alignment = .center
      let text = NSAttributedString(
        string: row.text ?? "",
        attributes: [.font: style.footnote, .foregroundColor: UIColor.tertiaryLabel, .paragraphStyle: paragraph])
      return RowLayout(content: .notice(text), height: InlineText.measure(text, width: width, scale: scale).height)
    case .error:
      let text = NSAttributedString(
        string: row.text ?? "",
        attributes: [
          .font: style.subheadline, .foregroundColor: UIColor.label,
          .paragraphStyle: InlineText.paragraph(lineSpacing: 2),
        ])
      let icon: CGFloat = 26
      let size = InlineText.measure(text, width: width - icon, scale: scale)
      return RowLayout(
        content: .error(text, text: CGRect(x: icon, y: 0, width: width - icon, height: size.height)),
        height: size.height)
    }
  }

  static func older(loading: Bool) -> RowLayout {
    RowLayout(content: .older(loading: loading), height: 32)
  }

  static func plan(_ steps: [PlanView], width: CGFloat, style: TranscriptStyle, scale: CGFloat) -> RowLayout {
    let title = NSAttributedString(
      string: "Plan", attributes: [.font: style.subheadlineSemibold, .foregroundColor: UIColor.label])
    let line = InlineText.lineHeight(style.subheadline, scale: scale)
    var y = line + 8
    var items: [(String, NSAttributedString, CGRect)] = []
    for (index, step) in steps.enumerated() {
      if index > 0 { y += 8 }
      let text = NSAttributedString(
        string: step.text,
        attributes: [
          .font: style.subheadline,
          .foregroundColor: step.status == "done" ? UIColor.secondaryLabel : UIColor.label,
          .paragraphStyle: InlineText.paragraph(lineSpacing: 2),
        ])
      let size = InlineText.measure(text, width: width - 28, scale: scale)
      items.append((step.status, text, CGRect(x: 28, y: y, width: width - 28, height: size.height)))
      y += size.height
    }
    return RowLayout(content: .plan(PlanLayout(title: title, items: items, lineHeight: line)), height: y)
  }

  static func placeholder(_ meta: ThreadMetaView, width: CGFloat, style: TranscriptStyle, scale: CGFloat) -> RowLayout {
    let top: CGFloat = 120
    if meta.status == .loading {
      return RowLayout(
        content: .placeholder(PlaceholderLayout(loading: true, message: nil, messageFrame: .zero, buttonY: 0)),
        height: top + 20)
    }
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = .center
    let message = NSAttributedString(
      string: meta.error ?? "The chat could not be loaded.",
      attributes: [.font: style.subheadline, .foregroundColor: UIColor.secondaryLabel, .paragraphStyle: paragraph])
    let size = InlineText.measure(message, width: width - 40, scale: scale)
    let frame = CGRect(x: 20, y: top, width: width - 40, height: size.height)
    let layout = PlaceholderLayout(loading: false, message: message, messageFrame: frame, buttonY: frame.maxY + 12)
    return RowLayout(content: .placeholder(layout), height: frame.maxY + 12 + 44)
  }

  // MARK: Rows

  /// The first lines of a message too long to show whole, as on the desktop: past 18 lines or
  /// 1,400 characters it folds to six. Nothing for a message that fits.
  private static func opening(_ text: NSAttributedString, width: CGFloat, font: UIFont, scale: CGFloat) -> NSAttributedString? {
    let words = text.string as NSString
    let line = InlineText.lineHeight(font, scale: scale) + 2
    var breaks = 0
    var long = words.length > 1400
    if !long {
      words.enumerateSubstrings(in: NSRange(location: 0, length: words.length), options: [.byLines, .substringNotRequired]) { _, _, _, _ in breaks += 1 }
      long = breaks > 18 || InlineText.measure(text, width: width, scale: scale).height > line * 18.5
    }
    guard long else { return nil }
    func cut(_ length: Int) -> NSAttributedString {
      let end = words.rangeOfComposedCharacterSequences(for: NSRange(location: 0, length: length)).length
      let kept = (words.substring(to: end) as NSString).trimmingCharacters(in: .whitespacesAndNewlines)
      return NSAttributedString(string: kept + "…", attributes: text.attributes(at: 0, effectiveRange: nil))
    }
    var fits = 1
    var over = min(words.length, 1200)
    while over - fits > 1 {
      let middle = (fits + over) / 2
      if InlineText.measure(cut(middle), width: width, scale: scale).height <= line * 6.2 { fits = middle } else { over = middle }
    }
    // End between two words where there is a space near enough.
    let space = words.rangeOfCharacter(from: .whitespacesAndNewlines, options: .backwards,
      range: NSRange(location: max(0, fits - 24), length: min(24, fits)))
    return cut(space.location == NSNotFound || space.location == 0 ? fits : space.location)
  }

  private static func user(_ row: RowView, ui: RowUI, width: CGFloat, style: TranscriptStyle, scale: CGFloat) -> UserLayout {
    let padding = UserLayout.padding
    let widest = width - 48
    var y: CGFloat = 0
    var attachments: [(String, CGRect)] = []
    let paths = row.attachments ?? []
    if !paths.isEmpty {
      // Right-aligned, as many to a row as fit.
      let side: CGFloat = 88
      let perRow = max(1, Int((widest + 6) / (side + 6)))
      for (index, path) in paths.enumerated() {
        let rowIndex = index / perRow
        let column = index % perRow
        let inRow = min(perRow, paths.count - rowIndex * perRow)
        let x = width - CGFloat(inRow - column) * (side + 6) + 6
        attachments.append((path, CGRect(x: x, y: CGFloat(rowIndex) * (side + 6), width: side, height: side)))
      }
      y = (attachments.last?.1.maxY ?? 0)
    }
    let words = row.text ?? ""
    guard !words.isEmpty else {
      return UserLayout(
        text: nil, doc: .empty, bubble: CGRect(x: width, y: y, width: 0, height: 0), attachments: attachments)
    }
    if !attachments.isEmpty { y += 6 }
    let text = NSAttributedString(
      string: words,
      attributes: [
        .font: style.body, .foregroundColor: UIColor.label,
        .paragraphStyle: InlineText.paragraph(lineSpacing: 2),
      ])
    let room = widest - padding.left - padding.right
    let first = ui.whole ? nil : opening(text, width: room, font: style.body, scale: scale)
    let chunks = InlineText.chunks(first == nil || ui.expanded ? text : first!, width: room, scale: scale)
    let textWidth = first == nil ? chunks.map(\.frame.width).max() ?? 0 : room
    let textHeight = chunks.last?.frame.maxY ?? 0
    let doc = DocLayout(
      blocks: chunks.map {
        DocLayout.Block(frame: CGRect(x: 0, y: $0.frame.minY, width: textWidth, height: $0.frame.height), content: .text($0.text))
      },
      width: textWidth, height: textHeight, images: [])
    let bubbleWidth = textWidth + padding.left + padding.right
    let more = first == nil ? 0 : max(32, ceil(style.subheadline.lineHeight) + 12)
    let bubble = CGRect(
      x: width - bubbleWidth, y: y, width: bubbleWidth, height: textHeight + padding.top + padding.bottom + more)
    return UserLayout(text: text, doc: doc, bubble: bubble, attachments: attachments,
      more: first == nil ? nil : CGRect(x: 0, y: bubble.height - more - 4, width: bubbleWidth, height: more + 4),
      expanded: ui.expanded)
  }

  private static func steps(
    _ row: RowView, ui: RowUI, width: CGFloat, style: TranscriptStyle, images: ImageSizes, scale: CGFloat
  ) -> StepsLayout {
    let runs = row.runs ?? (row.steps ?? []).map { StepRunView(id: $0.id, steps: [$0]) }
    let live = row.live == true
    let title = row.summary ?? ""
    let fold = !title.isEmpty && !runs.isEmpty
    let open = fold && ui.expanded
    let heading = WorkHeading(
      title: title, since: live ? row.stepStartedAt : nil, waiting: live && row.waiting == true, expandable: fold,
      expanded: open, width: width, style: style, scale: scale)
    var y = heading.height
    var pieces: [StepsLayout.Placed] = []
    func place(_ id: String, _ piece: StepsLayout.Piece, _ x: CGFloat, _ height: CGFloat) {
      pieces.append(.init(id: id, frame: CGRect(x: x, y: y, width: width - x, height: height), piece: piece))
      y += height
    }
    if !fold || open {
      for run in runs {
        for step in run.steps {
          if step.mark == .note {
            let doc = DocumentBuilder.layout(step.title, width: width - heading.lead, style: style.noteStyle ?? style,
              images: images, scale: scale, color: .workVerb)
            y += 6
            place("n:" + step.id, .note(doc), heading.lead, doc.height)
            y += 6
            continue
          }
          let part = "step:" + step.id
          let body = ui.openRuns.contains(part) ? ui.bodies[part] : nil
          let line = WorkStepLine(step, open: body != nil, width: width, style: style, scale: scale)
          place("s:" + step.id, .line(line), 0, line.height)
          let x = line.iconSize + 10
          if let body {
            if let thought = body.thought {
              let doc = DocumentBuilder.layout(thought, width: width - x, style: style.noteStyle ?? style,
                images: images, scale: scale, color: .workVerb)
              place("t:" + step.id, .note(doc), x, doc.height)
            } else {
              let output = OutputLayout(body, showWhole: line.truncated, width: width - x, style: style, scale: scale)
              place("o:" + step.id, .output(output), x, output.height)
            }
            if let id = step.helperId {
              place("helper:" + step.id, .helper(id), x, max(44, ceil(style.subheadline.lineHeight) + 10))
            }
            y += 8
          }
        }
      }
    }
    return StepsLayout(heading: heading, width: width, pieces: pieces, height: y)
  }
}
