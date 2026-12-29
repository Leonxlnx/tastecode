import UIKit

enum VisualValue: Decodable, Sendable {
  case null, string(String), number(Double), bool(Bool), array([VisualValue]), object([String: VisualValue])

  init(from decoder: Decoder) throws {
    guard decoder.codingPath.count < 64 else {
      throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Drawing too deep"))
    }
    let c = try decoder.singleValueContainer()
    if c.decodeNil() { self = .null }
    else if let s = try? c.decode(String.self) { self = .string(s) }
    else if let b = try? c.decode(Bool.self) { self = .bool(b) }
    else if let n = try? c.decode(Double.self) { self = .number(n) }
    else if let a = try? c.decode([VisualValue].self) { self = .array(a) }
    else { self = .object(try c.decode([String: VisualValue].self)) }
  }

  var array: [Self] { if case .array(let a) = self { return a }; return [] }
  var cells: [Self] { if case .array(let a) = self { return a }; return [self] }
  subscript(_ i: Int) -> Self { array.indices.contains(i) ? array[i] : .null }
  subscript(_ key: String) -> Self {
    if case .object(let o) = self { return o[key] ?? .null }
    return .null
  }
  var words: String {
    switch self {
    case .null: return ""
    case .string(let s): return s
    case .bool(let b): return String(b)
    case .number(let n): return Int64(exactly: n).map(String.init) ?? String(n)
    case .array(let a): return a.map(\.words).filter { !$0.isEmpty }.joined(separator: ", ")
    case .object(let o): return o.values.map(\.words).filter { !$0.isEmpty }.joined(separator: ", ")
    }
  }
  var number: Double? {
    if case .number(let n) = self { return n }
    guard case .string(let s) = self, let n = Double(s.filter { !$0.isWhitespace && $0 != "_" }), n.isFinite else { return nil }
    return n
  }
}

struct VisualSpec: Decodable, Sendable {
  let data: VisualValue
  init(data: VisualValue) { self.data = data }
  init(from decoder: Decoder) throws { data = try VisualValue(from: decoder) }
  subscript(_ key: String) -> VisualValue { data[key] }
  var type: String { self["type"].words }
  var title: String { self["title"].words }
  var note: String { self["note"].words }
  var unit: String { self["unit"].words }
  var items: [VisualValue] { self["items"].array }
  var rows: [VisualValue] { self["rows"].array }
  var cols: [VisualValue] { self["cols"].array }
  var series: [VisualValue] { self["series"].array }
  var lines: [String] { self["lines"].array.map(\.words) }
  var markdown: String { self["markdown"].words }
}

@MainActor final class VisualState {
  let source: String
  init(_ source: String = "") { self.source = source }
  var values: [Int: String] = [:]
  var selected: Int?
  var resize: ((Int?) -> Void)?
}

struct VisualContext {
  let state: VisualState
  let answer: String?
  let reply: @MainActor (String) -> Void

  // The next message can come from the computer or from a restored queue.
  @MainActor func field(_ index: Int, _ name: String) -> String? {
    guard let answer else { return state.values[index] }
    let prefix = name + ": "
    return answer.split(separator: "\n").first { $0.hasPrefix(prefix) }.map { String($0.dropFirst(prefix.count)) }
  }
}

protocol VisualBody: Sendable {
  var size: CGSize { get }
  var more: String { get }
  @MainActor func makeView(_ context: VisualContext) -> UIView
}

extension VisualBody {
  var more: String { "" }
}

/// Only immutable measurements live in BlockCache. Answers and unfinished form
/// values belong to one chat, even when two questions have identical JSON.
final class VisualLayout: @unchecked Sendable {
  let source: String
  let spec: VisualSpec
  let body: (any VisualBody)?
  let labels: [(NSAttributedString, CGRect)]
  let frame: CGRect
  let height: CGFloat
  let spoken: String
  let copy: NSAttributedString

  init?(_ source: String, width: CGFloat, style: TranscriptStyle, scale: CGFloat, selection: Int? = nil) {
    let spec: VisualSpec
    if source == "…" { spec = VisualSpec(data: .null) }
    else {
      guard let decoded = try? JSONDecoder().decode(VisualSpec.self, from: Data(source.utf8)),
        !decoded.markdown.isEmpty else { return nil }
      spec = decoded
    }
    self.source = source
    self.spec = spec
    let body = VisualCards.body(spec, width: width, style: style, scale: scale, selection: selection)
      ?? VisualCharts.body(spec, width: width, style: style, scale: scale)
    self.body = body
    var y: CGFloat = 4
    var labels: [(NSAttributedString, CGRect)] = []
    func add(_ text: String, _ font: UIFont, _ color: UIColor, gap: CGFloat) {
      guard !text.isEmpty else { return }
      let string = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color])
      let h = ceil(InlineText.measure(string, width: width, scale: scale).height) + 2
      labels.append((string, CGRect(x: 0, y: y, width: width, height: h)))
      y += h + gap
    }
    add(spec.title, style.headline, .label, gap: 10)
    frame = CGRect(x: 0, y: y, width: width, height: body?.size.height ?? (source == "…" ? 132 : 0))
    y = frame.maxY
    if body == nil && source != "…" {
      let lines = spec.lines.filter { !$0.isEmpty }.joined(separator: "\n")
      add(lines.isEmpty ? spec.markdown : lines, style.subheadline, .label, gap: 0)
    }
    if let more = body?.more, !more.isEmpty { y += 6; add(more, style.footnote, .secondaryLabel, gap: 0) }
    if !spec.note.isEmpty { y += 8; add(spec.note, style.footnote, .secondaryLabel, gap: 0) }
    self.labels = labels
    height = y + 4
    var words = spec.lines.joined(separator: "\n")
    var markdown = spec.markdown
    if case .object(let values) = spec["compact"], !values.isEmpty {
      // Match a whole formatted number once. A smaller value can be the
      // suffix of another one in the same row.
      let pattern = values.keys.sorted { $0.count > $1.count }
        .map(NSRegularExpression.escapedPattern(for:)).joined(separator: "|")
      if let regex = try? NSRegularExpression(pattern: "(?<![0-9])(?:" + pattern + ")(?![0-9])") {
        func compact(_ string: String) -> String {
          let result = NSMutableString(string: string)
          for match in regex.matches(in: string, range: NSRange(location: 0, length: result.length)).reversed() {
            if let n = values[result.substring(with: match.range)]?.number {
              result.replaceCharacters(in: match.range, with: chartNumber(n))
            }
          }
          return result as String
        }
        words = compact(words)
        markdown = compact(markdown)
      }
    }
    spoken = [spec.title, words, spec.note].filter { !$0.isEmpty }.joined(separator: "\n")
    copy = NSAttributedString(string: markdown, attributes: [.font: style.body, .foregroundColor: UIColor.label])
  }
}

final class VisualCard: UIView {
  private var layout: VisualLayout?
  private var state: VisualState?
  private var answer: String?

  func apply(_ layout: VisualLayout, context: VisualContext) {
    guard self.layout !== layout || state !== context.state || answer != context.answer else { return }
    self.layout = layout
    state = context.state
    answer = context.answer
    subviews.forEach { $0.removeFromSuperview() }
    let interactive = ["choices", "form", "faq", "tabs", "table", "checklist", "commands", "palette", "lines"].contains(layout.spec.type)
    isAccessibilityElement = !interactive
    accessibilityLabel = interactive ? nil : layout.spoken
    for (text, frame) in layout.labels {
      let label = UILabel(frame: frame)
      label.numberOfLines = 0
      label.attributedText = text
      addSubview(label)
    }
    if let body = layout.body {
      let view = body.makeView(context)
      view.frame = layout.frame
      addSubview(view)
      if layout.spec.type == "lines" {
        let summary = UILabel(frame: layout.frame)
        summary.accessibilityLabel = layout.spoken
        summary.isAccessibilityElement = true
        insertSubview(summary, belowSubview: view)
      }
    } else if layout.source == "…" {
      accessibilityLabel = "Drawing"
      for i in 0..<4 {
        let bar = UIView(frame: CGRect(x: 0, y: CGFloat(i * 30 + 12), width: bounds.width * [0.42, 0.9, 0.68, 0.78][i], height: 12))
        bar.layer.cornerRadius = 6
        bar.backgroundColor = .tertiarySystemFill
        addSubview(bar)
      }
    }
  }
}

@MainActor final class VisualReplies {
  private var answers: [String: String] = [:]
  private var states: [String: [Int: VisualState]] = [:]
  private var sending: String?

  // Called on transcript order or queue changes, never for a text delta.
  func update(_ store: ThreadStore, waiting: String?) -> Set<String> {
    var next = waiting
    var changed = Set<String>()
    var current: [String: String] = [:]
    for key in store.order.reversed() {
      guard let row = store.rows[key]?.row else { continue }
      if row.kind == .user { next = row.text ?? "" }
      if row.kind == .assistant {
        current[key] = next
        if answers[key] != next { changed.insert(key) }
      }
    }
    answers = current
    states = states.filter { store.rows[$0.key] != nil }
    return changed
  }

  func context(_ key: String, index: Int, layout: VisualLayout, store: ThreadStore, controller: TranscriptController) -> VisualContext {
    let form = layout.spec.type == "form"
    let existing = states[key]?[index]
    let state = existing.flatMap { $0.source == layout.source ? $0 : nil } ?? VisualState(layout.source)
    state.resize = { [weak controller] selection in
      controller?.selectVisual(key, index: index, selection: selection)
    }
    states[key, default: [:]][index] = state
    return VisualContext(state: state, answer: answers[key]) { [weak self, weak controller] text in
      guard let self, let controller, self.sending == nil, self.answers[key] == nil, self.states[key]?[index] === state,
        !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
        store.rows[key]?.row.kind == .assistant,
        !PhoneQueue.shared.items.contains(where: { $0.group == store.id }), store.meta?.queue.isEmpty != false
      else { return }
      guard let owner = Drafts.shared.computer, let meta = store.meta, !meta.archived else {
        controller.showProblem("Open this chat on the computer to send a reply.")
        return
      }
      let setup = meta.setup
      let prompt = WaitingPrompt(id: (form ? "local:form-reply:" : "local:") + UUID().uuidString,
        key: store.id, threadId: store.id, text: text, pictures: [],
        source: setup.sourceKey ?? "", model: setup.model ?? "", effort: setup.effort ?? "",
        tier: setup.tier ?? "", access: setup.access, isolate: false, plan: false,
        chatTitle: meta.title, created: Date.now.timeIntervalSince1970 * 1000,
        sourceName: setup.sourceName, modelName: setup.modelName, mark: setup.mark)
      self.sending = text
      Task {
        defer { self.sending = nil }
        do {
          try await PhoneQueue.shared.append(prompt, owner: owner, steer: false)
          controller.followQueue()
        } catch { controller.showProblem(error.localizedDescription) }
      }
    }
  }
}
