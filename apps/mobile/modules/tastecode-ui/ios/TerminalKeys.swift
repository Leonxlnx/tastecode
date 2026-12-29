import UIKit

/// A plain key sink. Never put the shell's input in a text field or its undo history.
final class TerminalKeys: UIView, UIKeyInput {
  var send: (String) -> Void = { _ in }
  var application = false
  var bracketed = false
  var ready = false {
    didSet { if !ready { stopRepeat(); control = false } }
  }
  var autocorrectionType: UITextAutocorrectionType = .no
  var autocapitalizationType: UITextAutocapitalizationType = .none
  var smartQuotesType: UITextSmartQuotesType = .no
  var smartDashesType: UITextSmartDashesType = .no
  var smartInsertDeleteType: UITextSmartInsertDeleteType = .no
  var spellCheckingType: UITextSpellCheckingType = .no
  var keyboardType: UIKeyboardType = .asciiCapable
  override var canBecomeFirstResponder: Bool { ready }
  var hasText: Bool { true }
  private let strip = UIScrollView(frame: CGRect(x: 0, y: 0, width: 360, height: 48))
  private let ctrl = UIButton(type: .system)
  private var control = false {
    didSet {
      ctrl.isSelected = control
      ctrl.accessibilityValue = control ? "On" : "Off"
    }
  }
  private var repeating: Task<Void, Never>?
  private let directions = ["←": "D", "↑": "A", "↓": "B", "→": "C"]
  override var inputAccessoryView: UIView? { strip }

  override init(frame: CGRect) {
    super.init(frame: frame)
    strip.autoresizingMask = .flexibleWidth
    strip.backgroundColor = .secondarySystemBackground
    strip.showsHorizontalScrollIndicator = false
    strip.delaysContentTouches = false
    let row = UIStackView()
    row.translatesAutoresizingMaskIntoConstraints = false
    strip.addSubview(row)
    NSLayoutConstraint.activate([
      row.leadingAnchor.constraint(equalTo: strip.contentLayoutGuide.leadingAnchor, constant: 4),
      row.trailingAnchor.constraint(equalTo: strip.contentLayoutGuide.trailingAnchor, constant: -4),
      row.topAnchor.constraint(equalTo: strip.contentLayoutGuide.topAnchor),
      row.bottomAnchor.constraint(equalTo: strip.contentLayoutGuide.bottomAnchor),
      row.heightAnchor.constraint(equalTo: strip.frameLayoutGuide.heightAnchor),
    ])
    for (name, label) in [("esc", "Escape"), ("tab", "Tab"), ("ctrl", "Control"),
      ("←", "Left arrow"), ("↑", "Up arrow"), ("↓", "Down arrow"), ("→", "Right arrow"),
      ("|", "Pipe"), ("/", "Slash"), ("-", "Hyphen"), ("~", "Tilde"), ("Paste", "Paste"), ("Hide", "Hide keyboard")] {
      let button = name == "ctrl" ? ctrl : UIButton(type: .system)
      button.setTitle(name, for: .normal)
      button.titleLabel?.font = .app(.callout, traits: traitCollection)
      button.titleLabel?.adjustsFontForContentSizeCategory = true
      button.accessibilityLabel = label
      button.widthAnchor.constraint(greaterThanOrEqualToConstant: name.count > 3 ? 62 : 44).isActive = true
      row.addArrangedSubview(button)
      if directions[name] != nil {
        button.addAction(UIAction { [weak self] _ in self?.repeatArrow(name) }, for: .touchDown)
        button.addAction(UIAction { [weak self] _ in self?.stopRepeat() },
          for: [.touchCancel, .touchUpInside, .touchUpOutside, .touchDragExit])
        button.addAction(UIAction { [weak self] _ in
          if UIAccessibility.isVoiceOverRunning { self?.arrow(name) }
        }, for: .primaryActionTriggered)
      } else {
        button.addAction(UIAction { [weak self] _ in
          guard let self else { return }
          switch name {
          case "ctrl": self.control.toggle()
          case "Paste": self.paste(nil)
          case "Hide": self.resignFirstResponder()
          case "esc": self.insertText("\u{1b}")
          case "tab": self.insertText("\t")
          default: self.insertText(name)
          }
        }, for: .primaryActionTriggered)
      }
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func resignFirstResponder() -> Bool {
    stopRepeat()
    return super.resignFirstResponder()
  }

  private func stopRepeat() { repeating?.cancel(); repeating = nil }

  private func repeatArrow(_ name: String) {
    stopRepeat()
    guard !UIAccessibility.isVoiceOverRunning else { return }
    arrow(name)
    repeating = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(360))
      while !Task.isCancelled, self?.isFirstResponder == true {
        self?.arrow(name)
        try? await Task.sleep(for: .milliseconds(65))
      }
    }
  }

  private func arrow(_ name: String, flags: UIKeyModifierFlags = []) {
    guard let code = directions[name] else { return }
    let modifier = 1 + (flags.contains(.shift) ? 1 : 0) + (flags.contains(.alternate) ? 2 : 0)
      + (control || flags.contains(.control) ? 4 : 0)
    control = false
    send((modifier > 1 ? "\u{1b}[1;\(modifier)" : application ? "\u{1b}O" : "\u{1b}[") + code)
  }

  func insertText(_ text: String) {
    guard ready else { return }
    if control {
      control = false
      if text == "?" { send("\u{7f}"); return }
      if let b = text.uppercased().first?.asciiValue, text.count == 1, (64...95).contains(b) || b == 32 {
        send(String(Unicode.Scalar(b & 31)))
        return
      }
    }
    send(text == "\n" ? "\r" : text)
  }

  func deleteBackward() { insertText("\u{7f}") }

  override func paste(_ sender: Any?) {
    guard ready, let value = UIPasteboard.general.string, !value.isEmpty else { return }
    control = false
    let clean = value.replacingOccurrences(of: "\r\n", with: "\n")
      .replacingOccurrences(of: "\n", with: "\r").replacingOccurrences(of: "\u{1b}", with: "")
    send(bracketed ? "\u{1b}[200~" + clean + "\u{1b}[201~" : clean)
  }

  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    var rest = presses
    for press in presses {
      guard let key = press.key, !key.modifierFlags.contains(.command) else { continue }
      let flags = key.modifierFlags
      switch key.keyCode {
      case .keyboardLeftArrow: arrow("←", flags: flags)
      case .keyboardRightArrow: arrow("→", flags: flags)
      case .keyboardUpArrow: arrow("↑", flags: flags)
      case .keyboardDownArrow: arrow("↓", flags: flags)
      case .keyboardEscape: insertText("\u{1b}")
      case .keyboardTab: insertText(flags.contains(.shift) ? "\u{1b}[Z" : "\t")
      case .keyboardHome: insertText(application ? "\u{1b}OH" : "\u{1b}[H")
      case .keyboardEnd: insertText(application ? "\u{1b}OF" : "\u{1b}[F")
      case .keyboardPageUp: insertText("\u{1b}[5~")
      case .keyboardPageDown: insertText("\u{1b}[6~")
      case .keyboardDeleteForward: insertText("\u{1b}[3~")
      default:
        let chars = key.charactersIgnoringModifiers
        guard !chars.isEmpty else { continue }
        if flags.contains(.control) { control = true; insertText(chars) }
        else if flags.contains(.alternate) { insertText("\u{1b}" + chars) }
        else { continue }
      }
      rest.remove(press)
    }
    if !rest.isEmpty { super.pressesBegan(rest, with: event) }
  }
}
