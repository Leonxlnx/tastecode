import UIKit

/// Retain one immutable response per open step. Comparing layout inputs never walks a long log.
final class StepBody: Decodable, @unchecked Sendable, Equatable {
  static func == (lhs: StepBody, rhs: StepBody) -> Bool { lhs === rhs }
  struct Line: Decodable {
    let n: String
    let text: String
    let kind: String?
    let marks: [[Int]]?
  }
  let whole: String?
  let abbreviated: Bool?
  let mono: Bool
  let more: String?
  let thought: String?
  let output: String?
  let lines: [Line]?
  let patch: [Line]?
  let cut: Bool
  let exit: Int?
}

struct OutputLayout {
  let shading: [(CGRect, UIColor)]
  let heading: DocLayout
  let headHeight: CGFloat
  let box: CGRect
  let doc: DocLayout
  let height: CGFloat

  init(_ body: StepBody, showWhole: Bool, width: CGFloat, style: TranscriptStyle, scale: CGFloat) {
    let top = [showWhole || body.abbreviated == true ? body.whole : nil, body.more]
      .compactMap { $0 }.joined(separator: "\n")
    let intro = NSAttributedString(
      string: top,
      attributes: [
        .font: body.mono ? style.footnoteMono : style.subheadline,
        .foregroundColor: UIColor.workVerb,
      ])
    heading = Self.document(intro, width: width, scale: scale)
    headHeight = top.isEmpty ? 0 : heading.height + 8
    let font = style.footnoteMono
    let code = NSMutableAttributedString()
    func append(_ text: String, _ color: UIColor = .label) {
      code.append(
        NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color]))
    }
    var indent: CGFloat = 0
    var bands: [(CGRect, UIColor)] = []
    let inner = max(1, width - 20)
    let paragraph = InlineText.paragraph(lineSpacing: 4)
    paragraph.lineBreakMode = .byWordWrapping
    var y: CGFloat = 6
    if let lines = body.patch ?? body.lines {
      let digits = lines.reduce(1) { max($0, $1.n.count) }
      indent = min(
        width * 0.4,
        CGFloat(digits + (body.patch == nil ? 2 : 4))
          * ("0" as NSString).size(withAttributes: [.font: font]).width)
      paragraph.headIndent = indent
      for (i, line) in lines.enumerated() {
        if i > 0 { append("\n") }
        let start = code.length
        append(String(repeating: " ", count: digits - line.n.count) + line.n + "  ", .workDetail)
        let added = line.kind == "added"
        let removed = line.kind == "removed"
        let color: UIColor = added ? .workAdd : .workDelete
        if body.patch != nil {
          append(added ? "+ " : removed ? "− " : "  ", added || removed ? color : .workDetail)
        }
        let offset = code.length
        append(line.text)
        if body.patch != nil {
          let range = NSRange(location: start, length: code.length - start)
          code.addAttribute(.paragraphStyle, value: paragraph, range: range)
          let h =
            InlineText.measure(code.attributedSubstring(from: range), width: inner, scale: scale)
            .height + 4
          if added || removed {
            let frame = CGRect(x: 0, y: y, width: width, height: h)
            if let last = bands.last, last.1 == color, last.0.maxY == y {
              bands[bands.count - 1].0 = last.0.union(frame)
            } else {
              bands.append((frame, color))
            }
          }
          y += h
        }
        if added || removed {
          for mark in line.marks ?? []
          where mark.count == 2 && mark[0] >= 0 && mark[1] > mark[0]
            && mark[1] <= code.length - offset
          {
            code.addAttribute(
              .backgroundColor, value: color.withAlphaComponent(0.27),
              range: NSRange(location: offset + mark[0], length: mark[1] - mark[0]))
          }
        }
      }
    } else if let output = body.output {
      append(output)
    }
    if body.cut { append("\n… and more", .workDetail) }
    if code.length == 0, let exit = body.exit, exit != 0 {
      append("Exit code \(exit)", .workDetail)
    }
    shading = bands
    code.addAttribute(
      .paragraphStyle, value: paragraph, range: NSRange(location: 0, length: code.length))
    doc = Self.document(code, width: inner, scale: scale)
    box = CGRect(
      x: 0, y: headHeight, width: width, height: code.length == 0 ? 0 : min(300, doc.height + 16))
    height = box.maxY
  }

  /// Short log lines can exceed the renderer's 8192-pixel limit even at 1500 characters.
  /// Bound each drawing by measured height, including unbroken machine output at large type.
  private static func document(_ text: NSAttributedString, width: CGFloat, scale: CGFloat)
    -> DocLayout
  {
    var blocks: [DocLayout.Block] = []
    var y: CGFloat = 0
    func place(_ part: NSAttributedString) {
      let height = InlineText.measure(part, width: width, scale: scale).height
      if height * scale > 4096 && part.length > 1 {
        let string = part.string as NSString
        let mid = part.length / 2
        let newline = string.range(
          of: "\n", options: [], range: NSRange(location: mid / 2, length: mid))
        let split =
          newline.location == NSNotFound
          ? string.rangeOfComposedCharacterSequence(at: mid).location : newline.location
        if split > 0 {
          place(part.attributedSubstring(from: NSRange(location: 0, length: split)))
          let next = split + (newline.location == NSNotFound ? 0 : 1)
          y += 4
          place(part.attributedSubstring(from: NSRange(location: next, length: part.length - next)))
          return
        }
      }
      blocks.append(
        .init(frame: CGRect(x: 0, y: y, width: width, height: height), content: .text(part)))
      y += height
    }
    for chunk in InlineText.chunks(text, width: width, scale: scale, budget: 650) {
      if !blocks.isEmpty { y += 4 }
      place(chunk.text)
    }
    return DocLayout(blocks: blocks, width: width, height: y, images: [])
  }
}

final class StepOutput: UIView, UIScrollViewDelegate {
  private let heading = DocumentView()
  private let box = UIScrollView()
  private let document = DocumentView()
  private var bands: [UIView] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    addSubview(heading)
    addSubview(box)
    box.addSubview(document)
    box.delegate = self
    box.contentInsetAdjustmentBehavior = .never
    box.backgroundColor = .secondarySystemBackground.withAlphaComponent(0.4)
    box.layer.cornerRadius = 11
    box.layer.borderWidth = 0.5
    registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: StepOutput, _) in
      view.box.layer.borderColor = UIColor.separator.cgColor
    }
  }
  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func show(_ output: OutputLayout) {
    heading.apply(output.heading)
    heading.frame = CGRect(x: 0, y: 0, width: output.box.width, height: output.headHeight)
    box.layer.borderColor = UIColor.separator.cgColor
    box.frame = output.box
    box.isHidden = output.box.height == 0
    box.isScrollEnabled = output.doc.height + 16 > output.box.height
    box.contentSize = CGSize(width: output.box.width, height: output.doc.height + 16)
    document.frame = CGRect(x: 10, y: 8, width: output.doc.width, height: output.doc.height)
    while bands.count > output.shading.count { bands.removeLast().removeFromSuperview() }
    for (index, band) in output.shading.enumerated() {
      if index == bands.count {
        let fill = UIView()
        fill.isUserInteractionEnabled = false
        box.insertSubview(fill, belowSubview: document)
        bands.append(fill)
      }
      bands[index].frame = band.0
      bands[index].backgroundColor = band.1.withAlphaComponent(0.09)
    }
    scrollViewDidScroll(box)
    document.apply(output.doc)
  }
  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    document.onScreen = box.bounds.offsetBy(dx: -10, dy: -8)
  }
}
