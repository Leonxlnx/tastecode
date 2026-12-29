import UIKit

extension CardPlan {
  func columns(_ spec: VisualSpec) {
    let board = spec.type == "board"
    let items = board ? spec.items.prefix(4).filter { !$0.array.isEmpty }
      : Array(spec.items.filter { !$0.array.isEmpty }.prefix(8))
    let count = stacked ? 1 : min(items.count, board ? (w > 560 ? 4 : 3) : (w > 600 ? 4 : 2))
    guard count > 0 else { return }
    let slot = (w + 12) / CGFloat(count)
    var bottom: CGFloat = 0
    for (i, item) in items.enumerated() {
      if i > 0 && i % count == 0 { y = bottom + 16 }
      let x = CGFloat(i % count) * slot
      let room = slot - 12
      let heading = item[0].words + (board ? "  \(min(20, item[1].array.count))" : "")
      var top = y + label(heading, x, y, room, small, .secondaryLabel) + 4
      if board {
        for card in item[1].array.prefix(8) {
          let start = top
          top += label(card.words, x + 8, top + 9, room - 16, font) + 18
          box(CGRect(x: x, y: start, width: room, height: top - start), .quaternarySystemFill, 9)
          top += 6
        }
      } else {
        let value: String
        if case .number(let n) = item[1] { value = chartNumber(n) }
        else { value = item[1].words.isEmpty ? "–" : item[1].words }
        top += label(value, x, top, room, style.title2)
        var note = item[2].words.trimmedCard
        let up = note.hasPrefix("+") || note.hasPrefix("↑")
        let down = note.hasPrefix("-") || note.hasPrefix("−") || note.hasPrefix("↓")
        let better = (item[4].words.isEmpty ? spec["better"].words : item[4].words).lowercased()
        var color = UIColor.secondaryLabel
        if up || down {
          note = (up ? "↑ " : "↓ ") + String(note.dropFirst()).trimmedCard
          if ["higher","lower"].contains(better) { color = (better == "higher") == up ? .systemGreen : .systemRed }
        }
        let trend = Array(item[3].array.compactMap(\.number).suffix(40))
        let inline = !stacked && trend.count > 1 && width(note, small) < room * 0.5
        let h = label(note, x, top + 3, inline ? room * 0.5 : room, small, color)
        if trend.count > 1 {
          let frame = CGRect(x: inline ? x + room * 0.53 : x, y: top + (inline ? 2 : h + 8),
            width: inline ? room * 0.47 : room, height: 22)
          parts.append { $0.addSubview(VisualCharts.spark(trend, frame: frame)) }
          top = max(frame.maxY, top + h + 3)
        } else { top += h + 3 }
      }
      bottom = max(top, bottom)
    }
    y = bottom
  }

  func tags(_ spec: VisualSpec) {
    var x: CGFloat = 0
    var bottom = y
    let items = spec.items.prefix(30)
    let maxWeight = max(1, items.compactMap { $0[1].number }.max() ?? 1)
    for item in items {
      let weight = item[1].number ?? (item.array.isEmpty ? 1 : 0)
      let text = (item.cells.first?.words ?? "") + (item.array.isEmpty ? "" : "  " + chartNumber(weight))
      let room = min(w, width(text, font) + 24)
      if x + room > w { x = 0; y = bottom + 7 }
      let h = label(text, x + 10, y + 6, room - 20, font, align: .center) + 12
      box(CGRect(x: x, y: y, width: room, height: h), ink(0.04 + 0.09 * fraction(weight / maxWeight)), 10)
      bottom = max(bottom, y + h)
      x += room + 7
    }
    y = bottom
  }

  func rows(_ spec: VisualSpec) {
    let kind = spec.type
    let limits = ["steps":12,"checks":16,"timeline":14,"facts":16,"keys":16,"commands":10,
      "files":20,"diff":60,"tree":40,"palette":12,"callout":1]
    let cap = limits[kind] ?? 0
    var items = kind == "checks" ? spec.items.filter { !$0.array.isEmpty } : spec.items
    let pass = ["pass", "passed", "ok", "done", "success"]
    if kind == "callout" {
      let tone = spec["tone"].words
      let title = tone == "warn" ? "Careful" : tone == "tip" ? "Tip" : "Note"
      items = [.array([spec["head"].words.isEmpty ? .string(title) : spec["head"], spec["text"]])]
    }
    if kind == "checks" {
      let n = items.filter { pass.contains($0[1].words.trimmedCard.lowercased()) }.count
      y += label("\(n) of \(items.count) passed", 0, y, w, small, .secondaryLabel) + 6
    }
    if !["keys","commands","palette"].contains(kind) { limit(items.count, cap) }
    var before = 0, after = 0
    for (i, item) in items.prefix(cap).enumerated() {
      let head = item.cells.first?.words ?? ""
      let detail = item[1].words
      let top = y
      switch kind {
      case "facts", "keys":
        let keys = kind == "keys"
        let name = keys ? head.split { $0 == "+" || $0.isWhitespace }.joined(separator: "  ") : head
        let left = stacked ? w : w * 0.4
        let h = label(name, keys ? 7 : 0, y + 6, left - 12, keys ? style.footnoteMono : font, keys ? .label : .secondaryLabel)
        if keys { box(CGRect(x: 0, y: y + 2, width: min(left, width(name, style.footnoteMono) + 14), height: h + 8), .tertiarySystemFill, 6) }
        let offset = stacked ? h + 6 : 0
        y += max(h, offset + label(detail, stacked ? 0 : left, y + 6 + offset, stacked ? w : w - left, font)) + 14
      case "commands", "palette":
        let palette = kind == "palette"
        if palette && item.array.isEmpty { continue }
        let x: CGFloat = palette ? 48 : max(21, width("$", style.footnoteMono) + 6)
        if palette {
          box(CGRect(x: 0, y: y + 7, width: 36, height: 36), swatch(detail) ?? .tertiarySystemFill, 10)
        } else { label("$", 0, y + 5, x, style.footnoteMono, .secondaryLabel) }
        y += 5 + label(head, x, y + 5, w - x - 44, palette ? strong : style.footnoteMono)
        if !detail.isEmpty { y += 2 + label(detail, x, y + 2, w - x - 44, palette ? style.footnoteMono : small, .secondaryLabel) }
        y = max(y + 7, top + 50)
        icon("copy", w - 30, top + 13)
        let value = palette ? detail : head
        button(CGRect(x: w - 44, y: top, width: 44, height: 44), "Copy " + value) { view in
          UIPasteboard.general.string = value
          UINotificationFeedbackGenerator().notificationOccurred(.success)
          UIAccessibility.post(notification: .announcement, argument: "Copied")
        }
      case "tree":
        let depth = min(8, head.prefix { $0.isWhitespace }.count / 2)
        let name = head.trimmedCard
        let folder = name.hasSuffix("/")
        let x = CGFloat(depth) * min(14, w / 20)
        if folder { icon("folder", x, y + 5, size: 17) }
        else { box(CGRect(x: x + 6, y: y + 11, width: 5, height: 5), .tertiaryLabel, 2.5) }
        y += 4 + label(folder ? String(name.dropLast()) : name, x + 24, y + 4, w - x - 24, style.footnoteMono)
        y += label(detail, x + 24, y, w - x - 24, small, .secondaryLabel) + 5
      case "diff":
        let line = item.words
        let add = line.hasPrefix("+"), del = line.hasPrefix("-")
        if !add { before += 1 }
        if !del { after += 1 }
        let color: UIColor = add ? .systemGreen : del ? .systemRed : .label
        let gutter = width("00", style.footnoteMono) + 6
        if !add { label(String(before), 0, y + 3, gutter, style.footnoteMono, .secondaryLabel, align: .right) }
        if !del { label(String(after), gutter, y + 3, gutter, style.footnoteMono, .secondaryLabel, align: .right) }
        let x = gutter * 2 + 9
        y += max(ceil(small.lineHeight) + 2, label(line, x, y + 3, w - x, style.footnoteMono, color)) + 6
        if add || del { box(CGRect(x: 0, y: top, width: w, height: y - top), color.withAlphaComponent(0.08)) }
      case "files":
        let path = head.split(separator: "/", omittingEmptySubsequences: false)
        let plus = item[1].number ?? 0, minus = item[2].number ?? 0
        let a = plus > 0 ? "+" + item[1].words : ""
        let b = minus > 0 ? "−" + item[2].words : ""
        let aw = width(a, small), bw = width(b, small)
        let below = stacked || aw + bw > w * 0.4
        let room = below ? w : w - aw - bw - 20
        y += label(String(path.last ?? ""), 0, y, room, strong)
        y += label(path.dropLast().joined(separator: "/"), 0, y, room, small, .secondaryLabel)
        let base = below ? y : top
        let left = below ? 0 : w - aw - bw - 8
        let h = label(a, left, base, min(w / 2, aw), small, .systemGreen)
        let k = label(b, left + min(w / 2, aw + 8), base, min(w / 2, bw), small, .systemRed)
        y = max(y, base + max(h,k)) + 10
      default:
        let timeline = kind == "timeline", checks = kind == "checks"
        let state = item[checks ? 1 : 2].words.trimmedCard.lowercased()
        let x: CGFloat = timeline && !stacked ? min(w * 0.32, 96) + 24 : kind == "steps" ? max(32, ceil(small.lineHeight) + 14) : 32
        var name = head, note = checks ? item[2].words : detail
        var leftHeight: CGFloat = 0
        if timeline {
          if !item.array.isEmpty {
            name = detail
            note = item[2].words
            if stacked { y += label(head, x, y, w - x, small, .secondaryLabel) }
            else { leftHeight = label(head, 0, y, x - 32, small, .secondaryLabel, align: .right) }
          }
        } else if kind == "callout" {
          let tone = spec["tone"].words
          icon(tone == "warn" ? "alert-triangle" : tone == "tip" ? "circle-check-filled" : "info-circle", 1, y + 1, .label)
        } else if pass.contains(state) { icon("circle-check-filled", 1, y + 1, .label) }
        else if ["fail","failed","blocked","error"].contains(state) { icon("alert-circle", 1, y + 1, .label) }
        else if checks { icon(["run","running"].contains(state) ? "circle-dotted" : "circle-dashed", 1, y + 1, .label) }
        else {
          let current = ["now","doing","current","running"].contains(state)
          let d = ceil(small.lineHeight) + 4
          box(CGRect(x: 0, y: y, width: d, height: d), current ? .label : .tertiarySystemFill, d / 2)
          label(String(i+1), 0, y + 1, d, small, current ? .systemBackground : .label, align: .center)
        }
        y += label(name, x, y, w - x, checks ? font : strong)
        if !note.isEmpty { y += 2 + label(note, x, y + 2, w - x, font, .secondaryLabel) }
        y = max(y, top + max(leftHeight, 21)) + (checks ? 8 : 13)
        if timeline {
          if i + 1 < min(cap, items.count) { box(CGRect(x: x-16, y: top+11, width: 1, height: y-top), .separator) }
          box(CGRect(x: x-19.5, y: top+7, width: 8, height: 8), .label, 4)
        }
      }
    }
  }

  private func swatch(_ input: String) -> UIColor? {
    let value = input.trimmedCard
    guard value.first == "#" else { return nil }
    var hex = String(value.dropFirst())
    if [3,4].contains(hex.count) { hex = hex.map { "\($0)\($0)" }.joined() }
    if hex.count == 6 { hex += "ff" }
    guard hex.count == 8, let n = UInt32(hex, radix: 16) else { return nil }
    func component(_ shift: Int) -> CGFloat { CGFloat((n >> shift) & 255) / 255 }
    return UIColor(red: component(24), green: component(16), blue: component(8), alpha: component(0))
  }
}
