import UIKit

extension ChartPlan {
  private func arc(_ x: CGFloat, _ cy: CGFloat, _ radius: CGFloat, _ weight: CGFloat,
    _ start: CGFloat, _ length: CGFloat, _ color: UIColor, rounded: Bool = true) {
    guard length > 0 else { return }
    marks.append { c in
      c.saveGState()
      c.setStrokeColor(color.cgColor)
      c.setLineWidth(weight)
      c.setLineCap(rounded ? .round : .butt)
      c.addArc(center: CGPoint(x: x, y: cy), radius: radius, startAngle: start,
        endAngle: start + length, clockwise: false)
      c.strokePath()
      c.restoreGState()
    }
  }

  func dials(_ spec: VisualSpec) {
    let turn = CGFloat.pi * 2
    if spec.type == "gauge" {
      let value = spec["value"].number ?? 0
      let limit = spec.limit("max", 100)
      let r = min(85, w * 0.4)
      arc(w / 2, r + 6, r, 10, .pi, .pi, ink(0.09))
      arc(w / 2, r + 6, r, 10, .pi, .pi * fraction(value / limit), .label)
      let number = chartNumber(value, spec.unit)
      y = !stacked && width(number, style.title2) < r * 1.5 ? r - style.title2.lineHeight : r + 14
      y += wrap(number, 0, y, w, style.title2, .label, .center)
      y = max(y, r + 15)
      var label = spec["label"].words
      if spec["max"].number != nil { label += (label.isEmpty ? "" : " · ") + "of " + chartNumber(limit, spec.unit) }
      y += wrap(label, 0, y, w, font, .secondaryLabel, .center)
      return
    }
    let ring = spec.type == "ring"
    let items = Array(spec.chartPairs.filter { ring || $0.1 > 0 }.prefix(6))
    guard !items.isEmpty else { return }
    if ring {
      let cols = min(items.count, max(1, Int(w / max(90, width("100%", digits) + 32))))
      let slot = w / CGFloat(cols)
      for start in stride(from: 0, to: items.count, by: cols) {
        let top = y
        for i in start..<min(items.count, start + cols) {
          let x = (CGFloat(i - start) + 0.5) * slot
          let ratio = fraction(items[i].1 / 100)
          let r = min(slot / 2 - 6, max(32, width("100%", digits) / 2 + 9))
          arc(x, top + r + 5, r, 7, -.pi / 2, turn, ink(0.09))
          arc(x, top + r + 5, r, 7, -.pi / 2, turn * ratio, .label)
          label(percent(ratio), x - r, top + r + 5 - h / 2, 2 * r, digits, .label, .center)
          let bottom = top + 2 * r + 17
          y = max(y, bottom + wrap(items[i].0, x - slot / 2 + 3, bottom, slot - 6, font, .secondaryLabel, .center))
        }
        y += 12
      }
      y -= 12
      return
    }
    let peak = items.map { $0.1 }.max()!
    let total = items.reduce(0.0) { $0 + $1.1 / peak }
    let donut = spec.type == "donut"
    var start: CGFloat = 0
    let r = min(65, w * 0.38)
    for (i, item) in items.enumerated() {
      let ratio = fraction((item.1 / peak) / total)
      if donut {
        let gap = items.count > 1 ? min(0.012, ratio * 0.1) : 0
        arc(w / 2, r + 11, r, 19, start * turn - .pi / 2, turn * (ratio - gap), ink(shade(i)), rounded: false)
      } else {
        box(w * start, 0, max(0.5, w * ratio - 2), 14, ink(shade(i)), 3)
      }
      start += ratio
    }
    y = 28
    if donut {
      dial = CGRect(x: w / 2 - r - 11, y: 0, width: 2 * r + 22, height: 2 * r + 22)
      let value = chartNumber(total * peak, spec.unit)
      let title = spec["label"].words.isEmpty ? "Total" : spec["label"].words
      let room = r * 1.48
      y = r * 2 + 32
      if !stacked && width(value, style.title3) <= room && width(title, small) <= room {
        label(value, (w - room) / 2, r + 10 - style.title3.lineHeight, room, style.title3, .label, .center)
        label(title, (w - room) / 2, r + 13, room, small, .secondaryLabel, .center)
      } else {
        pair(title, value)
        y += 10
      }
    }
    for (i, item) in items.enumerated() {
      if i > 0 { y += 9 }
      box(0, y + h / 2 - 5, 10, 10, ink(shade(i)), 3)
      let value = !donut && spec.unit.isEmpty ? percent((item.1 / peak) / total) : chartNumber(item.1, spec.unit)
      let top = y
      pair(item.0, value, inset: 18)
      if donut && !stacked {
        let part = (item.1 / peak) / total
        let end = (slices.last?.end ?? 0) + fraction(part)
        slices.append((end, item.0, percent(part), CGRect(x: 0, y: top - 4, width: w, height: y - top + 8)))
      }
    }
  }

  func heat(_ spec: VisualSpec) {
    let values = Array(spec.items.compactMap(\.number).prefix(371))
    guard !values.isEmpty else { return }
    let cols = Int(min(53, max(1, (spec["cols"].number ?? 7).rounded())))
    let peak = max(0, values.max() ?? 0)
    let step = min(23, w / CGFloat(cols))
    let dim = step - min(3, step * 0.2)
    let shades: [CGFloat] = [0.05, 0.18, 0.38, 0.64, 0.92]
    for (i, value) in values.enumerated() {
      let level = value <= 0 ? 0 : Int(ceil(fraction(value / peak) * 4))
      box(CGFloat(i % cols) * step, CGFloat(i / cols) * step, dim, dim, ink(shades[level]), min(4, dim / 4))
    }
    y = CGFloat((values.count + cols - 1) / cols) * step + 7
    let len = width("Less", small) + 7
    label("Less", 0, y, len, small, .secondaryLabel)
    for i in 0..<5 { box(len + CGFloat(i * 14), y + small.lineHeight / 2 - 5, 11, 11, ink(shades[i]), 3) }
    label("More", len + 74, y, w - len - 74, small, .secondaryLabel)
    y += ceil(small.lineHeight) + 2
  }

  func calendar(_ spec: VisualSpec) {
    let parts = spec["month"].words.split(separator: "-").compactMap { Int($0) }
    let cal = Calendar(identifier: .gregorian)
    var date = Date()
    if parts.count == 2, (1...9999).contains(parts[0]), (1...12).contains(parts[1]) {
      date = cal.date(from: DateComponents(year: parts[0], month: parts[1], day: 1)) ?? date
    }
    let first = (cal.component(.weekday, from: date) + 5) % 7
    let count = cal.range(of: .day, in: .month, for: date)?.count ?? 31
    var notes: [Int: String] = [:], days: [Int] = []
    for item in spec.items.prefix(31) {
      guard let n = item.cells.first?.number, let day = Int(exactly: n), (1...31).contains(day) else { continue }
      if notes[day] == nil { days.append(day) }
      notes[day] = item[1].words
    }
    y += wrap(date.formatted(.dateTime.month(.wide).year()), 0, y, w, style.subheadlineSemibold) + 10
    let span = min(58, w / 7)
    if width("30", digits) + 4 <= span {
      for (i, day) in ["M", "T", "W", "T", "F", "S", "S"].enumerated() {
        label(day, CGFloat(i) * span, y, span, small, .secondaryLabel, .center)
      }
      y += ceil(small.lineHeight) + 6
      let step = max(36, h + 8)
      for day in 1...count {
        let i = first + day - 1
        let x = CGFloat(i % 7) * span, top = y + CGFloat(i / 7) * step
        let on = notes[day] != nil
        let d = min(span, step) - 2
        if on { box(x + (span - d) / 2, top + (step - d) / 2, d, d, .label, d / 2) }
        label(String(day), x, top + (step - h) / 2, span, digits, on ? .systemBackground : .label, .center)
      }
      y += CGFloat((first + count + 6) / 7) * step
      days = days.filter { notes[$0] != "" }
    }
    for day in days {
      y += 6
      y += wrap("\(day)   " + (notes[day] ?? ""), 0, y, w, font)
    }
  }

  private func arrow(_ a: CGPoint, _ b: CGPoint, dashed: Bool = false) {
    let angle = atan2(b.y - a.y, b.x - a.x)
    marks.append { c in
      c.saveGState()
      c.setStrokeColor(UIColor.secondaryLabel.cgColor)
      c.setLineCap(.round)
      c.setLineWidth(1.35)
      if dashed { c.setLineDash(phase: 0, lengths: [4, 3]) }
      c.move(to: a)
      c.addLine(to: b)
      c.strokePath()
      c.setLineDash(phase: 0, lengths: [])
      for d in [-0.62, 0.62] as [CGFloat] {
        c.move(to: b)
        c.addLine(to: CGPoint(x: b.x - 6 * cos(angle + d), y: b.y - 6 * sin(angle + d)))
      }
      c.strokePath()
      c.restoreGState()
    }
  }

  func nodes(_ spec: VisualSpec) {
    let flow = spec.type == "flow"
    let items = spec.items.prefix(flow ? 10 : 8).map { ($0.cells.first?.words ?? "", $0[1].words) }
    let spans = items.map { max(width($0.0, style.subheadlineSemibold), width($0.1, style.footnote)) + 24 }
    let need = spans.reduce(0, +) + CGFloat(items.count - 1) * 28
    if flow && need <= w && !stacked {
      let height = h + 18 + (items.contains { !$0.1.isEmpty } ? ceil(style.footnote.lineHeight) + 3 : 0)
      var x = (w - need) / 2
      for (i, item) in items.enumerated() {
        let span = spans[i]
        box(x, 0, span, height, ink(0.06), 9)
        label(item.0, x, item.1.isEmpty ? (height - h) / 2 : 9, span, style.subheadlineSemibold, .label, .center)
        label(item.1, x, h + 10, span, style.footnote, .secondaryLabel, .center)
        x += span
        if i + 1 < items.count { arrow(CGPoint(x: x + 5, y: height / 2), CGPoint(x: x + 23, y: height / 2)) }
        x += 28
      }
      y = height
      return
    }
    let span = flow ? min(w, max(w * 0.6, spans.max() ?? 0)) : w
    let x = (w - span) / 2
    for (i, item) in items.enumerated() {
      if i > 0 {
        if flow { arrow(CGPoint(x: w / 2, y: y + 4), CGPoint(x: w / 2, y: y + 20)) }
        y += flow ? 24 : 4
      }
      let top = y
      y += 10
      let len = width(item.0, style.subheadlineSemibold)
      if !flow && !stacked && len + width(item.1, font) + 40 < w {
        label(item.0, 12, y, len, style.subheadlineSemibold)
        label(item.1, len + 22, y, w - len - 34, font, .secondaryLabel, .right)
        y += h
      } else {
        y += wrap(item.0, x + 12, y, span - 24, style.subheadlineSemibold, .label, flow ? .center : .left)
        y += wrap(item.1, x + 12, y, span - 24, style.footnote, .secondaryLabel, flow ? .center : .left)
      }
      y += 10
      box(x, top, span, y - top, ink(flow ? 0.06 : 0.045 + 0.1 * shade(i + 2)), 9)
    }
  }

  func sequence(_ spec: VisualSpec) {
    let actors = spec["actors"].array.prefix(5).map(\.words)
    guard !actors.isEmpty else { return }
    let slot = w / CGFloat(actors.count)
    func mid(_ i: Int) -> CGFloat { (CGFloat(i) + 0.5) * slot }
    if !stacked {
      for (i, actor) in actors.enumerated() {
        y = max(y, wrap(actor, mid(i) - slot / 2 + 3, 0, slot - 6, style.subheadlineSemibold, .label, .center))
      }
      y += 7
    }
    let start = y
    for item in spec.items.prefix(14) where !item.array.isEmpty {
      let a = mid(actors.firstIndex(of: item[0].words) ?? 0)
      let b = mid(actors.firstIndex(of: item[1].words) ?? 0)
      if stacked {
        y += wrap(item[0].words + " → " + item[1].words, 0, y, w, style.subheadlineSemibold)
        y += wrap(item[2].words, 0, y, w, font, .secondaryLabel) + 12
        continue
      }
      let len = min(w, max(abs(b - a), width(item[2].words, style.footnote) + 12))
      let x = min(w - len, max(0, (a + b - len) / 2))
      y += wrap(item[2].words, x, y, len, style.footnote, .label, .center) + 5
      if a == b {
        let d: CGFloat = a + 24 < w ? 22 : -22
        box(min(a, a + d), y, abs(d), 1, .secondaryLabel)
        box(a + d, y, 1, 11, .secondaryLabel)
        y += 11
        arrow(CGPoint(x: a + d, y: y), CGPoint(x: a, y: y))
      } else { arrow(CGPoint(x: a, y: y), CGPoint(x: b, y: y), dashed: b < a) }
      y += 13
    }
    if !stacked {
      for i in actors.indices { box(mid(i), start, 1 / scale, y - start, ink(0.2)) }
    }
  }

  func matrix(_ spec: VisualSpec) {
    let items = spec.items.prefix(12).filter { !$0.array.isEmpty }
    guard !items.isEmpty else { return }
    let axes = spec["axes"]
    let height = min(260, w * 0.64)
    let pts = items.map { item in
      CGPoint(x: 5 + fraction((item[1].number ?? 0) / 10) * (w - 10),
        y: 5 + (1 - fraction((item[2].number ?? 0) / 10)) * (height - 10))
    }
    if !stacked {
      box(0, 0, w, height, ink(0.035), 10)
      box(w / 2, 0, 1, height, ink(0.14))
      box(0, height / 2, w, 1, ink(0.14))
      for p in pts { box(p.x - 4, p.y - 4, 8, 8, .label) }
      y = height + 6
    }
    let xAxis = axes[0].words, yAxis = axes[1].words
    if stacked {
      y += wrap(xAxis, 0, y, w, font, .secondaryLabel)
      y += wrap(yAxis, 0, y, w, font, .secondaryLabel)
    } else if !xAxis.isEmpty || !yAxis.isEmpty {
      let left = wrap(xAxis.isEmpty ? "" : xAxis + " →", 0, y, w / 2 - 4, font, .secondaryLabel)
      let right = wrap(yAxis.isEmpty ? "" : "↑ " + yAxis, w / 2 + 4, y, w / 2 - 4, font, .secondaryLabel, .right)
      y += max(left, right)
    }
    var taken = pts.map { CGRect(x: $0.x - 7, y: $0.y - 7, width: 14, height: 14) }
    var labels: [CGRect] = []
    if !stacked {
      for (i, p) in pts.enumerated() {
        let len = width(items[i][0].words, style.footnote)
        let h = ceil(style.footnote.lineHeight) + 2
        let options = [p.x + 9, p.x - len - 9].map { CGRect(x: $0, y: min(height - h, max(0, p.y - h / 2)), width: len, height: h) }
        guard let rect = options.first(where: { r in r.minX >= 0 && r.maxX <= w && !taken.contains(where: { $0.intersects(r) }) }) else { break }
        labels.append(rect)
        taken.append(rect.insetBy(dx: -3, dy: -2))
      }
    }
    if labels.count == items.count {
      for (i, rect) in labels.enumerated() { label(items[i][0].words, rect.minX, rect.minY, rect.width, style.footnote) }
    } else {
      for item in items {
        y += 7
        pair(item[0].words, chartNumber(item[1].number ?? 0) + ", " + chartNumber(item[2].number ?? 0))
      }
    }
  }
}
