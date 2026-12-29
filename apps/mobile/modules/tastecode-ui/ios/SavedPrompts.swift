import UIKit

final class SavedPrompts: LiveSettings {
  struct Prompt: Decodable {
    var id: String?
    var name = "", text = ""
  }
  var insert: ((String) -> Void)?
  private var list: [Prompt] = []
  private var selected: String?
  override func viewDidLoad() {
    super.viewDidLoad()
    addButton("New Prompt") { [weak self] in self?.edit(Prompt()) }
  }
  override func read() async throws {
    title = "Saved Prompts"
    list = try await fetch([Prompt].self, "prompts")
  }
  private func edit(_ prompt: Prompt) {
    let editor = PromptEditor()
    editor.prompt = prompt
    push(editor)
  }
  override func content() -> [Section] {
    if list.isEmpty {
      return [Section(id: "empty", rows: [noteRow("empty", "Tap + to save a prompt for any chat.")])]
    }
    var blocks: [Section] = []
    for prompt in list {
      guard let id = prompt.id else { continue }
      var rows = [
        line(
          "prompt:" + id, prompt.name,
          selected == id ? prompt.text : String(prompt.text.prefix(240))
        ) { [weak self] in
          self?.selected = self?.selected == id ? nil : id
          self?.reload()
        }
      ]
      if selected == id {
        if let insert {
          rows.append(
            mainButton("use:" + id, "Use Prompt") { [weak self] in
              self?.dismiss(animated: true) { insert(prompt.text) }
            })
        }
        rows.append(buttonRow("edit:" + id, "Edit") { [weak self] in self?.edit(prompt) })
        rows.append(
          buttonRow("delete:" + id, "Remove", destructive: true) { [weak self] in
            self?.confirm(
              "Remove \(prompt.name)?",
              "This removes the saved prompt from Syntax on both devices.", "Remove"
            ) { [weak self] in
              self?.send("removePrompt", ["id": id])
            }
          })
      }
      blocks.append(Section(id: "item:" + id, rows: rows))
    }
    return blocks
  }
}

private final class PromptEditor: LiveSettings {
  var prompt = SavedPrompts.Prompt()
  let name = SettingsTextView("Review changes")
  let text = SettingsTextView("What should the agent do?")
  override func viewDidLoad() {
    super.viewDidLoad()
    title = prompt.id == nil ? "New Prompt" : "Edit Prompt"
    name.text = prompt.name
    text.text = prompt.text
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      title: "Save",
      primaryAction: UIAction { [weak self] _ in
        guard let self else { return }
        var input: Input = ["name": name.text ?? "", "text": text.text ?? ""]
        input["id"] = prompt.id
        send("savePrompt", input, back: true)
      })
  }
  override func content() -> [Section] {
    [
      Section(id: "name", header: "Name", rows: [settingsField("name", "Name", name, height: 48)]),
      Section(id: "text", header: "Prompt", rows: [settingsField("text", "Prompt", text, height: 240)]),
    ]
  }
}

/// Keep empty editors visible on a plain list, even before the first keystroke.
final class SettingsTextView: UITextView {
  private let hint = UILabel()

  init(_ example: String) {
    super.init(frame: .zero, textContainer: nil)
    hint.text = example
    hint.textColor = .secondaryLabel
    hint.numberOfLines = 0
    hint.isAccessibilityElement = false
    hint.isUserInteractionEnabled = false
    addSubview(hint)
    NotificationCenter.default.addObserver(self, selector: #selector(refreshHint), name: UITextView.textDidChangeNotification, object: self)
    textContainerInset = .init(top: 10, left: 7, bottom: 10, right: 7)
    layer.cornerRadius = 12
    layer.cornerCurve = .continuous
    accessibilityHint = example
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  @objc private func refreshHint() { hint.isHidden = !text.isEmpty }
  override func layoutSubviews() {
    super.layoutSubviews()
    refreshHint()
    hint.font = font
    let width = max(0, bounds.width - 24)
    let size = hint.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude))
    hint.frame = CGRect(x: 12, y: 10, width: width, height: size.height)
  }
}

extension WorkPage {
  func settingsField(_ id: String, _ label: String, _ editor: UITextView, height: CGFloat = 100) -> Row {
    let row = field(id, label, editor, height: height)
    editor.backgroundColor = .secondarySystemBackground
    if let constraint = editor.constraints.first(where: { $0.identifier == "fieldHeight" }) {
      constraint.constant = max(height, ceil(editor.font?.lineHeight ?? 0) + 22)
    }
    return row
  }
}
