import UIKit

extension WorkPage {
  func choiceRow(
    _ id: String, _ name: String, _ selected: String, _ fallback: String, step: Bool = false,
    change: @escaping (String) -> Void
  ) -> Row {
    let list = options.filter { !step || $0.step }
    let choices = (step ? [("", "Use the same chat")] : []) + list.map { ($0.id, $0.label) }
    let label =
      choices.first { $0.0 == selected }?.1
      ?? (fallback.isEmpty ? "Choose an agent and model" : fallback)
    return line(id, name, label) { [weak self] in
      self?.choose(name, choices, selected, change: change)
    }
  }
  func accessRow(_ value: String, ids: [String], change: @escaping (String) -> Void) -> Row {
    let levels = [
      ("ask", "Ask first"), ("auto", "Auto-approve"), ("auto-review", "Auto-review"),
      ("full", "Full access"),
    ]
    let valid = levels.filter { level in
      ids.allSatisfy { id in options.first { $0.id == id }?.access.contains(level.0) ?? true }
    }
    return row("access", "Access", value: levels.first { $0.0 == value }?.1, disclosure: true) {
      [weak self] in self?.choose("Access", valid, value, change: change)
    }
  }
  func withAccess(_ level: String, perform: @escaping (Bool) -> Void) {
    if level == "full" {
      confirm(
        "Let it work without asking?",
        "It changes files and runs commands by itself, also while you are away.",
        "Allow Full Access"
      ) { perform(true) }
    } else {
      perform(false)
    }
  }
}

final class ScheduleEditor: LiveSettings {
  static let address =
    "The web address stays on your computer. After you save, open Settings › Schedules there to see it."
  var item = ScheduleItem()
  private let name = SettingsTextView("Morning review")
  private let prompt = SettingsTextView("What should the agent do?")
  private let calendar = UIDatePicker()
  private let clock = UIDatePicker()
  private var editors: [(UITextView, UITextView)] = []
  private let kinds = [
    ("daily", "Every day"), ("weekdays", "Chosen weekdays"), ("once", "Once"),
    ("webhook", "When a program starts it"),
  ]
  override var watch: Bool { false }

  // Scrolling back to the name can pull the whole settings sheet down.
  // Keep the draft on screen until Save or an explicit Back, including in pickers.
  private weak var sheet: UINavigationController?
  private var previousLock = false
  override func didMove(toParent parent: UIViewController?) {
    super.didMove(toParent: parent)
    if let navigation = parent as? UINavigationController {
      sheet = navigation
      previousLock = navigation.isModalInPresentation
      navigation.isModalInPresentation = true
    } else if parent == nil {
      sheet?.isModalInPresentation = previousLock
      sheet = nil
    }
  }

  // Floating times, even on a day when this phone skips an hour.
  private func format(_ pattern: String) -> DateFormatter {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.timeZone = TimeZone(secondsFromGMT: 0)
    f.dateFormat = pattern
    return f
  }
  override func viewDidLoad() {
    super.viewDidLoad()
    title = item.id == nil ? "New Schedule" : "Edit Schedule"
    // Keep the last rows reachable while editing a prompt.
    collectionView.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      collectionView.topAnchor.constraint(equalTo: view.topAnchor),
      collectionView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      collectionView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      collectionView.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
    ])
    name.text = item.name
    prompt.text = item.prompt
    if item.projectPath.isEmpty { item.projectPath = model.chats.projects.first?.path ?? "" }
    for step in item.steps { addEditors(step) }
    for picker in [calendar, clock] {
      picker.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      picker.timeZone = TimeZone(secondsFromGMT: 0)
      picker.calendar = Calendar(identifier: .gregorian)
      picker.preferredDatePickerStyle = .compact
    }
    calendar.datePickerMode = .date
    calendar.accessibilityLabel = "Date on your computer"
    if let date = item.date.flatMap({ format("yyyy-MM-dd").date(from: $0) }) {
      calendar.date = date
    }
    clock.datePickerMode = .time
    clock.accessibilityLabel = "Time on your computer"
    clock.date = format("HH:mm").date(from: item.time ?? "09:00") ?? Date()
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      title: "Save", primaryAction: UIAction { [weak self] _ in self?.save() })
  }

  private func addEditors(_ step: ScheduleItem.Step) {
    let label = SettingsTextView("Step name")
    let text = SettingsTextView("Describe this step")
    label.text = step.name
    text.text = step.prompt
    editors.append((label, text))
  }
  override func read() async throws { options = try await fetch([WorkChoice].self, "options") }
  private func save() {
    guard live else { return }
    var data: Input = [
      "name": name.text ?? "", "prompt": prompt.text ?? "", "projectPath": item.projectPath,
      "approval": item.approval, "choice": item.choice,
      "kind": item.kind, "time": format("HH:mm").string(from: clock.date),
      "date": format("yyyy-MM-dd").string(from: calendar.date),
      "days": item.days ?? [1, 2, 3, 4, 5],
    ]
    data["id"] = item.id
    data["steps"] = item.steps.enumerated().map { i, step -> Input in
      var value: Input = [
        "name": editors[i].0.text ?? "", "prompt": editors[i].1.text ?? "", "choice": step.choice,
        "ask": step.ask,
      ]
      value["index"] = step.index
      return value
    }
    withAccess(item.approval) { [weak self] allow in
      data["confirmFullAccess"] = allow
      self?.send("saveSchedule", data, back: true)
    }
  }
  private func pickerRow(_ id: String, _ title: String, _ picker: UIDatePicker) -> Row {
    Row(id: id, key: traitCollection.preferredContentSizeCategory.rawValue, configure: { cell, traits in
      let label = UILabel()
      label.font = .app(.body, traits: traits)
      label.text = title
      label.isAccessibilityElement = false
      let stack = UIStackView(arrangedSubviews: [label, picker])
      stack.axis = traits.preferredContentSizeCategory.isAccessibilityCategory ? .vertical : .horizontal
      stack.alignment = traits.preferredContentSizeCategory.isAccessibilityCategory ? .leading : .center
      stack.spacing = 8
      picker.setContentHuggingPriority(.required, for: .horizontal)
      cell.contentConfiguration = EmbeddedConfiguration(view: stack,
        insets: .init(top: 4, leading: 16, bottom: 4, trailing: 12))
    })
  }

  override func content() -> [Section] {
    var rows = [
      row("repeat", "Repeat", value: kinds.first { $0.0 == item.kind }?.1, disclosure: true) {
        [weak self] in
        guard let self else { return }
        choose("Repeat", kinds, item.kind) { [weak self] kind in self?.item.kind = kind }
      }
    ]
    if item.kind == "weekdays" {
      for (day, label) in [
        (1, "Monday"), (2, "Tuesday"), (3, "Wednesday"), (4, "Thursday"), (5, "Friday"),
        (6, "Saturday"), (0, "Sunday"),
      ] {
        rows.append(
          toggle("day\(day)", label, (item.days ?? [1, 2, 3, 4, 5]).contains(day)) {
            [weak self] on in
            guard let self else { return }
            var days = item.days ?? [1, 2, 3, 4, 5]
            if on { days.append(day) } else { days.removeAll { $0 == day } }
            item.days = days
            reload()
          })
      }
    }
    if item.kind == "once" {
      rows.append(pickerRow("date", "Date", calendar))
    }
    if item.kind != "webhook" {
      rows.append(pickerRow("time", "Time", clock))
    }
    var blocks = [
      Section(id: "name", header: "Name", rows: [settingsField("name", "Name", name, height: 48)]),
      Section(
        id: "prompt", header: "Prompt", rows: [settingsField("prompt", "Prompt", prompt, height: 136)]),
      Section(
        id: "when",
        footer: item.kind == "webhook" ? Self.address : deviceCopy("Schedules use your computer’s clock. Run history uses this phone’s clock."),
        rows: rows),
      Section(
        id: "setup",
        rows: [
          projectRow(item.projectPath) { [weak self] in self?.item.projectPath = $0 },
          choiceRow("model", "Agent and Model", item.choice, item.modelLabel) { [weak self] in
            self?.item.choice = $0
          },
          accessRow(item.approval, ids: [item.choice]) { [weak self] in self?.item.approval = $0 },
        ]),
    ]
    for (i, step) in item.steps.enumerated() {
      let key = String(ObjectIdentifier(editors[i].0).hashValue)
      blocks.append(
        Section(
          id: "step" + key, header: "Step \(i+2)",
          rows: [
            noteRow("nameLabel" + key, "Name"),
            settingsField("name" + key, "Step name", editors[i].0, height: 48),
            noteRow("promptLabel" + key, "Prompt"),
            settingsField("prompt" + key, "Step prompt", editors[i].1),
            choiceRow(
              "choice" + key, "Agent and Model", step.choice, step.modelLabel ?? "", step: true
            ) { [weak self] in self?.item.steps[i].choice = $0 },
            toggle("ask" + key + String(i), "Ask first", step.ask) { [weak self] in
              self?.item.steps[i].ask = $0
              self?.reload()
            },
            buttonRow("remove" + key, "Remove Step", destructive: true) { [weak self] in
              self?.item.steps.remove(at: i)
              self?.editors.remove(at: i)
              self?.reload()
            },
          ]))
    }
    if item.steps.count < 9 {
      blocks.append(
        Section(
          id: "add",
          rows: [
            buttonRow("add", "New Step") { [weak self] in
              self?.item.steps.append(.init())
              self?.addEditors(.init())
              self?.reload()
            }
          ]))
    }
    return blocks
  }
}
