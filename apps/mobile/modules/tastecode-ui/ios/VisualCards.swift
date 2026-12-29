import UIKit

enum VisualCards {
  static func body(_ spec: VisualSpec, width: CGFloat, style: TranscriptStyle, scale: CGFloat, selection: Int? = nil) -> (any VisualBody)? {
    let plan = CardPlan(width, style, scale)
    switch spec.type {
    case "choices": plan.choices(spec)
    case "form": plan.form(spec)
    case "checklist": plan.checklist(spec)
    case "table", "compare": plan.table(spec)
    case "tabs", "faq": plan.pages(spec, selection: selection)
    case "stats", "board": plan.columns(spec)
    case "tags": plan.tags(spec)
    case "facts", "keys", "files", "tree", "steps", "checks", "timeline", "commands", "palette", "diff", "callout":
      plan.rows(spec)
    default: return nil
    }
    return plan.y > 0 && !plan.parts.isEmpty ? plan : nil
  }
}

/// Every part captures its final frame. State belongs to the transcript row,
/// not the cached plan or the short-lived views.
final class CardPlan: VisualBody, @unchecked Sendable {
  let w: CGFloat
  let style: TranscriptStyle
  let scale: CGFloat
  var y: CGFloat = 0
  var more = ""
  var size: CGSize { CGSize(width: w, height: ceil(y)) }
  var parts: [@MainActor (CardContent) -> Void] = []
  var font: UIFont { style.subheadline }
  var strong: UIFont { style.subheadlineSemibold }
  var small: UIFont { style.footnote }
  var stacked: Bool { font.pointSize > 21 || w < 260 }

  init(_ width: CGFloat, _ style: TranscriptStyle, _ scale: CGFloat) {
    w = max(1, width)
    self.style = style
    self.scale = scale
  }

  @MainActor func makeView(_ context: VisualContext) -> UIView {
    let view = CardContent(frame: CGRect(origin: .zero, size: size), context: context)
    for part in parts { part(view) }
    view.refresh()
    return view
  }

  func limit(_ count: Int, _ max: Int) {
    if count > max { more = "\(count - max) more not shown" }
  }

  func width(_ text: String, _ font: UIFont) -> CGFloat {
    ceil((text as NSString).size(withAttributes: [.font: font]).width) + 2
  }

  @discardableResult
  func label(_ text: String, _ x: CGFloat, _ top: CGFloat, _ room: CGFloat, _ font: UIFont,
    _ color: UIColor = .label, align: NSTextAlignment = .left,
    update: (@MainActor (UILabel, VisualContext) -> Void)? = nil) -> CGFloat {
    guard !text.isEmpty, room > 0 else { return 0 }
    let string = NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color])
    let h = ceil(InlineText.measure(string, width: room, scale: scale).height) + 2
    let frame = CGRect(x: x, y: top, width: room, height: h)
    parts.append { view in
      let label = UILabel(frame: frame)
      label.numberOfLines = 0
      label.attributedText = string
      label.textAlignment = align
      view.addSubview(label)
      if let update { view.updates.append { update(label, $0) } }
    }
    return h
  }

  func box(_ frame: CGRect, _ color: UIColor, _ radius: CGFloat = 0) {
    parts.append { view in
      let fill = UIView(frame: frame)
      fill.isUserInteractionEnabled = false
      fill.backgroundColor = color
      fill.layer.cornerRadius = radius
      fill.layer.cornerCurve = .continuous
      view.addSubview(fill)
    }
  }

  func icon(_ name: String, _ x: CGFloat, _ top: CGFloat, _ color: UIColor = .secondaryLabel, size: CGFloat = 18) {
    parts.append { view in
      let icon = UIImageView(image: Tabler.image(name, size: size))
      icon.frame = CGRect(x: x, y: top, width: size, height: size)
      icon.tintColor = color
      view.addSubview(icon)
    }
  }

  func button(_ frame: CGRect, _ label: String, hint: String? = nil,
    update: @escaping @MainActor (CardButton, VisualContext) -> Void = { _, _ in },
    tap: @escaping @MainActor (CardContent) -> Void) {
    parts.append { view in
      let button = CardButton(frame: frame)
      button.accessibilityLabel = label
      button.accessibilityHint = hint
      button.layer.cornerRadius = 12
      button.layer.cornerCurve = .continuous
      button.addAction(UIAction { [weak view] _ in
        guard let view else { return }
        tap(view)
        view.refresh()
      }, for: .touchUpInside)
      for case let label as UILabel in view.subviews where frame.contains(label.frame) {
        label.isAccessibilityElement = false
      }
      view.addSubview(button)
      view.updates.append { update(button, $0) }
    }
  }

  func choices(_ spec: VisualSpec) {
    let items = spec.items.prefix(6)
    let heads = items.map { $0.cells.first?.words ?? "" }
    for (i, item) in items.enumerated() {
      let head = heads[i]
      guard !head.trimmedCard.isEmpty else { continue }
      let detail = item[1].words
      let top = y
      let x: CGFloat = 41
      let room = w - x - 12
      let h = label(head, x, y + 11, room, strong) { label, context in
        label.alpha = context.answer == nil || context.answer?.trimmedCard == head.trimmedCard ? 1 : 0.6
      }
      y += 11 + h
      if !detail.isEmpty { y += 2 + label(detail, x, y + 2, room, font, .secondaryLabel) }
      y = max(y + 11, top + 44)
      let frame = CGRect(x: 0, y: top, width: w, height: y - top)
      let center = top + 11 + min(h, ceil(strong.lineHeight) + 2) / 2
      // Only this device knows which duplicate title was tapped. History stores the title alone.
      let unique = heads.filter { $0.trimmedCard == head.trimmedCard }.count == 1
      let isPicked: @MainActor (VisualContext) -> Bool = { context in
        context.answer?.trimmedCard == head.trimmedCard && (unique || context.state.selected == i)
      }
      parts.append { view in
        let mark = UIImageView(frame: CGRect(x: 11, y: center - 10, width: 20, height: 20))
        view.addSubview(mark)
        view.updates.append { context in
          let picked = isPicked(context)
          mark.image = Tabler.image(picked ? "circle-check-filled" : "circle", size: 20)
          mark.tintColor = picked ? .label : .tertiaryLabel
        }
      }
      button(frame, [head, detail].filter { !$0.isEmpty }.joined(separator: ". "), hint: "Sends this reply.",
        update: { button, context in
          let picked = isPicked(context)
          button.isEnabled = context.answer == nil
          button.fill = picked ? .secondarySystemFill : context.answer == nil ? .quaternarySystemFill : .clear
          button.accessibilityTraits = picked ? [.selected, .staticText] : button.isEnabled ? .button : .staticText
          if !button.isEnabled { button.accessibilityHint = nil }
        }, tap: { view in
          view.context.state.selected = i
          view.context.reply(head)
        })
      y += 7
    }
  }

  func form(_ spec: VisualSpec) {
    let fields = spec["fields"].array
    let labels = fields.map { $0["label"].words }
    guard !fields.isEmpty else { return }
    for (i, field) in fields.enumerated() {
      let name = labels[i]
      let options = field["options"].array.map(\.words)
      let hint = field["hint"].words
      y += label(name, 0, y, w, strong) + 6
      if options.isEmpty {
        let showHint = width(hint, font) > w - 24
        if showHint { y += label(hint, 0, y, w, small, .secondaryLabel) + 6 }
        let frame = CGRect(x: 0, y: y, width: w, height: max(46, ceil(font.lineHeight) + 20))
        let font = font
        parts.append { view in
          let input = CardField(frame: frame)
          input.font = font
          input.accessibilityLabel = name
          input.placeholder = showHint ? nil : hint
          input.text = view.context.field(i, name)
          input.backgroundColor = .quaternarySystemFill
          input.layer.cornerRadius = 11
          input.returnKeyType = .done
          input.addAction(UIAction { [weak input, weak view] _ in
            guard let input, let view, input.markedTextRange == nil else { return }
            var value = input.text ?? ""
            if value.utf16.count > 400 {
              value = String(value.prefix(400))
              while value.utf16.count > 400 { value.removeLast() }
            }
            if input.text != value { input.text = value }
            view.context.state.values[i] = value
            view.refresh()
          }, for: .editingChanged)
          input.addAction(UIAction { [weak input] _ in input?.resignFirstResponder() }, for: .editingDidEndOnExit)
          input.isEnabled = view.context.answer == nil
          view.addSubview(input)
        }
        y += frame.height
      } else {
        var x: CGFloat = 0
        var bottom = y
        for option in options {
          let room = min(w, max(54, width(option, font) + 28))
          if x > 0 && x + room > w { x = 0; y = bottom + 6 }
          let h = label(option, x + 12, y + 12, room - 24, font, align: .center)
          let frame = CGRect(x: x, y: y, width: room, height: max(44, h + 24))
          button(frame, name + ", " + option, hint: "Selects or clears this option.", update: { button, context in
            let picked = context.field(i, name) == option
            button.isEnabled = context.answer == nil
            button.fill = picked ? .secondarySystemFill : .quaternarySystemFill
            button.layer.borderWidth = picked ? 1.5 : 0
            button.layer.borderColor = UIColor.label.cgColor
            button.accessibilityTraits = context.answer != nil ? .staticText : picked ? [.button, .selected] : .button
            if !button.isEnabled { button.accessibilityHint = nil }
          }, tap: { view in
            let state = view.context.state
            state.values[i] = state.values[i] == option ? nil : option
          })
          bottom = max(bottom, frame.maxY)
          x += room + 6
        }
        y = bottom
      }
      y += 14
    }
    let room = min(w, max(92, width("Send", strong) + 36))
    let h = label("Send", w - room + 10, y + 11, room - 20, strong, .systemBackground, align: .center) { label, context in
      if context.answer != nil { label.text = "Sent"; label.textColor = .secondaryLabel; label.isAccessibilityElement = true }
    }
    let frame = CGRect(x: w - room, y: y, width: room, height: max(44, h + 22))
    button(frame, "Send", hint: "Sends the completed fields as one reply.", update: { button, context in
      button.isEnabled = context.answer == nil && context.state.values.values.contains { !$0.trimmedCard.isEmpty }
      button.fill = context.answer != nil ? .clear : button.isEnabled ? .label : .tertiaryLabel
      button.isHidden = context.answer != nil
      button.superview?.sendSubviewToBack(button)
    }, tap: { view in
      view.endEditing(true)
      let text = labels.enumerated().compactMap { i, label -> String? in
        guard let value = view.context.state.values[i]?.trimmedCard, !value.isEmpty else { return nil }
        return label + ": " + value
      }.joined(separator: "\n")
      if !text.isEmpty { view.context.reply(text) }
    })
    y = frame.maxY
  }
}

extension String {
  var trimmedCard: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}

final class CardButton: UIButton {
  var fill: UIColor = .clear { didSet { backgroundColor = fill } }
  override var isHighlighted: Bool {
    didSet { backgroundColor = isHighlighted ? .systemFill : fill }
  }
}

private final class CardField: UITextField {
  override func textRect(forBounds bounds: CGRect) -> CGRect { bounds.insetBy(dx: 12, dy: 0) }
  override func editingRect(forBounds bounds: CGRect) -> CGRect { textRect(forBounds: bounds) }
}

final class CardContent: UIView {
  let context: VisualContext
  var updates: [(VisualContext) -> Void] = []

  init(frame: CGRect, context: VisualContext) {
    self.context = context
    super.init(frame: frame)
  }
  required init?(coder: NSCoder) { fatalError() }

  func refresh() { for update in updates { update(context) } }
}
