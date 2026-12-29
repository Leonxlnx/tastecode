import UIKit

struct StepsLayout {
  enum Piece {
    case line(WorkStepLine)
    case note(DocLayout)
    case output(OutputLayout)
    case helper(String)
  }
  struct Placed {
    let id: String
    let frame: CGRect
    let piece: Piece
  }
  let heading: WorkHeading
  let width: CGFloat
  let pieces: [Placed]
  let height: CGFloat
}

struct WorkHeading {
  let title: String
  let since: Double?
  let waiting, expandable, expanded, wraps: Bool
  let lead, clockWidth, height: CGFloat
  static let disclosure: CGFloat = 22

  init(title: String, since: Double?, waiting: Bool, expandable: Bool, expanded: Bool, width: CGFloat,
    style: TranscriptStyle, scale: CGFloat) {
    self.since = since
    self.expandable = expandable
    self.expanded = expanded
    self.waiting = waiting
    self.title = expanded && since != nil && !waiting ? "Work so far" : title
    lead = min(32, max(16, style.subheadline.pointSize + 1)) + 10
    // Reserve both slots before there is anything to open. Neither a new step nor a
    // change from seconds to minutes can move the clock or its trailing edge.
    clockWidth = since == nil ? 0 : min(width * 0.38, ceil(("59m 59s" as NSString)
      .size(withAttributes: [.font: style.footnote.monospacedDigits]).width) + 8)
    wraps = since == nil || style.subheadline.pointSize > 22
    let room = max(1, width - lead - clockWidth - Self.disclosure)
    let lines = wraps ? InlineText.measure(
      NSAttributedString(string: self.title, attributes: [.font: style.subheadline]),
      width: room, scale: scale).height : ceil(style.subheadline.lineHeight)
    height = title.isEmpty ? 0 : max(44, lines + 8)
  }
}

extension UIColor {
  // The desktop's --nd-text-2, --nd-text-3, --yl-add and --yl-del.
  private static func workColor(_ light: Int, _ dark: Int) -> UIColor {
    UIColor { traits in
      if traits.accessibilityContrast == .high { return .label }
      let rgb = traits.userInterfaceStyle == .dark ? dark : light
      return UIColor(
        red: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
        blue: CGFloat(rgb & 255) / 255, alpha: 1)
    }
  }
  static let workVerb = workColor(0x606065, 0xa2a2a6)
  static let workDetail = workColor(0x6e6e73, 0x86868b)
  static let workAdd = workColor(0x2f8a4e, 0x55c07f)
  static let workDelete = workColor(0xc4473a, 0xee7064)
}

func workCounts(added: Int, removed: Int, font: UIFont) -> NSAttributedString {
  let text = NSMutableAttributedString(
    attributedString: lineCounts(added: added, removed: removed, font: font))
  text.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: text.length)) {
    value, range, _ in
    guard let color = value as? UIColor else { return }
    text.addAttribute(
      .foregroundColor, value: color == .systemRed ? UIColor.workDelete : UIColor.workAdd,
      range: range)
  }
  return text
}

private func elapsed(_ since: Double) -> String {
  WorkNow.duration(milliseconds: Date().timeIntervalSince1970 * 1000 - since)
}

struct WorkStepLine {
  let step: StepView
  let open: Bool
  let text: NSAttributedString
  let tail: NSAttributedString
  let height: CGFloat
  let truncated: Bool
  let tailWidth: CGFloat
  let iconSize: CGFloat
  let large: Bool
  let wordsSize: CGSize

  init(_ step: StepView, open: Bool, width: CGFloat, style: TranscriptStyle, scale: CGFloat) {
    self.step = step
    self.open = open
    let thought = step.mark == .thinking
    let words = NSMutableAttributedString(
      string: step.title,
      attributes: [.font: thought ? style.footnote : style.subheadline,
        .foregroundColor: thought ? UIColor.secondaryLabel : UIColor.label])
    if let detail = step.detail {
      words.append(
        NSAttributedString(
          string: (step.mono == true ? " " : "  ") + detail,
          attributes: [
            .font: step.mono == true ? style.footnoteMono : style.subheadline,
            .foregroundColor: UIColor.secondaryLabel,
          ]))
    }
    if style.subheadline.pointSize > 22 {
      let paragraph = NSMutableParagraphStyle()
      paragraph.lineBreakMode = .byCharWrapping
      paragraph.baseWritingDirection = .natural
      words.addAttribute(
        .paragraphStyle, value: paragraph, range: NSRange(location: 0, length: words.length))
    }
    text = words
    let end = NSMutableAttributedString()
    if let added = step.added, let removed = step.removed, added + removed > 0 {
      end.append(workCounts(added: added, removed: removed, font: style.footnote))
    }
    let status = step.note ?? (step.running && !thought ? "Running" : nil)
    for value in [status, step.time].compactMap({ $0 }) {
      end.append(
        NSAttributedString(
          string: (end.length == 0 ? "" : "  ") + value,
          attributes: [.font: style.footnote.monospacedDigits, .foregroundColor: UIColor.secondaryLabel]))
    }
    tail = end
    iconSize = min(32, max(16, style.subheadline.pointSize + 1))
    let lead = iconSize + 10
    let reserve = ceil(end.size().width)
    tailWidth = min(width * 0.5, reserve)
    let available = max(1, width - lead - WorkHeading.disclosure)
    let room = max(1, available - (reserve > 0 ? tailWidth + 8 : 0))
    let single = words.size()
    large = step.helperId != nil || reserve > tailWidth ||
      (style.subheadline.pointSize > 22 && ceil(single.width) > room)
    wordsSize = large ? InlineText.measure(words, width: available, scale: scale) : single
    truncated = !large && (ceil(wordsSize.width) > room || words.string.contains("\n"))
    if large {
      height = max(44,
        wordsSize.height + 16
        + (reserve > 0
          ? max(
            ceil(style.footnote.lineHeight),
            InlineText.measure(end, width: available, scale: scale).height) : 0))
    } else {
      height = max(34, ceil(style.subheadline.lineHeight) + 14)
    }
  }
}

/// One view per visible step. The layout queue already knows the height of every step.
final class StepsCell: TranscriptCell {
  private let header = WorkHeader()
  private var layout: StepsLayout?
  private var pieces: [String: UIView] = [:]
  private var visible = CGRect.zero

  override init(frame: CGRect) {
    super.init(frame: frame)
    header.addAction(
      UIAction { [weak self] _ in
        guard let self else { return }
        context?.toggle(row: key, part: nil)
      }, for: .touchUpInside)
    contentView.addSubview(header)
    header.isAccessibilityElement = true
  }
  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func prepareForReuse() {
    super.prepareForReuse()
    header.reset()
    layout = nil
    visible = .zero
    pieces.values.forEach { $0.removeFromSuperview() }
    pieces.removeAll()
  }

  override func apply(_ layout: RowLayout, animated: Bool) {
    guard case .steps(let steps) = layout.content else { return }
    let updating = self.layout?.heading.expanded == true && self.layout?.heading.since != nil
      && steps.heading.expanded && steps.heading.since != nil
    self.layout = steps
    let rtl = effectiveUserInterfaceLayoutDirection == .rightToLeft
    header.frame = CGRect(x: 0, y: 0, width: steps.width, height: steps.heading.height)
    header.show(steps.heading, style: context?.style, rtl: rtl)
    realize(refresh: true, updating: updating)
  }

  override func reveal(_ visible: CGRect, in list: UIView) {
    self.visible = convert(visible, from: list)
    realize(refresh: false)
  }

  private func realize(refresh: Bool, updating: Bool = false) {
    guard let layout else { return }
    let area =
      UIAccessibility.isVoiceOverRunning ? CGRect.infinite : visible.insetBy(dx: 0, dy: -450)
    var lo = 0
    var hi = layout.pieces.count
    while lo < hi {
      let mid = (lo + hi) / 2
      if layout.pieces[mid].frame.maxY < area.minY { lo = mid + 1 } else { hi = mid }
    }
    var keep = Set<String>()
    var order: [UIView] = header.isHidden ? [] : [header]
    for placed in layout.pieces.dropFirst(lo) {
      if placed.frame.minY > area.maxY { break }
      keep.insert(placed.id)
      let old = pieces[placed.id]
      if let old, !refresh {
        order.append(old)
        if let doc = old as? DocumentView {
          doc.onScreen = visible.offsetBy(dx: -placed.frame.minX, dy: -placed.frame.minY)
        }
        continue
      }
      let view: UIView
      switch placed.piece {
      case .line(let line):
        let button = old as? StepLineView ?? StepLineView()
        button.frame = placed.frame
        if updating, button.wasRunning != line.step.running { button.revealChange() }
        button.show(line, owner: context as? TranscriptController, key: key, rtl: effectiveUserInterfaceLayoutDirection == .rightToLeft)
        view = button
      case .note(let doc):
        let document = old as? DocumentView ?? DocumentView()
        document.context = context
        document.onScreen = visible.offsetBy(dx: -placed.frame.minX, dy: -placed.frame.minY)
        document.apply(doc)
        view = document
      case .helper(let id):
        let button = old as? UIButton ?? UIButton(type: .system)
        button.tintColor = .label
        button.titleLabel?.font = context?.style.subheadline
        button.setTitle("Open Helper", for: .normal)
        button.contentHorizontalAlignment = .leading
        let chat = context as? TranscriptController
        button.isEnabled = chat?.liveWork == true
        let action = UIAction(identifier: .init("openHelper")) { [weak chat] _ in chat?.showHelper(id) }
        button.addAction(action, for: .touchUpInside)
        view = button
      case .output(let output):
        let box = old as? StepOutput ?? StepOutput()
        box.show(output)
        view = box
      }
      var frame = placed.frame
      if effectiveUserInterfaceLayoutDirection == .rightToLeft { frame.origin.x = layout.width - frame.maxX }
      view.frame = frame
      if old == nil {
        pieces[placed.id] = view
        contentView.addSubview(view)
      }
      order.append(view)
    }
    for (id, view) in pieces where !keep.contains(id) {
      view.removeFromSuperview()
      pieces[id] = nil
    }
    if UIAccessibility.isVoiceOverRunning { accessibilityElements = order }
  }
}

private extension UIView {
  func revealChange() {
    guard !UIAccessibility.isReduceMotionEnabled else { return }
    // Fade in one string. Cross-dissolving two labels superimposes their glyphs.
    let fade = CABasicAnimation(keyPath: "opacity")
    fade.fromValue = 0.35
    fade.toValue = 1
    fade.duration = 0.18
    layer.add(fade, forKey: "step")
  }
}

private final class StepLineView: UIControl {
  private(set) var wasRunning: Bool?
  private let icon = UIImageView()
  private let words = UILabel()
  private let tail = UILabel()
  private let arrow = UIImageView()
  private var action: (() -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    [icon, words, tail, arrow].forEach(addSubview)
    arrow.contentMode = .center
    arrow.tintColor = .workDetail
    isAccessibilityElement = true
    addAction(UIAction { [weak self] _ in self?.action?() }, for: .touchUpInside)
  }
  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  // The rows sit closer together than a finger is wide: each also takes touches just outside it.
  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    bounds.insetBy(dx: 0, dy: min(0, (bounds.height - 44) / 2)).contains(point)
  }

  func show(_ line: WorkStepLine, owner: TranscriptController?, key: String, rtl: Bool) {
    let step = line.step
    wasRunning = step.running
    let expands = step.opens == true && (line.truncated || step.hasBody == true)
    isUserInteractionEnabled = (expands || step.helperId != nil) && owner?.liveWork == true
    accessibilityTraits = isUserInteractionEnabled ? .button : .staticText
    accessibilityLabel = [line.text.string, line.tail.string].filter { !$0.isEmpty }.joined(
      separator: ", ")
    accessibilityValue = expands ? (line.open ? "Open" : "Closed") : nil
    action = { [weak owner] in
      if let id = step.helperId, !expands {
        owner?.showHelper(id)
      } else {
        owner?.toggle(row: key, part: "step:" + step.id)
      }
    }
    words.textAlignment = rtl ? .right : .left
    tail.textAlignment = (rtl != line.large) ? .left : .right
    let size = line.iconSize
    icon.image = WorkMark.image(step.mark.rawValue, size: size)
    icon.tintColor = step.mark == .thinking ? .tertiaryLabel : .secondaryLabel
    icon.frame = CGRect(x: rtl ? bounds.width - size : 0, y: line.large ? 8 : (bounds.height - size) / 2, width: size, height: size)
    words.attributedText = line.text
    words.numberOfLines = line.large ? 0 : 1
    words.lineBreakMode =
      line.large ? .byCharWrapping : .byTruncatingTail
    tail.attributedText = line.tail
    tail.numberOfLines = line.large ? 0 : 1
    let x = size + 10
    let room = max(1, bounds.width - x - WorkHeading.disclosure)
    let end = line.tailWidth
    let gap: CGFloat = end == 0 ? 0 : 8
    let w = line.large ? room : max(1, room - end - gap)
    let h = line.large ? line.wordsSize.height : bounds.height
    words.frame = CGRect(x: x, y: line.large ? 8 : 0, width: w, height: h)
    tail.frame =
      line.large
      ? CGRect(x: x, y: h + 8, width: room, height: max(0, bounds.height - h - 8))
      : CGRect(x: x + room - end, y: 0, width: end, height: h)
    // An arrow on every step is a column of noise. The heading has the one that says it opens.
    arrow.isHidden = !line.open
    arrow.image = Tabler.image(
      line.open ? "chevron-down" : rtl ? "chevron-left" : "chevron-right", size: 12, fixed: true)
    if rtl {
      words.frame.origin.x = bounds.width - words.frame.maxX
      tail.frame.origin.x = bounds.width - tail.frame.maxX
    }
    arrow.frame = CGRect(x: rtl ? 0 : bounds.width - 14, y: 0, width: 14, height: bounds.height)
  }
}

/// One timer for the turn. No command, output delta or fold restarts it.
private final class WorkHeader: UIControl {
  private let words = UILabel()
  private let clock = UILabel()
  private let mark = UIImageView()
  private let arrow = UIImageView()
  private let spinner = UIActivityIndicatorView(style: .medium)
  private var heading: WorkHeading?
  private var timer: Timer?
  private var pending: DispatchWorkItem?
  private var shownAt: TimeInterval = 0

  override init(frame: CGRect) {
    super.init(frame: frame)
    for view in [words, clock, mark, arrow, spinner] {
      view.isAccessibilityElement = false
      addSubview(view)
    }
    mark.contentMode = .center
    mark.tintColor = .secondaryLabel
    arrow.contentMode = .center
    arrow.tintColor = .secondaryLabel
    spinner.color = .label
    spinner.transform = CGAffineTransform(scaleX: 0.75, y: 0.75)
    clock.textColor = .secondaryLabel
    clock.adjustsFontSizeToFitWidth = true
    clock.minimumScaleFactor = 0.65
    NotificationCenter.default.addObserver(self, selector: #selector(updateMark),
      name: UIAccessibility.reduceMotionStatusDidChangeNotification, object: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func reset() {
    heading = nil
    pending?.cancel()
    pending = nil
    words.text = nil
    words.layer.removeAllAnimations()
    updateClock()
    updateMark()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    updateClock()
    updateMark()
  }

  @objc private func updateMark() {
    let live = heading?.since != nil
    let moving = live && heading?.waiting != true && !UIAccessibility.isReduceMotionEnabled
    spinner.setAnimating(moving && window != nil)
    mark.isHidden = moving
    let symbol = heading?.waiting == true ? "pause.circle" : live ? "hourglass" : "clock"
    mark.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 13))
    if UIAccessibility.isReduceMotionEnabled { words.layer.removeAllAnimations() }
  }

  private func tick() {
    clock.text = heading?.since.map(elapsed)
    let state = heading.flatMap { $0.expandable ? ($0.expanded ? "Open" : "Closed") : nil }
    accessibilityValue = [clock.text, state].compactMap { $0 }.joined(separator: ", ")
  }

  private func updateClock() {
    tick()
    guard window != nil, heading?.since != nil else {
      timer?.invalidate()
      timer = nil
      return
    }
    guard timer == nil else { return }
    let timer = Timer(timeInterval: 1, repeats: true) { [weak self] timer in
      guard let self else { timer.invalidate(); return }
      self.tick()
    }
    RunLoop.main.add(timer, forMode: .common)
    self.timer = timer
  }

  func show(_ next: WorkHeading, style: TranscriptStyle?, rtl: Bool) {
    let previous = heading
    heading = next
    isHidden = next.height == 0
    isUserInteractionEnabled = next.expandable
    accessibilityLabel = next.title
    accessibilityTraits = next.expandable ? .button : .staticText
    words.font = style?.subheadline
    words.textAlignment = rtl ? .right : .left
    words.textColor = next.since == nil ? .secondaryLabel : .label
    words.numberOfLines = next.wraps ? 0 : 1
    clock.font = style?.footnote.monospacedDigits
    clock.textAlignment = rtl ? .left : .right
    let edge = bounds.width - WorkHeading.disclosure
    func slot(_ x: CGFloat, _ width: CGFloat) -> CGRect {
      CGRect(x: rtl ? bounds.width - x - width : x, y: 0, width: width, height: bounds.height)
    }
    mark.frame = slot(0, next.lead - 10)
    spinner.center = mark.center
    words.frame = slot(next.lead, max(1, edge - next.clockWidth - next.lead))
    clock.frame = slot(edge - next.clockWidth, next.clockWidth)
    arrow.isHidden = !next.expandable
    arrow.image = Tabler.image(
      next.expanded ? "chevron-down" : rtl ? "chevron-left" : "chevron-right", size: 13, fixed: true)
    arrow.frame = slot(bounds.width - 14, 14)
    updateMark()
    updateClock()
    guard previous?.title != next.title || previous?.since != next.since else { return }
    pending?.cancel()
    pending = nil
    guard next.title != words.text else { return }

    // Match the desktop's 900 ms hold for quick reads. Never delay a decision, an
    // explicit tap or the final summary. The timer never participates in the fade.
    let hold = previous?.since != nil && next.since != nil && !next.waiting
      && previous?.waiting == false && !next.wraps && previous?.expanded == next.expanded
      && words.text != "Thinking" && words.text != "Writing"
    let delay = hold ? shownAt + 0.9 - CACurrentMediaTime() : 0
    if delay > 0 {
      let work = DispatchWorkItem { [weak self] in self?.showWords(next.title) }
      pending = work
      DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: work)
    } else {
      showWords(next.title)
    }
  }

  private func showWords(_ title: String) {
    if window != nil, words.text != nil { words.revealChange() }
    words.text = title
    shownAt = CACurrentMediaTime()
  }
}

/// The desktop's 16-unit marks. A clear stroke cuts the detail out of the solid silhouette.
@MainActor enum WorkMark {
  private static var cache: [String: UIImage] = [:]
  static func image(_ name: String, size: CGFloat) -> UIImage {
    let key = "\(name):\(size)"
    if let cached = cache[key] { return cached }
    let image = UIGraphicsImageRenderer(size: CGSize(width: size, height: size)).image { canvas in
      let g = canvas.cgContext
      g.scaleBy(x: size / 16, y: size / 16)
      g.setLineCap(.round)
      g.setLineJoin(.round)
      func path(_ svg: String, stroke: CGFloat = 0) {
        g.addPath(SVGPath.parse(svg))
        if stroke == 0 {
          g.fillPath()
        } else {
          g.setLineWidth(stroke)
          g.strokePath()
        }
      }
      func dot(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat) {
        g.fillEllipse(in: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r))
      }
      switch name {
      case "read":
        path(
          "M4.6 1.6h4.75l3.85 3.85v7.05a1.9 1.9 0 0 1-1.9 1.9H4.6a1.9 1.9 0 0 1-1.9-1.9V3.5a1.9 1.9 0 0 1 1.9-1.9Z"
        )
        g.setBlendMode(.clear)
        path("M9.2 1.6v2.6a1.3 1.3 0 0 0 1.3 1.3h2.6", stroke: 1.2)
      case "edit", "file":
        path("M10.6 2.55a1.6 1.6 0 0 1 2.27 0l.58.58a1.6 1.6 0 0 1 0 2.27l-.9.9-2.85-2.85.9-.9Z")
        path(
          "M8.92 4.24 11.77 7.1 5.6 13.26a1.5 1.5 0 0 1-.7.39l-2.16.54a.6.6 0 0 1-.73-.73l.54-2.16c.06-.27.2-.51.39-.7l6.17-6.17Z"
        )
      case "thinking":
        path("M5.1 10.6a3.35 3.35 0 0 1-.55-6.65 4 4 0 0 1 7.2.6 3.05 3.05 0 0 1-.85 6.05Z")
        dot(4.7, 12.6, 1.3)
        dot(2.4, 14.6, 0.8)
      case "search":
        g.setLineWidth(1.6)
        g.strokeEllipse(in: CGRect(x: 2.5, y: 2.5, width: 9.2, height: 9.2))
        path("M10.6 10.6l3.1 3.1", stroke: 1.6)
      case "web":
        dot(8, 8, 6.4)
        g.setBlendMode(.clear)
        path(
          "M1 8h14M8 1.3c-1.55 1.75-2.35 4-2.35 6.7S6.45 12.95 8 14.7c1.55-1.75 2.35-4 2.35-6.7S9.55 3.05 8 1.3Z",
          stroke: 1.2)
      case "agent":
        path(
          "M4.6 1.9h6.8a3.1 3.1 0 0 1 3.1 3.1v4.6a3.1 3.1 0 0 1-3.1 3.1H8.6l-2.9 2a.6.6 0 0 1-.94-.5v-1.5h-.16a3.1 3.1 0 0 1-3.1-3.1V5a3.1 3.1 0 0 1 3.1-3.1Z"
        )
        g.setBlendMode(.clear)
        for x: CGFloat in [5.2, 8, 10.8] { dot(x, 7.3, 1.05) }
      default:
        UIBezierPath(roundedRect: CGRect(x: 1.5, y: 1.5, width: 13, height: 13), cornerRadius: 3.6)
          .fill()
        g.setBlendMode(.clear)
        if name == "changes" {
          path("M8 3.9v3.6M6.2 5.7h3.6M6.2 10.6h3.6", stroke: 1.5)
        } else if name == "run" || name == "command" {
          path("M4.9 5.6l2.2 2.2-2.2 2.2M8.6 10.4h2.6", stroke: 1.5)
        } else {
          path("M8.9 3.9 5.6 8.5h2.6l-1.1 3.6 3.3-4.6H7.8Z")
        }
      }
    }.withRenderingMode(.alwaysTemplate)
    cache[key] = image
    return image
  }
}
