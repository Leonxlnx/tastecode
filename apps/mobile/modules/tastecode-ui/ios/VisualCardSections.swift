import UIKit

extension CardPlan {
  func checklist(_ spec: VisualSpec) {
    let items = spec.items.prefix(16)
    let initial = items.map { item in if case .bool(true) = item[1] { return true }; return false }
    let count = initial.count
    @MainActor func done(_ context: VisualContext, _ i: Int) -> Bool {
      context.state.values[i].map { $0 == "yes" } ?? initial[i]
    }
    y += label("\(count) of \(count) done", 0, y, w, small, .secondaryLabel) { label, context in
      label.text = "\(initial.indices.filter { done(context, $0) }.count) of \(count) done"
    } + 6
    let track = CGRect(x: 0, y: y, width: w, height: 4)
    box(track, .tertiarySystemFill, 2)
    parts.append { view in
      let fill = UIView(frame: track)
      fill.layer.cornerRadius = 2
      fill.backgroundColor = .label
      view.addSubview(fill)
      view.updates.append { context in
        fill.frame.size.width = track.width * CGFloat(initial.indices.filter { done(context, $0) }.count) / CGFloat(count)
      }
    }
    y += 10
    for (i, item) in items.enumerated() {
      let text = item.cells.first?.words ?? ""
      let top = y
      let h = label(text, 32, y + 11, w - 32, font) { label, context in
        label.textColor = done(context, i) ? .secondaryLabel : .label
      }
      y += max(44, h + 22)
      parts.append { view in
        let image = UIImageView(frame: CGRect(x: 1, y: top + 11, width: 21, height: 21))
        view.addSubview(image)
        view.updates.append { context in
          image.image = Tabler.image(done(context, i) ? "circle-check-filled" : "circle", size: 21)
          image.tintColor = done(context, i) ? .label : .secondaryLabel
        }
      }
      button(CGRect(x: 0, y: top, width: w, height: y - top), text, update: { button, context in
        button.accessibilityValue = done(context, i) ? "Done" : "Open"
      }, tap: { view in view.context.state.values[i] = done(view.context, i) ? "no" : "yes" })
    }
  }

  func pages(_ spec: VisualSpec, selection: Int?) {
    let tabs = spec.type == "tabs"
    let items = spec.items.prefix(tabs ? 6 : 10).filter { !$0.array.isEmpty }
    let active = selection ?? (tabs ? 0 : -1)
    var x: CGFloat = 0
    var bottom = y
    for (i, item) in items.enumerated() {
      let text = item[0].words
      let room = tabs ? min(w, max(52, width(text, strong) + 26)) : w
      if x + room > w { x = 0; y = bottom + 5 }
      let h = label(text, x + (tabs ? 12 : 0), y + 11, room - 26, strong)
      let frame = CGRect(x: x, y: y, width: room, height: max(44, h + 22))
      if !tabs { icon(active == i ? "chevron-up" : "chevron-down", w - 20, y + 13, size: 17) }
      button(frame, text, update: { button, _ in
        button.accessibilityTraits = active == i ? [.button, .selected] : .button
        button.fill = active == i && tabs ? .tertiarySystemFill : .clear
      }, tap: { view in view.context.state.resize?(!tabs && active == i ? nil : i) })
      x += room + 4
      bottom = max(bottom, frame.maxY)
      if !tabs && active == i {
        bottom += label(item[1].words, 0, bottom, w, font, .secondaryLabel) + 8
      }
    }
    y = bottom
    if tabs && items.indices.contains(active) {
      y += 8 + label(items[active][1].words, 0, y + 8, w, font, .secondaryLabel)
    }
  }

  func table(_ spec: VisualSpec) {
    let compare = spec.type == "compare"
    let columns = (compare ? [""] : []) + spec.cols.prefix(compare ? 5 : 6).map(\.words)
    let valid = spec.rows.filter { !$0.array.isEmpty }
    let rows = compare ? Array(valid.prefix(14)) : spec.rows.prefix(30).filter { !$0.array.isEmpty }
    guard !columns.isEmpty, !rows.isEmpty else { return }
    limit(compare ? valid.count : spec.rows.count, compare ? 14 : 30)
    let digits = font.monospacedDigits
    let cells = rows.map { row in columns.indices.map { c -> String in
      let value = row[c]
      if compare && c > 0 {
        switch value {
        case .bool(true), .string("yes"), .string("✓"): return "✓"
        case .bool(false), .string("no"), .string("✗"): return "–"
        default: break
        }
      }
      if case .number(let n) = value { return chartNumber(n) }
      return value.words
    }}
    let numeric = columns.indices.map { c in rows.allSatisfy { $0[c].number != nil } }
    var widths = columns.indices.map { c -> CGFloat in
      let widest = cells.map { width($0[c], digits) }.max() ?? 0
      return min(max(150, w * 0.65), max(54, max(width(columns[c], strong) + (compare ? 0 : 20), widest) + 18))
    }
    let extra = max(0, w - widths.reduce(0,+)) / CGFloat(columns.count)
    widths = widths.map { $0 + extra }
    let total = widths.reduce(0,+)
    var plans: [CardPlan] = []
    for (r, values) in ([columns] + cells).enumerated() {
      let line = CardPlan(total, style, scale)
      var x: CGFloat = 0
      for (c, text) in values.enumerated() {
        let room = widths[c]
        let right = numeric[c]
        let h: CGFloat
        if compare && r > 0 && c > 0 && text == "✓" {
          h = ceil(font.lineHeight)
          line.icon("circle-check-filled", x + 7, 11, .label, size: h)
        } else {
          h = line.label(text, x + 7, 11, room - 14 - (r == 0 && !compare ? 18 : 0),
            r == 0 ? strong : digits, r == 0 ? .secondaryLabel : .label, align: right ? .right : .left)
        }
        line.y = max(line.y, max(44, h + 22))
        x += room
      }
      if r == 0 { line.box(CGRect(x: 0, y: line.y - 1, width: total, height: 1), .separator) }
      y += line.y
      plans.append(line)
    }
    let orders = columns.indices.map { c in
      [true,false].map { ascending in
        rows.indices.sorted { a,b in
          if let l = rows[a][c].number, let r = rows[b][c].number { return ascending ? l < r : l > r }
          let result = rows[a][c].words.localizedCompare(rows[b][c].words)
          return result == (ascending ? .orderedAscending : .orderedDescending)
        }
      }
    }
    let frame = CGRect(origin: .zero, size: size)
    parts.append { view in
      let scroll = UIScrollView(frame: frame)
      scroll.contentSize = CGSize(width: total, height: frame.height)
      view.addSubview(scroll)
      let lines = plans.map { $0.makeView(view.context) }
      lines.forEach { scroll.addSubview($0) }
      var x: CGFloat = 0
      if !compare {
        for (c, title) in columns.enumerated() {
          let button = CardButton(frame: CGRect(x: x, y: 0, width: widths[c], height: lines[0].bounds.height))
          let arrow = UIImageView(frame: CGRect(x: widths[c] - 22, y: 14, width: 15, height: 15))
          button.addSubview(arrow)
          button.accessibilityLabel = "Sort by " + title
          button.addAction(UIAction { [weak view] _ in
            guard let view else { return }
            let state = view.context.state
            state.selected = state.selected == 2*c ? 2*c + 1 : 2*c
            view.refresh()
          }, for: .touchUpInside)
          view.updates.append { context in
            let sort = context.state.selected
            let up = sort == 2*c
            arrow.image = Tabler.image(up ? "chevron-up" : "chevron-down", size: 15)
            arrow.tintColor = up || sort == 2*c+1 ? .label : .tertiaryLabel
            button.accessibilityValue = up ? "Ascending" : sort == 2*c+1 ? "Descending" : nil
          }
          scroll.addSubview(button)
          x += widths[c]
        }
      }
      view.updates.append { context in
        let order = context.state.selected.map { orders[$0 / 2][$0 % 2] } ?? Array(rows.indices)
        var top = lines[0].bounds.height
        for index in order {
          lines[index + 1].frame.origin.y = top
          top += lines[index + 1].bounds.height
        }
      }
    }
  }
}
