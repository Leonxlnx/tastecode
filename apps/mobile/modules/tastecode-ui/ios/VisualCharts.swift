import UIKit

enum VisualCharts {
  static func body(_ spec: VisualSpec, width: CGFloat, style: TranscriptStyle, scale: CGFloat) -> (any VisualBody)? {
    let chart = ChartPlan(width, style, scale)
    switch spec.type {
    case "line", "lines", "columns": chart.plot(spec)
    case "share", "donut", "ring", "gauge": chart.dials(spec)
    case "bars", "progress", "range", "scores", "delta", "funnel": chart.rows(spec)
    case "heat": chart.heat(spec)
    case "calendar": chart.calendar(spec)
    case "matrix": chart.matrix(spec)
    case "sequence": chart.sequence(spec)
    case "flow", "layers": chart.nodes(spec)
    default: return nil
    }
    if chart.marks.isEmpty { return nil }
    return chart
  }

  @MainActor static func spark(_ values: [Double], frame: CGRect) -> UIView {
    ChartSpark(values: Array(values.filter(\.isFinite).suffix(40)), frame: frame)
  }
}

extension VisualSpec {
  var chartPairs: [(String, Double)] {
    items.compactMap { item in item[1].number.map { (item[0].words, $0) } }
  }

  func limit(_ key: String, _ fallback: Double) -> Double {
    guard let n = self[key].number, n != 0 else { return fallback }
    return n
  }
}

// Match visualWords and visualChart. The axis has a different compact threshold.
func chartNumber(_ n: Double, _ unit: String = "", axis: Bool = false) -> String {
  let big = abs(n) >= (axis ? 1000 : 10000)
  let value: String
  if abs(n) >= 1e15 {
    value = n.formatted(.number.notation(.scientific).precision(.fractionLength(0...2)))
  } else if big {
    value = n.formatted(.number.notation(.compactName).precision(.fractionLength(0...1)).rounded(rule: .toNearestOrAwayFromZero))
  } else {
    value = n.formatted(.number.precision(.fractionLength(0...2)).rounded(rule: .toNearestOrAwayFromZero))
  }
  guard !unit.isEmpty else { return value }
  let short = unit.utf16.count <= 3
  if axis { return short && !unit.contains(where: \.isWhitespace) ? value + unit : value }
  let glued = "%abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZµ".contains(unit.first!)
  return value + (short && !big && glued ? "" : " ") + unit
}

func fraction(_ n: Double) -> CGFloat { CGFloat(min(1, max(0, n))) }
func percent(_ n: Double) -> String { chartNumber(floor(n * 100 + 0.5)) + "%" }

func change(_ a: Double, _ b: Double, _ better: String) -> (String, UIColor) {
  let delta = a == 0 ? 0 : floor((b - a) / abs(a) * 100 + 0.5)
  guard delta != 0 else { return (a == b ? "same" : "", .secondaryLabel) }
  let up = delta > 0
  let good = UIColor { traits in
    traits.userInterfaceStyle == .dark ? .systemGreen : UIColor(red: 0.02, green: 0.45, blue: 0.22, alpha: 1)
  }
  let bad = UIColor { traits in
    traits.userInterfaceStyle == .dark ? .systemRed : UIColor(red: 0.77, green: 0.12, blue: 0.12, alpha: 1)
  }
  let color: UIColor
  switch better.lowercased() {
  case "higher": color = up ? good : bad
  case "lower": color = up ? bad : good
  default: color = .secondaryLabel
  }
  return ((up ? "↑ " : "↓ ") + chartNumber(abs(delta)) + "%", color)
}

func ink(_ alpha: CGFloat) -> UIColor { UIColor.label.withAlphaComponent(alpha) }
func shade(_ i: Int) -> CGFloat { [1, 0.62, 0.4, 0.24, 0.14, 0.08][i % 6] }

/// Built once on the layout queue. After publication only the drawing closures run.
final class ChartPlan: VisualBody, @unchecked Sendable {
  let w: CGFloat
  let style: TranscriptStyle
  let scale: CGFloat
  let digits: UIFont
  var small: UIFont { style.caption }
  var font: UIFont { style.subheadline }
  var stacked: Bool { font.pointSize > 21 || w < 220 }
  var h: CGFloat { ceil(max(font.lineHeight, digits.lineHeight)) + 2 }
  var y: CGFloat = 0
  var size: CGSize { CGSize(width: w, height: ceil(y)) }
  var more = ""
  var marks: [(CGContext) -> Void] = []
  var picks: [ChartPick] = []
  var plotFrame = CGRect.zero
  var slices: [(end: CGFloat, name: String, share: String, row: CGRect)] = []
  var dial = CGRect.zero
  var keys: [(CGRect, String)] = []
  var source: VisualSpec?

  init(_ width: CGFloat, _ style: TranscriptStyle, _ scale: CGFloat) {
    w = max(1, width)
    self.style = style
    self.scale = scale
    digits = style.subheadline.monospacedDigits
  }

  @MainActor func makeView(_ context: VisualContext) -> UIView {
    // At accessibility sizes a long series can exceed the GPU texture limit.
    guard size.height > 1800, picks.isEmpty, slices.isEmpty else { return ChartView(self, state: context.state) }
    let container = UIView(frame: CGRect(origin: .zero, size: size))
    container.isUserInteractionEnabled = false
    for top in stride(from: CGFloat.zero, to: size.height, by: 1400) {
      let strip = ChartStrip(frame: CGRect(x: 0, y: top, width: w, height: min(1400, size.height - top)))
      strip.isOpaque = false
      strip.plan = self
      container.addSubview(strip)
    }
    return container
  }

  func width(_ s: String, _ f: UIFont) -> CGFloat {
    ceil((s as NSString).size(withAttributes: [.font: f]).width) + 1
  }

  func label(_ text: String, _ x: CGFloat, _ top: CGFloat, _ room: CGFloat, _ f: UIFont,
    _ color: UIColor = .label, _ alignment: NSTextAlignment = .left) {
    guard room > 0, !text.isEmpty else { return }
    let rect = CGRect(x: x, y: top, width: room, height: ceil(f.lineHeight) + 2)
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineBreakMode = .byTruncatingMiddle
    paragraph.alignment = alignment
    let string = NSAttributedString(string: text.components(separatedBy: .newlines).joined(separator: " "),
      attributes: [.font: f, .foregroundColor: color, .paragraphStyle: paragraph])
    marks.append { c in
      guard rect.intersects(c.boundingBoxOfClipPath) else { return }
      string.draw(with: rect, options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
    }
  }

  @discardableResult func wrap(_ text: String, _ x: CGFloat, _ top: CGFloat, _ room: CGFloat, _ f: UIFont,
    _ color: UIColor = .label, _ alignment: NSTextAlignment = .left, boldSuffix: String = "") -> CGFloat {
    guard !text.isEmpty, room > 0 else { return 0 }
    let p = NSMutableParagraphStyle()
    p.alignment = alignment
    let string = NSMutableAttributedString(string: text, attributes: [.font: f, .foregroundColor: color, .paragraphStyle: p])
    if !boldSuffix.isEmpty {
      string.append(NSAttributedString(string: boldSuffix, attributes: [
        .font: style.subheadlineSemibold.monospacedDigits, .foregroundColor: color, .paragraphStyle: p]))
    }
    let height = ceil(InlineText.measure(string, width: room, scale: scale).height) + 1
    let rect = CGRect(x: x, y: top, width: room, height: height)
    marks.append { c in
      guard rect.intersects(c.boundingBoxOfClipPath) else { return }
      string.draw(with: rect, options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
    }
    return height
  }

  func pair(_ name: String, _ value: String, inset: CGFloat = 0, color: UIColor = .label) {
    let room = w - 2 * inset
    let n = width(value, digits)
    if stacked || n > room * 0.57 || width(name, font) > room - n - 8 {
      y += wrap(name, inset, y, room, font, .secondaryLabel)
      y += wrap(value, inset, y, room, digits, color)
    } else {
      label(name, inset, y, room - n - 8, font)
      label(value, w - inset - n, y, n, digits, color, .right)
      y += h
    }
  }

  func box(_ x: CGFloat, _ top: CGFloat, _ width: CGFloat, _ height: CGFloat, _ color: UIColor, _ radius: CGFloat = 4) {
    guard width > 0, height > 0 else { return }
    let r = min(radius, width / 2, height / 2)
    let path = CGPath(roundedRect: CGRect(x: x, y: top, width: width, height: height),
      cornerWidth: r, cornerHeight: r, transform: nil)
    marks.append { c in c.setFillColor(color.cgColor); c.addPath(path); c.fillPath() }
  }

  func rows(_ spec: VisualSpec) {
    let kind = spec.type
    let pairs = spec.chartPairs
    let cap = ["bars": 16, "scores": 10, "funnel": 8][kind] ?? 12
    let count = kind == "bars" ? pairs.count : spec.items.count
    if count > cap && ["bars", "delta", "progress"].contains(kind) { more = "\(count - cap) more not shown" }
    let data = ["bars", "funnel"].contains(kind)
      ? pairs.prefix(cap).map { VisualValue.array([.string($0.0), .number($0.1)]) }
      : Array(spec.items.prefix(cap))
    let maxValue = data.map { kind == "bars" ? abs($0[1].number ?? 0) : ($0[1].number ?? 0) }.max() ?? 0
    let top = maxValue > 0 ? maxValue : 1
    let ends = data.flatMap { [$0[1].number, $0[2].number].compactMap { $0 } }
    let low = min(0, ends.min() ?? 0), high = max(1, ends.max() ?? 1)
    let first = pairs.first?.1 ?? 0
    for (i, item) in data.enumerated() {
      let name = item.cells.first?.words ?? ""
      let a = item[1].number ?? 0, b = item[2].number ?? 0
      if ["delta", "range"].contains(kind) && (item[1].number == nil || item[2].number == nil) { continue }
      if y > 0 { y += kind == "bars" || kind == "funnel" ? 5 : 14 }
      switch kind {
      case "bars":
        let start = y
        y += 7
        pair(name, chartNumber(a, spec.unit), inset: 10)
        y += 7
        box(0, start, max(2, w * fraction(abs(a) / top)), y - start, ink(a < 0 ? 0.045 : a == top ? 0.115 : 0.07), 7)
        if a < 0 { box(0, start + 3, 2, y - start - 6, ink(0.25)) }
      case "progress":
        let total = b == 0 ? 100 : b
        let ratio = fraction(a / total)
        pair(name, item.array.count < 3 ? percent(ratio) : "\(chartNumber(a)) of \(chartNumber(total))")
        y += 5
        box(0, y, w, 7, ink(0.08))
        box(0, y, ratio * w, 7, ink(ratio == 1 ? 1 : 0.75))
        y += 7
      case "range":
        pair(name, chartNumber(min(a, b)) + "–" + chartNumber(max(a, b), spec.unit))
        y += 5
        box(0, y, w, 8, ink(0.08))
        let divisor = max(high, abs(low))
        func at(_ n: Double) -> CGFloat { fraction((n / divisor - low / divisor) / (high / divisor - low / divisor)) * w }
        box(min(w - 2, at(min(a, b))), y, max(2, abs(at(b) - at(a))), 8, ink(0.85))
        y += 8
      case "scores":
        let out = spec.limit("max", 10)
        let count = Int(min(10, max(0, out)))
        let on = Int((fraction(a / out) * CGFloat(count)).rounded())
        let value = chartNumber(a)
        let len = width(value, digits)
        let space = CGFloat(count) * 9
        if stacked || len + space > w * 0.68 {
          pair(name, value)
          y += 4
          for j in 0..<count { box(CGFloat(j) * 9, y, 6, 14, ink(j < on ? 1 : 0.09)) }
          y += 16
        } else {
          label(name, 0, y, w - len - space - 24, style.subheadlineSemibold)
          for j in 0..<count { box(w - len - 10 - space + CGFloat(j) * 9, y + (h - 14) / 2, 6, 14, ink(j < on ? 1 : 0.09)) }
          label(value, w - len, y, len, digits, .label, .right)
          y += h
        }
        y += wrap(item[2].words, 0, y, w, style.footnote, .secondaryLabel)
      case "delta":
        let unit: String
        if case .string(let custom) = item[3] { unit = custom } else { unit = spec.unit }
        let (delta, color) = change(a, b, spec["better"].words)
        pair(name, delta, color: color)
        y += wrap(chartNumber(a, unit) + "  →  ", 0, y, w, digits, boldSuffix: chartNumber(b, unit))
        let peak = max(abs(a), abs(b))
        y += 5
        if peak > 0 {
          box(0, y, w * fraction(abs(a) / peak), 4, ink(0.22))
          box(0, y + 6, w * fraction(abs(b) / peak), 4, ink(0.9))
          y += 10
        }
      default:
        let ratio = i > 0 && first > 0 ? percent(a / first) : ""
        let value = chartNumber(a, spec.unit)
        let span = max(0.08, fraction(a / top))
        let band = w * 0.42
        let end = width(ratio, digits)
        if stacked || width(value, digits) > band - 8 || end > w * 0.26 {
          pair(name, value + (ratio.isEmpty ? "" : " · " + ratio))
          box(w * (1 - span) / 2, y + 3, w * span, 9, ink(0.65))
          y += 12
        } else {
          let strong = i < 2 && width(value, digits) + 10 <= band * span
          let opacity = strong ? (i == 0 ? 0.92 : 0.72) : max(0.12, 0.55 * shade(i))
          box(band * (1 - span) / 2, y, band * span, h + 12, ink(opacity), 6)
          label(value, 0, y + 6, band, digits, strong ? .systemBackground : .label, .center)
          label(name, band + 12, y + 6, w - band - end - 20, font)
          label(ratio, w - end, y + 6, end, digits, .secondaryLabel, .right)
          y += h + 12
        }
      }
    }
  }
}

private final class ChartStrip: UIView {
  var plan: ChartPlan?
  override func draw(_ rect: CGRect) {
    guard let plan, let c = UIGraphicsGetCurrentContext() else { return }
    c.translateBy(x: 0, y: -frame.minY)
    for mark in plan.marks { mark(c) }
  }
}
