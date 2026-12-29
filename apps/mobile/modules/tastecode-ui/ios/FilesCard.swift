import UIKit

struct FilesLayout {
  let turn: String
  let firstPath: String?
  let width: CGFloat
  struct Line {
    let title: NSAttributedString
    let frame: CGRect
    let part: String?
    let output: OutputLayout?
  }
  let lines: [Line]
  let height: CGFloat
  let actionHeight: CGFloat

  init(row: RowView, ui: RowUI, width: CGFloat, style: TranscriptStyle, scale: CGFloat) {
    self.width = width
    turn = row.turnId ?? ""
    let files = row.files ?? []
    firstPath = files.first?.path
    var entries: [Line] = []
    var y: CGFloat = 7
    let room = width - 48
    /// A folder only says where the file is: the parts nearest the file stay, so the row keeps to one line.
    func nearest(_ folder: String, beside name: String, extra: String) -> String {
      let absolute = folder.hasPrefix("/") || folder.dropFirst().hasPrefix(":")
      var parts = folder.split(whereSeparator: { $0 == "/" || $0 == "\\" })
      func line(_ shown: String) -> CGFloat {
        (name as NSString).size(withAttributes: [.font: style.subheadline]).width
          + ("  " + shown + "  " + extra as NSString).size(withAttributes: [.font: style.footnote]).width
      }
      var shown = folder
      while line(shown) > room, parts.count > 1 {
        parts.removeFirst()
        shown = "…/" + parts.joined(separator: "/")
      }
      return line(shown) > room && absolute ? "" : shown
    }
    func place(_ name: String, _ suffix: String, _ added: Int, _ removed: Int, created: Bool = false, part: String? = nil)
    {
      let text = NSMutableAttributedString(
        string: name,
        attributes: [
          .font: entries.isEmpty ? style.subheadlineSemibold : style.subheadline,
          .foregroundColor: UIColor.label,
        ])
      text.append(
        NSAttributedString(
          string: suffix + "  ",
          attributes: [
            .font: style.footnote, .foregroundColor: UIColor.workDetail,
          ]))
      if created {
        text.append(NSAttributedString(string: "\u{202f}New\u{202f}", attributes: [
          .font: style.caption, .foregroundColor: UIColor.workVerb, .chip: true]))
        text.append(NSAttributedString(string: "  ", attributes: [.font: style.footnote]))
      }
      // As on the desktop: a file nothing counted for says no number, not "+0".
      if added > 0 || removed > 0 {
        text.append(workCounts(added: added, removed: removed, font: style.footnote))
      }
      let h = max(34, InlineText.measure(text, width: room, scale: scale).height + 10)
      let output = part.flatMap { ui.bodies[$0] }.map {
        OutputLayout($0, showWhole: false, width: width - 24, style: style, scale: scale)
      }
      entries.append(
        Line(
          title: text, frame: CGRect(x: 34, y: y, width: room, height: h), part: part,
          output: output))
      y += h + (output?.height ?? 0)
    }
    place(
      "\(files.count) file" + (files.count == 1 ? "" : "s") + " changed", "",
      files.reduce(0) { $0 + $1.added }, files.reduce(0) { $0 + $1.removed })
    let limit = files.count > 12 && !ui.expanded ? 10 : files.count
    func folder(of file: WorkFile) -> String {
      guard !file.folder.isEmpty else { return "" }
      let counts = (file.created ? " New   " : "") + (file.added > 0 ? "+\(file.added) " : "") + (file.removed > 0 ? "−\(file.removed)" : "")
      let shown = nearest(file.folder, beside: file.name, extra: counts)
      return shown.isEmpty ? "" : "  " + shown
    }
    for file in files.prefix(limit) {
      place(
        file.name, folder(of: file),
        file.added, file.removed, created: file.created, part: file.opens == true ? "file:" + file.path : nil)
    }
    if files.count > limit { place("Show all \(files.count) files", "", -1, 0, part: "all") }
    lines = entries
    actionHeight = max(
      style.subheadline.pointSize > 22 ? 132 : 52,
      ceil(style.subheadline.lineHeight) * (style.subheadline.pointSize > 22 ? 3 : 1) + 12)
    height = files.isEmpty ? 0 : y + 6 + actionHeight
  }
}

final class FilesCell: TranscriptCell {
  private let card = UIView()
  private let review = UIButton(type: .system)
  private let undo = UIButton(type: .system)
  private let mark = UIImageView()
  private var labels: [UILabel] = []
  private var outputs: [String: StepOutput] = [:]
  private var firstPath: String?
  private var lines: [FilesLayout.Line] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    contentView.backgroundColor = .secondarySystemBackground
    contentView.layer.cornerRadius = 16
    card.backgroundColor = .systemBackground
    card.layer.cornerRadius = 16
    card.layer.borderWidth = 0.5
    [card, review, undo].forEach(contentView.addSubview)
    card.addSubview(mark)
    mark.contentMode = .center
    mark.tintColor = .workDetail
    for button in [review, undo] {
      button.setTitleColor(.label, for: .normal)
      button.titleLabel?.numberOfLines = 0
      button.backgroundColor = .systemBackground
      button.layer.cornerRadius = 9
    }
    review.setTitle("Review changes", for: .normal)
    undo.setTitle("Undo", for: .normal)
    undo.showsMenuAsPrimaryAction = true
    review.addAction(
      UIAction { [weak self] _ in
        (self?.context as? TranscriptController)?.reviewWork(startingAt: self?.firstPath)
      }, for: .touchUpInside)
  }
  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  @objc private func openFile(_ recognizer: UITapGestureRecognizer) {
    guard let index = recognizer.view?.tag, lines.indices.contains(index),
      let part = lines[index].part
    else { return }
    context?.toggle(row: key, part: part == "all" ? nil : part)
  }

  override func apply(_ layout: RowLayout, animated: Bool) {
    guard case .files(let files) = layout.content, let controller = context as? TranscriptController
    else { return }
    card.layer.borderColor = UIColor.separator.cgColor
    card.frame = CGRect(
      x: 0, y: 0, width: files.width, height: max(0, files.height - files.actionHeight))
    mark.image = WorkMark.image("changes", size: 16)
    mark.frame = CGRect(x: 10, y: 7, width: 16, height: files.lines.first?.frame.height ?? 0)
    firstPath = files.firstPath
    lines = files.lines
    var keep = Set<String>()
    while labels.count > files.lines.count { labels.removeLast().removeFromSuperview() }
    for (index, line) in files.lines.enumerated() {
      if index == labels.count {
        let label = FileLabel()
        label.numberOfLines = 0
        label.tag = index
        label.addGestureRecognizer(
          UITapGestureRecognizer(target: self, action: #selector(openFile(_:))))
        labels.append(label)
        card.addSubview(label)
      }
      let label = labels[index]
      label.attributedText = line.title
      label.accessibilityLabel = line.title.string.replacingOccurrences(of: "\u{202f}", with: "")
      label.frame = line.frame
      label.isUserInteractionEnabled =
        line.part == "all" || (line.part != nil && controller.liveWork)
      label.accessibilityTraits = label.isUserInteractionEnabled ? .button : .staticText
      label.accessibilityValue =
        line.part == nil || line.part == "all" ? nil : (line.output == nil ? "Closed" : "Open")
      if let output = line.output, let part = line.part {
        let box = outputs[part] ?? StepOutput()
        if box.superview == nil { card.addSubview(box) }
        outputs[part] = box
        keep.insert(part)
        box.frame = CGRect(
          x: 12, y: line.frame.maxY, width: files.width - 24, height: output.height)
        box.show(output)
      }
    }
    for (part, view) in outputs where !keep.contains(part) {
      view.removeFromSuperview()
      outputs[part] = nil
    }
    let menu = TurnUndo.menu(threadId: controller.workThread, turnId: files.turn)
    undo.menu = UIMenu(children: menu)
    let state = controller.turnAction
    let undone = state?.undone == true
    let available = !undone || state?.putBack == true
    undo.isHidden = menu.isEmpty || !controller.liveWork || state?.turnId != files.turn
    undo.isEnabled = available && state?.busy == false
    undo.setTitle(state?.busy == true ? "Working…" : !available ? "Changes undone" : undone ? "Put back" : "Undo", for: .normal)
    if !undo.isHidden && undone {
      labels.first?.attributedText = NSAttributedString(string: "Changes undone", attributes: [
        .font: controller.style.subheadlineSemibold, .foregroundColor: UIColor.workDetail])
      labels.first?.accessibilityLabel = "Changes undone"
      undo.isHidden = !available
    }
    review.isEnabled = controller.liveWork
    let w = min(files.width * 0.63, controller.style.subheadline.pointSize * 8.8)
    for button in [review, undo] { button.titleLabel?.font = controller.style.subheadline }
    review.frame = CGRect(x: 8, y: card.frame.maxY + 4, width: w, height: files.actionHeight - 8)
    undo.frame = CGRect(
      x: 15 + w, y: card.frame.maxY + 4, width: min(100, files.width - w - 23),
      height: files.actionHeight - 8)
    if controller.style.subheadline.pointSize > 22 {
      let h = max(44, files.actionHeight / 3)
      review.frame = CGRect(x: 12, y: card.frame.maxY, width: files.width - 24, height: 2 * h)
      undo.frame = CGRect(x: 12, y: card.frame.maxY + 2 * h, width: files.width - 24, height: h)
    }

  }
}

private final class FileLabel: UILabel {
  override func drawText(in rect: CGRect) {
    guard let text = attributedText, text.string.contains("\u{202f}") else { return super.drawText(in: rect) }
    let context = UIGraphicsGetCurrentContext()
    context?.saveGState()
    // Centred like the rows without a chip, which the label draws itself.
    let height = InlineText.measure(text, width: rect.width, scale: contentScaleFactor).height
    context?.translateBy(x: rect.minX, y: rect.minY + max(0, (rect.height - height) / 2))
    _ = TextRenderer.drawChips(text, width: rect.width)
    context?.restoreGState()
  }
}
