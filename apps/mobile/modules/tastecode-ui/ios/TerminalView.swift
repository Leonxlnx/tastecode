import Foundation

/// All coordinates are zero based. A double-width glyph owns the following empty cell.
struct TerminalStyle: Equatable, Sendable {
  var foreground = -1, background = -1
  var bold = false, dim = false, italic = false, underline = false, inverse = false
}

struct TerminalCell: Equatable, Sendable {
  var text = " "
  var style = TerminalStyle()
}

struct TerminalLine: Sendable {
  var cells: [TerminalCell]
  var revision: UInt64 = 0
  var wrapped = false
  var text: String { cells.map(\.text).joined() }
}

struct TerminalFrame: Sendable {
  var lines: [TerminalLine]
  var x: Int, y: Int
  var title: String
  var application: Bool, bracketed: Bool
  var discarded: Int
}

/// Only the parser owns mutable screen state. Snapshots share unmodified rows.
final class TerminalGrid {
  private struct Cursor {
    var x = 0, y = 0
    var style = TerminalStyle()
    var graphics = false
  }
  private enum Mode { case ground, escape, charset, csi, osc, ignore, endString }
  private var mode = Mode.ground
  private var bytes: [UInt8] = [], sequence: [UInt8] = []
  private var expected = 0
  private var cursor = Cursor(), saved = Cursor()
  private var main: ([TerminalLine], Cursor, Cursor)?
  private var screen: [TerminalLine] = []
  private var history: [TerminalLine] = []
  private var oldest = 0, discarded = 0
  private var columns = 0, rows = 0, top = 0, bottom = 0
  private var tabs = Set<Int>()
  private var revision: UInt64 = 0
  private var title = "", last = ""
  private var application = false, bracketed = false, visible = true
  private var wrap = true, pending = false, insert = false, origin = false
  private var g1 = false, settingG1 = false, shifted = false
  private var blank: TerminalCell {
    TerminalCell(style: TerminalStyle(background: cursor.style.background))
  }
  private func line() -> TerminalLine {
    revision &+= 1
    return TerminalLine(cells: Array(repeating: blank, count: columns), revision: revision)
  }

  init(columns: Int, rows: Int) { resize(columns: columns, rows: rows) }

  func frame() -> TerminalFrame {
    let scroll = main == nil ? Array(history[oldest...] + history[..<oldest]) : []
    return TerminalFrame(lines: scroll + screen, x: visible ? cursor.x : -1,
      y: scroll.count + cursor.y, title: title, application: application,
      bracketed: bracketed, discarded: discarded)
  }

  private func remember(_ row: TerminalLine) {
    guard main == nil else { return }
    if history.count < 1500 { history.append(row) }
    else {
      history[oldest] = row
      oldest = (oldest + 1) % history.count
      discarded += 1
    }
  }

  func resize(columns width: Int, rows height: Int) {
    let w = min(1000, max(1, width)), h = min(1000, max(1, height))
    guard w != columns || h != rows else { return }
    if w > columns { for i in columns..<w where i > 0 && i % 8 == 0 { tabs.insert(i) } }
    columns = w
    rows = h
    top = 0
    bottom = h - 1
    pending = false
    func fit(_ lines: inout [TerminalLine], _ point: inout Cursor, keep: Bool) {
      let shift = max(0, point.y - bottom)
      if keep { for row in lines.prefix(shift) { remember(row) } }
      lines = Array(lines.dropFirst(shift).prefix(h))
      point.y = min(point.y, bottom)
      point.x = min(point.x, w - 1)
      for i in lines.indices where lines[i].cells.count != w {
        let old = lines[i].cells
        var next = line()
        let n = min(w, old.count)
        next.cells.replaceSubrange(0..<n, with: old.prefix(n))
        if old.count > w && old[w].text.isEmpty { next.cells[w - 1] = blank }
        lines[i] = next
      }
      while lines.count < h { lines.append(line()) }
    }
    var point = cursor
    fit(&screen, &point, keep: main == nil)
    cursor = point
    if var normal = main {
      fit(&normal.0, &normal.1, keep: false)
      main = normal
    }
  }

  func feed<S: Sequence>(_ input: S) where S.Element == UInt8 {
    for b in input {
      if expected > 0 {
        if b & 0xc0 == 0x80 {
          bytes.append(b)
          expected -= 1
          if expected == 0 {
            for s in String(decoding: bytes, as: UTF8.self).unicodeScalars { put(s) }
            bytes.removeAll(keepingCapacity: true)
          }
          continue
        }
        expected = 0
        bytes.removeAll(keepingCapacity: true)
        put("\u{fffd}")
      }
      if b == 24 || b == 26 { mode = .ground; continue }
      if b == 27 {
        mode = (mode == .osc || mode == .ignore) ? .endString : .escape
        continue
      }
      switch mode {
      case .endString:
        if b == 92 { finishTitle() }
        mode = .ground
      case .ignore: if b == 7 { mode = .ground }
      case .osc:
        if b == 7 { finishTitle(); mode = .ground }
        else if b >= 32 && sequence.count < 1024 { sequence.append(b) }
      case .escape:
        mode = .ground
        sequence.removeAll(keepingCapacity: true)
        switch b {
        case 91: mode = .csi
        case 93: mode = .osc
        case 80, 88, 94, 95: mode = .ignore
        case 40, 41, 37, 35: settingG1 = b == 41; mode = .charset
        case 55: saved = cursor
        case 56: restore()
        case 68: index()
        case 69: cursor.x = 0; index()
        case 77:
          pending = false
          if cursor.y == top { scroll(top, down: true) } else { cursor.y = max(0, cursor.y - 1) }
        case 72: tabs.insert(cursor.x)
        case 99:
          cursor = Cursor(); saved = cursor; main = nil
          application = false; bracketed = false; visible = true
          wrap = true; insert = false; origin = false; shifted = false; g1 = false
          tabs.removeAll(); history.removeAll(); oldest = 0; screen.removeAll()
          let width = columns
          columns = 0
          resize(columns: width, rows: rows)
        default: break
        }
      case .charset:
        if settingG1 { g1 = b == 48 } else { cursor.graphics = b == 48 }
        mode = .ground
      case .csi:
        if (64...126).contains(b) { control(b); mode = .ground }
        else if sequence.count < 256 { sequence.append(b) }
      case .ground:
        switch b {
        case 8: pending = false; cursor.x = max(0, cursor.x - 1)
        case 9: tab(false)
        case 10...12: index()
        case 13: pending = false; cursor.x = 0
        case 14, 15: shifted = b == 14
        case 32...126: put(Unicode.Scalar(b))
        case 194...244:
          expected = b < 224 ? 1 : b < 240 ? 2 : 3
          bytes.append(b)
        case 128...255: put("\u{fffd}")
        default: break
        }
      }
    }
  }

  private func finishTitle() {
    guard let split = sequence.firstIndex(of: 59), split == 1,
      sequence[0] == 48 || sequence[0] == 50 else { return }
    title = String(decoding: sequence.dropFirst(2), as: UTF8.self)
  }

  private func mark(_ y: Int) {
    revision &+= 1
    screen[y].revision = revision
  }

  private func scroll(_ start: Int, down: Bool, keep: Bool = false) {
    guard start <= bottom else { return }
    let old = screen.remove(at: down ? bottom : start)
    if keep && start == 0 && bottom == rows - 1 { remember(old) }
    screen.insert(line(), at: down ? start : bottom)
  }

  private func index() {
    pending = false
    if cursor.y == bottom { scroll(top, down: false, keep: true) }
    else { cursor.y = min(rows - 1, cursor.y + 1) }
  }

  private func tab(_ backward: Bool) {
    pending = false
    if backward { cursor.x = tabs.filter { $0 < cursor.x }.max() ?? 0 }
    else { cursor.x = min(columns - 1, tabs.filter { $0 > cursor.x }.min() ?? columns - 1) }
  }

  private static let drawing = Array("◆▒␉␌␍␊°±␤␋┘┐┌└┼⎺⎻─⎼⎽├┤┴┬│≤≥π≠£·")
  private func put(_ s: Unicode.Scalar) {
    let n = s.value
    var text = String(s)
    if (shifted ? g1 : cursor.graphics) && (96...126).contains(n) {
      text = String(Self.drawing[Int(n - 96)])
    }
    let y = cursor.y
    if n >= 0x300 {
      var i = pending ? cursor.x : cursor.x - 1
      if i > 0 && screen[y].cells[i].text.isEmpty { i -= 1 }
      let prior = i >= 0 ? screen[y].cells[i].text : ""
      if s.properties.generalCategory == .nonspacingMark || s.properties.generalCategory == .enclosingMark
        || n == 0x200d || (0x1f3fb...0x1f3ff).contains(n) || prior.unicodeScalars.last?.value == 0x200d
        || ((0x1f1e6...0x1f1ff).contains(n) && prior.unicodeScalars.count == 1
          && (0x1f1e6...0x1f1ff).contains(prior.unicodeScalars.first?.value ?? 0)) {
        if i >= 0 && prior.utf8.count < 128 { screen[y].cells[i].text += text; mark(y) }
        return
      }
    }
    let wide = columns > 1 && n >= 0x1100 && (n <= 0x115f || n == 0x2329 || n == 0x232a
      || (0x2e80...0xa4cf).contains(n) || (0xac00...0xd7a3).contains(n)
      || (0xf900...0xfaff).contains(n) || (0xfe10...0xfe6f).contains(n)
      || (0xff01...0xff60).contains(n) || (0xffe0...0xffe6).contains(n)
      || (0x20000...0x3fffd).contains(n) || s.properties.isEmojiPresentation)
    if wrap && (pending || (wide && cursor.x == columns - 1)) {
      screen[y].wrapped = true
      cursor.x = 0
      index()
    }
    let x = cursor.x, row = cursor.y
    let size = wide && x + 1 < columns ? 2 : 1
    if insert { edit(size, inserting: true) }
    if x > 0 && screen[row].cells[x].text.isEmpty { screen[row].cells[x - 1] = blank }
    if x + size < columns && screen[row].cells[x + size].text.isEmpty {
      screen[row].cells[x + size] = blank
    }
    screen[row].cells[x] = TerminalCell(text: text, style: cursor.style)
    if size == 2 { screen[row].cells[x + 1] = TerminalCell(text: "", style: cursor.style) }
    mark(row)
    last = text
    pending = x + size >= columns && wrap
    cursor.x = min(columns - 1, x + size)
  }

  private func edit(_ amount: Int, inserting: Bool) {
    let x = cursor.x, y = cursor.y, count = min(columns - cursor.x, amount)
    var cells = screen[y].cells
    if x > 0 && cells[x].text.isEmpty { cells[x - 1] = blank; cells[x] = blank }
    let boundary = inserting ? columns - count : x + count
    if boundary > 0 && boundary < columns && cells[boundary].text.isEmpty {
      cells[boundary - 1] = blank; cells[boundary] = blank
    }
    cells.removeSubrange(inserting ? (boundary..<columns) : (x..<boundary))
    cells.insert(contentsOf: repeatElement(blank, count: count), at: inserting ? x : cells.count)
    screen[y].cells = cells
    mark(y)
  }

  private func erase(_ y: Int, _ start: Int, _ end: Int) {
    if start == 0 && end == columns { screen[y] = line(); return }
    let a = start > 0 && screen[y].cells[start].text.isEmpty ? start - 1 : start
    let b = end < columns && screen[y].cells[end].text.isEmpty ? end + 1 : end
    for i in a..<b { screen[y].cells[i] = blank }
    if b == columns { screen[y].wrapped = false }
    mark(y)
  }

  private func restore() {
    cursor = saved
    cursor.x = min(columns - 1, cursor.x)
    cursor.y = min(rows - 1, cursor.y)
    pending = false
  }

  private func control(_ b: UInt8) {
    let priv = sequence.first == 63
    let body = String(decoding: sequence.dropFirst(priv ? 1 : 0), as: UTF8.self)
      .replacingOccurrences(of: ":2::", with: ";2;").replacingOccurrences(of: ":", with: ";")
    let p = body.split(separator: ";", omittingEmptySubsequences: false).map { min(65535, max(0, Int($0) ?? 0)) }
    let raw = p.first ?? 0, count = max(1, raw)
    let second = max(1, p.dropFirst().first ?? 0)
    let x = cursor.x, y = cursor.y
    let base = origin ? top : 0, limit = origin ? bottom : rows - 1
    if b != 109 && b != 98 && b != 104 && b != 108 { pending = false }
    switch b {
    case 65, 70:
      cursor.y = max(y >= top ? top : 0, y - count)
      if b == 70 { cursor.x = 0 }
    case 66, 69, 101:
      cursor.y = min(y <= bottom ? bottom : rows - 1, y + count)
      if b == 69 { cursor.x = 0 }
    case 67, 97: cursor.x = min(columns - 1, x + count)
    case 68: cursor.x = max(0, x - count)
    case 71, 96: cursor.x = min(columns, count) - 1
    case 72, 102, 100:
      cursor.y = min(limit, base + count - 1)
      if b != 100 { cursor.x = min(columns, second) - 1 }
    case 73, 90: for _ in 0..<min(columns, count) { tab(b == 90) }
    case 103:
      if raw == 3 { tabs.removeAll() } else if raw == 0 { tabs.remove(x) }
    case 74, 75:
      if raw <= 2 {
        erase(y, raw == 0 ? x : 0, raw == 1 ? x + 1 : columns)
        if b == 74 {
          if raw != 0 { for i in 0..<y { screen[i] = line() } }
          if raw != 1 { for i in (y + 1)..<rows { screen[i] = line() } }
        }
      } else if raw == 3 && b == 74 { history.removeAll(); oldest = 0 }
    case 88: erase(y, x, min(x + count, columns))
    case 64, 80: edit(count, inserting: b == 64)
    case 76, 77, 83, 84:
      let start = b == 76 || b == 77 ? y : top
      guard (top...bottom).contains(start) else { return }
      for _ in 0..<min(count, bottom - start + 1) { scroll(start, down: b == 76 || b == 84, keep: b == 83) }
    case 98:
      if let s = last.unicodeScalars.first { for _ in 0..<min(count, columns * rows) { put(s) } }
    case 114 where !priv:
      let end = p.count < 2 || p[1] == 0 ? rows : second
      if count < end && end <= rows {
        top = count - 1; bottom = end - 1; cursor.x = 0; cursor.y = origin ? top : 0
      }
    case 115: saved = cursor
    case 117: restore()
    case 109: attributes(p)
    case 104, 108:
      let on = b == 104
      for code in p {
        if !priv { if code == 4 { insert = on }; continue }
        switch code {
        case 1: application = on
        case 6: origin = on; cursor.x = 0; cursor.y = on ? top : 0; pending = false
        case 7: wrap = on; pending = false
        case 25: visible = on
        case 1048: if on { saved = cursor } else { restore() }
        case 47, 1047, 1049:
          if on && main == nil {
            main = (screen, cursor, saved)
            cursor = Cursor(); saved = cursor
            screen = (0..<rows).map { _ in line() }
          } else if !on, let normal = main {
            (screen, cursor, saved) = normal
            main = nil
          }
          top = 0; bottom = rows - 1; pending = false
        case 2004: bracketed = on
        default: break // Mouse reporting and device queries never generate input.
        }
      }
    default: break
    }
  }

  private func attributes(_ params: [Int]) {
    var i = 0
    while i < params.count {
      let n = params[i]
      i += 1
      switch n {
      case 0: cursor.style = TerminalStyle()
      case 1: cursor.style.bold = true
      case 2: cursor.style.dim = true
      case 3: cursor.style.italic = true
      case 4: cursor.style.underline = true
      case 7: cursor.style.inverse = true
      case 22: cursor.style.bold = false; cursor.style.dim = false
      case 23: cursor.style.italic = false
      case 24: cursor.style.underline = false
      case 27: cursor.style.inverse = false
      case 30...37: cursor.style.foreground = n - 30
      case 39: cursor.style.foreground = -1
      case 40...47: cursor.style.background = n - 40
      case 49: cursor.style.background = -1
      case 90...97: cursor.style.foreground = n - 82
      case 100...107: cursor.style.background = n - 92
      case 38, 48, 58:
        let color: Int
        if i + 1 < params.count && params[i] == 5 {
          color = min(255, params[i + 1]); i += 2
        } else if i + 3 < params.count && params[i] == 2 {
          color = 256 + (min(255, params[i + 1]) << 16) + (min(255, params[i + 2]) << 8) + min(255, params[i + 3])
          i += 4
        } else { return }
        if n == 38 { cursor.style.foreground = color }
        if n == 48 { cursor.style.background = color }
      default: break
      }
    }
  }
}

#if canImport(UIKit)
import UIKit

private final class TerminalRow: UIView {
  var line: TerminalLine?
  var cursor = -1
  var fontSize: CGFloat = 0
  var pitch: CGFloat = 0
  private static let light = [0x1f1f22,0xc4473a,0x2f8a4e,0x9a6a00,0x2f64c4,0x8a48b8,0x1d7f86,0x8a8a90,
    0x6b6b70,0xd65a4c,0x3a9d5c,0xb07c00,0x3f76d8,0x9d5ccb,0x279099,0xb0b0b6]
  private static let dark = [0x3a3a40,0xee7064,0x55c07f,0xe3a83e,0x78a6f2,0xc08ff0,0x5ec4cc,0xc8c8cd,
    0x77777e,0xf48a7f,0x72d396,0xefbd5e,0x94baf7,0xd0a8f5,0x7ed4da,0xf4f4f5]

  private func color(_ n: Int, _ fallback: UIColor) -> UIColor {
    if n < 0 { return fallback }
    let rgb: Int
    if n < 16 { rgb = (traitCollection.userInterfaceStyle == .dark ? Self.dark : Self.light)[n] }
    else if n < 232 {
      let v = n - 16
      func channel(_ i: Int) -> Int { i == 0 ? 0 : 55 + i * 40 }
      rgb = channel(v / 36) * 65536 + channel(v / 6 % 6) * 256 + channel(v % 6)
    } else if n < 256 { rgb = (8 + 10 * (n - 232)) * 0x010101 }
    else { rgb = n - 256 }
    return UIColor(red: CGFloat(rgb >> 16) / 255, green: CGFloat(rgb >> 8 & 255) / 255,
      blue: CGFloat(rgb & 255) / 255, alpha: 1)
  }

  override func draw(_ rect: CGRect) {
    guard let cells = line?.cells else { return }
    var i = 0
    while i < cells.count {
      let style = cells[i].style
      let start = i
      var text = cells[i].text
      i += 1
      // Batch ASCII runs. Fallback fonts for emoji and CJK have different advances.
      if text.utf8.count == 1 && start != cursor {
        while i < cells.count && i != cursor && cells[i].style == style && cells[i].text.utf8.count == 1 {
          text += cells[i].text
          i += 1
        }
      } else if i < cells.count && cells[i].text.isEmpty { i += 1 }
      var fg = color(style.foreground, .label), bg = color(style.background, .systemBackground)
      if style.inverse != (start == cursor) { swap(&fg, &bg) }
      let left = CGFloat(start) * pitch
      if style.background >= 0 || style.inverse || start == cursor {
        bg.setFill()
        UIRectFill(CGRect(x: left, y: 0, width: CGFloat(i - start) * pitch, height: bounds.height))
      }
      var font = UIFont.monospacedSystemFont(ofSize: fontSize, weight: style.bold ? .bold : .regular)
      if style.italic, let desc = font.fontDescriptor.withSymbolicTraits(font.fontDescriptor.symbolicTraits.union(.traitItalic)) {
        font = UIFont(descriptor: desc, size: fontSize)
      }
      (text as NSString).draw(at: CGPoint(x: left, y: (bounds.height - font.lineHeight) / 2),
        withAttributes: [.font: font, .foregroundColor: style.dim ? fg.withAlphaComponent(0.68) : fg,
          .underlineStyle: style.underline ? 1 : 0, .ligature: 0])
    }
  }
}

final class TerminalView: UIScrollView {
  private var snapshot: TerminalFrame?
  private var tiles: [TerminalRow] = []
  private var scale: CGFloat = 1, initial: CGFloat = 1
  private var fontSize: CGFloat = 14, pitch: CGFloat = 9, height: CGFloat = 18
  var tapped: (URL?) -> Void = { _ in }
  var selectText: (Int) -> Void = { _ in }
  var firstVisibleRow: Int { max(0, Int(contentOffset.y / height)) }
  var resized: (Int, Int) -> Void = { _, _ in }
  var columns = 0, rows = 0

  override init(frame: CGRect) {
    super.init(frame: frame)
    backgroundColor = .systemBackground
    contentInsetAdjustmentBehavior = .never
    scale = CGFloat(UserDefaults.standard.double(forKey: "terminalScale"))
    if scale == 0 { scale = 1 }
    addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(pinched)))
    addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tap)))
    addGestureRecognizer(UILongPressGestureRecognizer(target: self, action: #selector(held)))
    registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitPreferredContentSizeCategory.self]) {
      (view: TerminalView, _: UITraitCollection) in
      view.tiles.forEach { $0.setNeedsDisplay() }
      view.setNeedsLayout()
    }
    accessibilityLabel = "Terminal output"
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  @objc private func pinched(_ gesture: UIPinchGestureRecognizer) {
    if gesture.state == .began { initial = scale }
    scale = min(2.5, max(0.55, initial * gesture.scale))
    if gesture.state == .ended { UserDefaults.standard.set(Double(scale), forKey: "terminalScale") }
    setNeedsLayout()
  }

  @objc private func held(_ gesture: UILongPressGestureRecognizer) {
    if gesture.state == .began { selectText(max(0, Int(gesture.location(in: self).y / height))) }
  }

  private static let links = try? NSRegularExpression(
    pattern: #"(?i)\b(?:https?://[^\s<>"']+|(?:localhost|127\.0\.0\.1|0\.0\.0\.0):\d+[^\s<>"']*)"#)

  @objc private func tap(_ gesture: UITapGestureRecognizer) {
    let point = gesture.location(in: self)
    let row = Int(point.y / height), column = max(0, Int(point.x / pitch))
    guard let lines = snapshot?.lines, lines.indices.contains(row) else { tapped(nil); return }
    var first = row, end = row
    while first > 0 && lines[first - 1].wrapped && row - first < 80 { first -= 1 }
    while end + 1 < lines.count && lines[end].wrapped && end - row < 80 { end += 1 }
    let text = lines[first...end].map(\.text).joined()
    let position = lines[first..<row].reduce(0) { $0 + $1.text.utf16.count }
      + lines[row].cells.prefix(column).reduce(0) { $0 + $1.text.utf16.count }
    for match in Self.links?.matches(in: text, range: NSRange(location: 0, length: text.utf16.count)) ?? [] {
      guard NSLocationInRange(position, match.range) else { continue }
      let token = (text as NSString).substring(with: match.range).trimmingCharacters(in: CharacterSet(charactersIn: ".,);]"))
      tapped(URL(string: token.contains("://") ? token : "http://" + token))
      return
    }
    tapped(nil)
  }

  func show(_ next: TerminalFrame?) {
    let follow = snapshot == nil || abs(contentOffset.y - liveOffset) <= height ||
      contentOffset.y + bounds.height >= contentSize.height - height
    let removed = max(0, (next?.discarded ?? 0) - (snapshot?.discarded ?? 0))
    snapshot = next
    if next == nil { tiles.forEach { $0.line = nil; $0.isHidden = true } }
    let width = CGFloat(next?.lines.last?.cells.count ?? 0) * pitch
    contentSize = CGSize(width: max(bounds.width, width), height: CGFloat(next?.lines.count ?? 0) * height)
    if follow { bottom() }
    else if removed > 0 { contentOffset.y = max(0, contentOffset.y - CGFloat(removed) * height) }
    setNeedsLayout()
  }

  // A shared shell can have more rows than fit on this phone. Blank rows
  // below the prompt must not push the cursor above the visible area.
  private var liveOffset: CGFloat {
    let end = max(0, contentSize.height - bounds.height)
    guard let snapshot, snapshot.x >= 0 else { return end }
    return min(end, max(0, CGFloat(snapshot.y + 1) * height - bounds.height))
  }

  func bottom() { contentOffset.y = liveOffset }

  override func layoutSubviews() {
    super.layoutSubviews()
    guard bounds.width > 0 && bounds.height > 0 else { return }
    fontSize = min(48, max(8, UIFontMetrics(forTextStyle: .footnote).scaledValue(for: 14) * scale))
    let font = UIFont.monospacedSystemFont(ofSize: fontSize, weight: .regular)
    pitch = ("M" as NSString).size(withAttributes: [.font: font]).width
    height = ceil(font.lineHeight + 2)
    let w = min(500, max(1, Int(bounds.width / pitch)))
    let h = min(300, max(1, Int(bounds.height / height)))
    if w != columns || h != rows {
      columns = w; rows = h
      resized(w, h)
    }
    guard let snapshot else { return }
    let width = max(bounds.width, CGFloat(snapshot.lines.last?.cells.count ?? 0) * pitch)
    let size = CGSize(width: width, height: CGFloat(snapshot.lines.count) * height)
    if contentSize != size { contentSize = size }
    let count = Int(ceil(bounds.height / height)) + 2
    while tiles.count < count {
      let tile = TerminalRow()
      tile.backgroundColor = .systemBackground
      tile.isAccessibilityElement = true
      tile.accessibilityTraits = .staticText
      addSubview(tile)
      tiles.append(tile)
    }
    let first = max(0, Int(contentOffset.y / height))
    var order: [UIView] = []
    for index in tiles.indices {
      let tile = tiles[index], n = first + index
      guard index < count && n < snapshot.lines.count else { tile.isHidden = true; continue }
      let line = snapshot.lines[n], cursor = n == snapshot.y ? snapshot.x : -1
      tile.isHidden = false
      tile.frame = CGRect(x: 0, y: CGFloat(n) * height, width: width, height: height)
      order.append(tile)
      guard tile.line?.revision != line.revision || tile.cursor != cursor || tile.fontSize != fontSize else { continue }
      tile.line = line; tile.cursor = cursor; tile.fontSize = fontSize; tile.pitch = pitch
      tile.accessibilityLabel = line.text.trimmingCharacters(in: .whitespaces)
      tile.setNeedsDisplay()
    }
    accessibilityElements = order
  }
}
#endif
