import UIKit

private func ticks(_ low: Double, _ high: Double) -> [Double] {
  let pad = low == high ? (low == 0 ? 1 : abs(low) * 0.1) : 0
  let a = low - pad, b = high + pad
  let raw = (b - a) / 4
  guard raw.isFinite, raw > 0 else { return low < high ? [low, high] : [-1, 1] }
  let size = pow(10, floor(log10(raw)))
  let step = [1, 2, 2.5, 5, 10].map { $0 * size }.first { $0 >= raw * 0.999 } ?? raw
  let start = floor(a / step + 1e-9) * step
  let end = ceil(b / step - 1e-9) * step
  var result: [Double] = []
  for i in 0..<12 {
    let v = start + Double(i) * step
    if !v.isFinite || v > end + step / 2 { break }
    result.append(abs(v) < step * 1e-9 ? 0 : v)
  }
  return result.count > 1 && result.last! > result[0] ? result : [a, b]
}

private func spaced(_ count: Int, room: CGFloat, widest: CGFloat) -> [Int] {
  guard count > 1 else { return [0] }
  let fit = max(2, Int(room / widest))
  if count <= fit { return Array(0..<count) }
  let last = count - 1
  let step = Int(ceil(Double(last) / Double(fit - 1)))
  var indices = Array(stride(from: 0, to: last, by: step))
  if let before = indices.last, before > 0, CGFloat(last - before) * room / CGFloat(last) < widest {
    indices.removeLast()
  }
  return indices + [last]
}

// Weighted harmonic tangents keep the curve between its samples, even across gaps.
private func smooth(_ points: [CGPoint]) -> CGMutablePath {
  let path = CGMutablePath()
  guard let first = points.first else { return path }
  path.move(to: first)
  let dx = zip(points, points.dropFirst()).map { max(0.0001, $1.x - $0.x) }
  let slopes = dx.indices.map { (points[$0 + 1].y - points[$0].y) / dx[$0] }
  func tangent(_ i: Int) -> CGFloat {
    if i == 0 { return slopes[0] }
    if i == slopes.count { return slopes[i - 1] }
    let a = slopes[i - 1], b = slopes[i]
    if a * b <= 0 { return 0 }
    let l = dx[i - 1], r = dx[i]
    return 3 * (l + r) / ((2 * r + l) / a + (r + 2 * l) / b)
  }
  for i in dx.indices {
    let a = points[i], b = points[i + 1], h = dx[i] / 3
    path.addCurve(to: b, control1: CGPoint(x: a.x + h, y: a.y + tangent(i) * h),
      control2: CGPoint(x: b.x - h, y: b.y - tangent(i + 1) * h))
  }
  return path
}

private func curve(_ points: [CGPoint], baseline: CGFloat?, index: Int, spark: Bool = false) -> (CGContext) -> Void {
  let path = smooth(points)
  let first = points[0], end = points[points.count - 1]
  let area = path.mutableCopy()!
  if let baseline {
    area.addLine(to: CGPoint(x: end.x, y: baseline))
    area.addLine(to: CGPoint(x: first.x, y: baseline))
    area.closeSubpath()
  }
  return { c in
    c.saveGState()
    if baseline != nil {
      c.setFillColor(ink(0.055).cgColor)
      c.addPath(area)
      c.fillPath()
    }
    let color = ink([1, 0.5, 0.8, 0.55][index])
    c.setStrokeColor(color.cgColor)
    c.setLineCap(.round)
    c.setLineJoin(.round)
    c.setLineWidth(spark ? 1.5 : 2)
    if index >= 2 { c.setLineDash(phase: 0, lengths: index == 2 ? [5, 4] : [1, 3]) }
    c.addPath(path)
    c.strokePath()
    if baseline != nil || points.count == 1 {
      let r: CGFloat = spark ? 2.5 : 3.5
      c.setFillColor(color.cgColor)
      c.fillEllipse(in: CGRect(x: end.x - r, y: end.y - r, width: 2 * r, height: 2 * r))
    }
    c.restoreGState()
  }
}

final class ChartSpark: UIView {
  private var paint: ((CGContext) -> Void)?
  init(values: [Double], frame: CGRect) {
    super.init(frame: frame)
    isOpaque = false
    isUserInteractionEnabled = false
    guard values.count > 1, frame.width > 6, frame.height > 6 else { return }
    let divisor = values.map(abs).max() ?? 0
    let ns = values.map { $0 / (divisor == 0 ? 1 : divisor) }
    let low = ns.min()!, span = ns.max()! - low
    let points = ns.enumerated().map { i, n in
      CGPoint(x: 2 + CGFloat(i) / CGFloat(ns.count - 1) * (frame.width - 6),
        y: 3 + (1 - fraction((n - low) / (span == 0 ? 1 : span))) * (frame.height - 6))
    }
    paint = curve(points, baseline: frame.height, index: 0, spark: true)
  }
  required init?(coder: NSCoder) { fatalError() }
  override func draw(_ rect: CGRect) { if let c = UIGraphicsGetCurrentContext() { paint?(c) } }
}

struct ChartPick {
  let x: CGFloat
  let name: String
  let rows: [(String, Double, CGFloat)]
}

extension ChartPlan {
  func plot(_ spec: VisualSpec, hidden: Set<Int> = []) {
    let columns = spec.type == "columns", multi = spec.type == "lines"
    let items = Array(spec.chartPairs.prefix(columns ? 24 : 60))
    var labels = items.map { $0.0 }
    var series: [(String, [Double?])] = [(spec.title.isEmpty ? "Value" : spec.title, items.map { $0.1 })]
    if multi {
      labels = spec.cols.prefix(60).map(\.words)
      series = spec.series.prefix(4).compactMap { item in
        guard case .array(let ns) = item[1] else { return nil }
        return (item[0].words, ns.prefix(60).map(\.number))
      }
      for i in series.indices where series[i].0.isEmpty { series[i].0 = "Series \(i + 1)" }
    }
    let count = max(labels.count, series.map { $0.1.count }.max() ?? 0)
    guard count > 0, series.contains(where: { $0.1.contains(where: { $0 != nil }) }) else { return }
    while labels.count < count { labels.append(String(labels.count + 1)) }
    let unit = spec.unit
    let better = spec["better"].words.lowercased()
    if spec.type == "line", let first = items.first, let last = items.last,
      count == 1 || better == "lower" || better == "higher" {
      let (delta, color) = change(first.1, last.1, better)
      let value = chartNumber(last.1, unit)
      let len = width(value, style.title2)
      if !stacked && len + width(delta, digits) + 16 <= w {
        label(value, 0, y, len, style.title2)
        if delta != "same" { label(delta, len + 10, y + 4, w - len - 10, digits, color) }
        y += ceil(style.title2.lineHeight) + 2
      } else {
        y += wrap(value, 0, y, w, style.title2)
        if delta != "same" { y += wrap(delta, 0, y, w, digits, color) }
      }
      y += wrap(count == 1 ? first.0 : "since " + first.0, 0, y, w, style.footnote, .secondaryLabel)
      if count == 1 { return }
      y += 6
    }
    if stacked {
      for i in 0..<count {
        if i > 0 { y += 12 }
        y += wrap(labels[i], 0, y, w, style.subheadlineSemibold)
        for (name, values) in series where i < values.count {
          if let v = values[i] {
            y += wrap((multi ? name + "  " : "") + chartNumber(v, unit), 0, y, w, digits, .secondaryLabel)
          }
        }
      }
      return
    }
    source = spec
    if multi {
      var x: CGFloat = 0
      for (i, s) in series.enumerated() {
        let span = min(w, max(60, width(s.0, font) + 42))
        if x + span > w { y += 44; x = 0 }
        keys.append((CGRect(x: x, y: y, width: span, height: 44), s.0))
        let left = x, mid = y + 22
        let off = hidden.contains(i)
        marks.append { c in
          c.saveGState()
          c.setStrokeColor(ink(off ? 0.12 : [1, 0.5, 0.8, 0.55][i]).cgColor)
          c.setLineWidth(2)
          if i >= 2 { c.setLineDash(phase: 0, lengths: i == 2 ? [5, 3] : [1, 2]) }
          c.move(to: CGPoint(x: left, y: mid))
          c.addLine(to: CGPoint(x: left + 18, y: mid))
          c.strokePath()
          c.restoreGState()
        }
        label(s.0, x + 24, mid - h / 2, span - 30, font, off ? .tertiaryLabel : .label)
        x += span
      }
      y += 44
    }
    let visible = series.indices.filter { !hidden.contains($0) }
    let all = visible.flatMap { series[$0].1.compactMap { $0 } }
    // Normalize only extreme magnitudes, where even high - low could overflow.
    let magnitude = all.map(abs).max() ?? 0
    let divisor = magnitude > 1e280 || (magnitude > 0 && magnitude < 1e-280) ? magnitude : 1
    var low = (all.min() ?? 0) / divisor, high = (all.max() ?? 1) / divisor
    if columns { low = min(0, low); high = max(0, high) }
    else if low >= 0 && low <= (high - low) * 1.5 { low = 0 }
    let grid = ticks(low, high)
    low = grid.first!
    high = grid.last!
    let names = grid.map { chartNumber($0 * divisor, unit, axis: true) }
    let left = min(w * 0.4, (names.map { width($0, small) }.max() ?? 0) + 12)
    let room = w - left - 8, band = room / CGFloat(count)
    let top = y + (columns ? ceil(small.lineHeight) + 8 : 10)
    // Toggling a series must leave the transcript row at its measured height.
    let height = max(140, 5 * (small.lineHeight + 8))
    plotFrame = CGRect(x: left, y: top, width: room, height: height)
    func at(_ i: Int) -> CGFloat {
      columns ? left + band * (CGFloat(i) + 0.5) : left + room * CGFloat(i) / CGFloat(max(1, count - 1))
    }
    func level(_ n: Double) -> CGFloat { top + height * (1 - fraction((n - low) / (high - low))) }
    for (i, v) in grid.enumerated() {
      let yy = level(v)
      box(left, yy, room, 1 / scale, ink(v == 0 ? 0.36 : 0.16), 0)
      label(names[i], 0, yy - small.lineHeight / 2, left - 9, small, .secondaryLabel, .right)
    }
    let baseline = level(0)
    if columns {
      let bar = min(40, band * 0.62)
      let values = items.map { chartNumber($0.1, unit, axis: true) }
      let show = count <= 14 && band >= 30 && values.allSatisfy { width($0, small) + 4 <= band }
      for (i, item) in items.enumerated() {
        let v = level(item.1 / divisor)
        let rect = CGRect(x: at(i) - bar / 2, y: min(v, baseline), width: bar, height: max(1.5, abs(baseline - v)))
        let positive = item.1 >= 0
        marks.append { _ in
          ink(0.88).setFill()
          UIBezierPath(roundedRect: rect, byRoundingCorners: positive ? [.topLeft, .topRight] : [.bottomLeft, .bottomRight],
            cornerRadii: CGSize(width: 4, height: 4)).fill()
        }
        if show {
          label(values[i], at(i) - band / 2, positive ? v - small.lineHeight - 5 : v + 4,
            band, small, .secondaryLabel, .center)
        }
      }
    } else {
      for j in visible {
        var points: [CGPoint] = []
        for (i, value) in series[j].1.enumerated() {
          if let value { points.append(CGPoint(x: at(i), y: level(value / divisor))) }
        }
        if !points.isEmpty { marks.append(curve(points, baseline: series.count == 1 ? baseline : nil, index: j)) }
      }
    }
    for i in 0..<count {
      var rows: [(String, Double, CGFloat)] = []
      for j in visible {
        let (name, ns) = series[j]
        if i < ns.count, let n = ns[i] { rows.append((multi ? name : "", n, level(n / divisor))) }
      }
      picks.append(ChartPick(x: at(i), name: labels[i], rows: rows))
    }
    y = top + height + (columns && low < 0 ? ceil(small.lineHeight) + 12 : 10)
    let widest = max(24, labels.map { width($0, small) }.max() ?? 0) + 14
    let shown = spaced(count, room: room, widest: widest)
    for (j, i) in shown.enumerated() {
      let a = j == 0 ? 0 : (at(shown[j - 1]) + at(i)) / 2 + 3
      let b = j == shown.count - 1 ? w : (at(shown[j + 1]) + at(i)) / 2 - 3
      let span = min(b - a, width(labels[i], small) + 2)
      label(labels[i], min(b - span, max(a, at(i) - span / 2)), y, span, small, .secondaryLabel, .center)
    }
    y += ceil(small.lineHeight) + 2
  }
}

/// Observe the touch without claiming the scroll view's pan or the navigation edge.
private final class ChartTouch: UIGestureRecognizer {
  private var origin = CGPoint.zero
  override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
  override func canBePrevented(by other: UIGestureRecognizer) -> Bool { false }
  override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let touch = touches.first, state == .possible, touch.location(in: nil).x > 28 else {
      state = state == .possible ? .failed : .cancelled
      return
    }
    origin = touch.location(in: nil)
    state = .began
  }
  override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
    guard let p = touches.first?.location(in: nil) else { return }
    let dy = abs(p.y - origin.y)
    state = dy > 9 && dy > abs(p.x - origin.x) ? .cancelled : .changed
  }
  override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) { state = .ended }
  override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) { state = .cancelled }
}

final class ChartView: UIView {
  private var plan: ChartPlan
  private let state: VisualState
  private var excludedSeries: Set<Int> = []
  private var selected: Int?
  private var task: Task<Void, Never>?
  private lazy var tick = UISelectionFeedbackGenerator()

  init(_ plan: ChartPlan, state: VisualState) {
    self.plan = plan
    self.state = state
    super.init(frame: CGRect(origin: .zero, size: plan.size))
    isOpaque = false
    isUserInteractionEnabled = !plan.picks.isEmpty || !plan.slices.isEmpty
    if isUserInteractionEnabled {
      let touch = ChartTouch(target: self, action: #selector(track(_:)))
      touch.cancelsTouchesInView = false
      addGestureRecognizer(touch)
    }
    for (i, key) in plan.keys.enumerated() {
      let button = UIButton(frame: key.0)
      button.accessibilityLabel = key.1
      button.isSelected = state.values[i] != "off"
      if !button.isSelected { excludedSeries.insert(i) }
      button.addAction(UIAction { [weak self, weak button] _ in
        guard let self, let button else { return }
        button.isSelected.toggle()
        if button.isSelected { excludedSeries.remove(i); state.values[i] = nil }
        else { excludedSeries.insert(i); state.values[i] = "off" }
        refresh()
      }, for: .touchUpInside)
      addSubview(button)
    }
    if !excludedSeries.isEmpty { refresh() }
    registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) {
      (view: ChartView, _: UITraitCollection) in view.setNeedsDisplay()
    }
  }

  required init?(coder: NSCoder) { fatalError() }

  private func refresh() {
    guard let spec = plan.source else { return }
    task?.cancel()
    let old = plan, excluded = excludedSeries
    task = Task { [weak self] in
      let updated = await Task.detached {
        let p = ChartPlan(old.w, old.style, old.scale)
        p.plot(spec, hidden: excluded)
        return p
      }.value
      guard !Task.isCancelled, let self else { return }
      plan = updated
      selected = nil
      setNeedsDisplay()
    }
  }

  @objc private func track(_ gesture: ChartTouch) {
    let p = gesture.location(in: self)
    if !plan.slices.isEmpty {
      var index: Int?
      if gesture.state == .began || gesture.state == .changed {
        let dx = p.x - plan.dial.midX, dy = p.y - plan.dial.midY
        if plan.dial.contains(p), hypot(dx, dy) > plan.dial.width / 4 {
          let angle = atan2(dx, -dy) / (2 * .pi)
          index = plan.slices.firstIndex { $0.end >= (angle < 0 ? angle + 1 : angle) }
        } else { index = plan.slices.firstIndex { $0.row.contains(p) } }
      }
      if index != selected { selected = index; setNeedsDisplay() }
      return
    }
    guard gesture.state == .began || gesture.state == .changed,
      p.y >= plan.plotFrame.minY - 8, p.y <= plan.plotFrame.maxY + 28 else {
      if selected != nil { selected = nil; setNeedsDisplay() }
      return
    }
    let samples = plan.picks
    let index = samples.indices.min { abs(samples[$0].x - p.x) < abs(samples[$1].x - p.x) }
    guard index != selected else { return }
    selected = index
    if !UIAccessibility.isReduceMotionEnabled { tick.selectionChanged() }
    setNeedsDisplay()
  }

  override func draw(_ rect: CGRect) {
    guard let c = UIGraphicsGetCurrentContext() else { return }
    for mark in plan.marks { mark(c) }
    guard let selected else { return }
    if plan.slices.indices.contains(selected) {
      let slice = plan.slices[selected]
      let d = plan.dial.insetBy(dx: 21, dy: 21)
      UIColor.systemBackground.setFill()
      c.fillEllipse(in: d)
      let panel = ChartPlan(d.width, plan.style, plan.scale)
      panel.label(slice.share, d.minX + 8, d.midY - plan.style.title3.lineHeight, d.width - 16, plan.style.title3, .label, .center)
      panel.label(slice.name, d.minX + 10, d.midY + 2, d.width - 20, plan.small, .secondaryLabel, .center)
      for mark in panel.marks { mark(c) }
      return
    }
    guard plan.picks.indices.contains(selected) else { return }
    let sample = plan.picks[selected], plot = plan.plotFrame
    ink(0.35).setFill()
    c.fill(CGRect(x: sample.x - 0.5, y: plot.minY, width: 1, height: plot.height))
    let f = plan.style.footnote.monospacedDigits
    let line = ceil(f.lineHeight) + 3
    let values = sample.rows.map { chartNumber($0.1, plan.source?.unit ?? "") }
    let nums = values.map { plan.width($0, f) }.max() ?? 0
    let names = sample.rows.map { plan.width($0.0, f) }.max() ?? 0
    let span = min(bounds.width, max(80, plan.width(sample.name, f) + 20, nums + names + 30))
    let x = min(bounds.width - span, max(0, sample.x + span + 12 <= bounds.width ? sample.x + 12 : sample.x - span - 12))
    let top = plot.minY
    let panel = ChartPlan(span, plan.style, plan.scale)
    panel.box(x, top, span, 14 + line * CGFloat(values.count + 1), .label, 10)
    panel.label(sample.name, x + 10, top + 7, span - 20, f, .systemBackground)
    for (i, row) in sample.rows.enumerated() {
      UIColor.systemBackground.setFill()
      c.fillEllipse(in: CGRect(x: sample.x - 5, y: row.2 - 5, width: 10, height: 10))
      UIColor.label.setFill()
      c.fillEllipse(in: CGRect(x: sample.x - 3.5, y: row.2 - 3.5, width: 7, height: 7))
      let y = top + 7 + CGFloat(i + 1) * line
      panel.label(row.0, x + 10, y, span - nums - 30, f, .systemBackground)
      panel.label(values[i], x + 10, y, span - 20, f, .systemBackground, .right)
    }
    for mark in panel.marks { mark(c) }
  }
}
