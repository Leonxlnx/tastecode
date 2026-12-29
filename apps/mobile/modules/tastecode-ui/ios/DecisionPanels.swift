import UIKit

/// A permission the agent waits for, in place of the composer: what it wants
/// to do, in its own words, and the two answers. It sits on the bar's glass.
final class ApprovalPanelView: UIView {
  private let model = AppModel.shared
  private let threadId: String
  private var request: ApprovalView
  weak var host: UIViewController?

  private let title = UILabel()
  private let stop = UIButton(type: .system)
  /// What Allow allows, alone in its box: nothing may push it out of sight.
  private let subject = UITextView()
  private let box = UIScrollView()
  private let reason = UILabel()
  private let note = UILabel()
  private var ready = false
  private var arming: Task<Void, Never>?
  private var lastFrame = CGRect.null
  private var pressedFrame: CGRect?
  private var connected = false
  private let deny = UIButton(configuration: .glass())
  private let allow = UIButton(configuration: .prominentGlass())
  private let always = UIButton(type: .system)
  private var busy = false {
    didSet { refreshButtons() }
  }

  init(threadId: String, request: ApprovalView) {
    self.threadId = threadId
    self.request = request
    super.init(frame: .zero)
    build()
    registerForTraitChanges([
      UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self, FontDesignTrait.self,
      UITraitUserInterfaceStyle.self,
    ]) { (panel: ApprovalPanelView, _: UITraitCollection) in
      panel.applyFonts()
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  private func build() {
    title.text = request.title
    title.numberOfLines = 0
    title.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    stop.setTitle("Stop", for: .normal)
    stop.setTitleColor(.secondaryLabel, for: .normal)
    stop.setContentHuggingPriority(.required, for: .horizontal)
    stop.setContentCompressionResistancePriority(.required, for: .horizontal)
    stop.addAction(UIAction { [weak self] _ in self?.decide("abort") }, for: .touchUpInside)
    let header = UIStackView(arrangedSubviews: [title, stop])
    header.axis = .horizontal
    header.alignment = .firstBaseline
    header.spacing = 8

    subject.isEditable = false
    subject.isSelectable = true
    // As tall as its text; the box around it scrolls once that is more than the panel has room for.
    subject.isScrollEnabled = false
    subject.textContainerInset = UIEdgeInsets(top: 11, left: 8, bottom: 11, right: 8)
    subject.backgroundColor = .clear
    subject.textColor = .label
    subject.translatesAutoresizingMaskIntoConstraints = false
    box.backgroundColor = .tertiarySystemFill
    box.layer.cornerRadius = 14
    box.layer.cornerCurve = .continuous
    box.alwaysBounceVertical = false
    box.addSubview(subject)
    let whole = box.heightAnchor.constraint(equalTo: subject.heightAnchor)
    whole.priority = .init(749)
    NSLayoutConstraint.activate([
      subject.topAnchor.constraint(equalTo: box.contentLayoutGuide.topAnchor),
      subject.bottomAnchor.constraint(equalTo: box.contentLayoutGuide.bottomAnchor),
      subject.leadingAnchor.constraint(equalTo: box.contentLayoutGuide.leadingAnchor),
      subject.trailingAnchor.constraint(equalTo: box.contentLayoutGuide.trailingAnchor),
      subject.widthAnchor.constraint(equalTo: box.frameLayoutGuide.widthAnchor),
      box.heightAnchor.constraint(lessThanOrEqualToConstant: 240),
      whole,
    ])
    for label in [reason, note] {
      label.numberOfLines = 0
      label.textColor = .secondaryLabel
    }
    for button in [stop, deny, allow, always] {
      button.isPointerInteractionEnabled = true
      button.addAction(UIAction { [weak self] _ in
        guard let self else { return }
        guard self.stationary else { self.disarm(); return }
        self.pressedFrame = self.convert(self.bounds, to: self.window)
      }, for: .touchDown)
      button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    }
    var rows: [UIView] = [header, reason, box, note]
    showRequest()

    deny.addAction(UIAction { [weak self] _ in self?.decide("deny") }, for: .touchUpInside)
    allow.addAction(UIAction { [weak self] _ in self?.decide("approve") }, for: .touchUpInside)
    let answers = UIStackView(arrangedSubviews: [deny, allow])
    answers.axis = .horizontal
    answers.spacing = 10
    answers.distribution = .fillEqually
    rows.append(answers)

    always.setTitle("Always allow in this chat", for: .normal)
    always.setTitleColor(.secondaryLabel, for: .normal)
    always.addAction(UIAction { [weak self] _ in self?.decide("approve-session") }, for: .touchUpInside)
    rows.append(always)

    let column = UIStackView(arrangedSubviews: rows)
    column.axis = .vertical
    column.spacing = 12
    column.setCustomSpacing(6, after: header)
    column.setCustomSpacing(8, after: box)
    column.setCustomSpacing(14, after: note)
    addPinned(column, insets: UIEdgeInsets(top: 16, left: 16, bottom: 16, right: 16))
    applyFonts()
  }

  /// What the request is about. An edit reads like the diffs in the chat: its file, then the
  /// lines it adds in green and the ones it takes away in red.
  private func words() -> NSAttributedString {
    let traits = traitCollection
    func mono(_ style: UIFont.TextStyle, _ weight: UIFont.Weight = .regular) -> UIFont {
      .monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: style, compatibleWith: traits).pointSize, weight: weight)
    }
    let about = request.subject ?? request.path
      ?? (request.kind == "command" ? "The command is missing." : "The agent didn’t say what this is about.")
    guard request.kind == "file_change", let preview = request.preview else {
      return NSAttributedString(string: about, attributes: [.font: mono(.subheadline), .foregroundColor: UIColor.label])
    }
    let font = mono(.footnote)
    let first = NSMutableParagraphStyle()
    first.paragraphSpacing = 8
    let hanging = NSMutableParagraphStyle()
    hanging.headIndent = ("  " as NSString).size(withAttributes: [.font: font]).width
    hanging.lineSpacing = 2
    let text = NSMutableAttributedString(string: about, attributes: [
      .font: mono(.footnote, .semibold), .foregroundColor: UIColor.label, .paragraphStyle: first])
    var blocks = 0
    for line in preview.split(separator: "\n", omittingEmptySubsequences: false) {
      // Where a block starts is for tools; a person needs to see only that lines are left out.
      if line.hasPrefix("@@ ") {
        blocks += 1
        if blocks > 1 {
          text.append(NSAttributedString(string: "\n⋯", attributes: [
            .font: font, .foregroundColor: UIColor.secondaryLabel, .paragraphStyle: hanging]))
        }
        continue
      }
      let color: UIColor = line.hasPrefix("+") ? .workAdd : line.hasPrefix("-") ? .workDelete : .secondaryLabel
      let mark = line.hasPrefix("-") ? "−" : String(line.prefix(1))
      text.append(NSAttributedString(string: "\n" + mark + " " + line.dropFirst(), attributes: [
        .font: font, .foregroundColor: color, .paragraphStyle: hanging]))
    }
    return text
  }

  private func showRequest() {
    title.text = request.title
    let edit = request.kind == "file_change"
    subject.attributedText = words()
    reason.text = request.reason
    reason.setHiddenIfChanged(request.reason == nil)
    var notes: [String] = []
    if let folder = request.where {
      notes.append("In \(folder)")
    } else if let project = model.thread(threadId).meta?.projectName, !project.isEmpty {
      // The engine named no other folder; it does not always say which one it uses.
      notes.append(request.folder == nil ? "Project: \(project)" : "In \(project)")
    }
    if edit, request.preview == nil { notes.append("The request doesn’t include the edit itself.") }
    note.text = notes.joined(separator: "\n")
    note.setHiddenIfChanged(notes.isEmpty)
    box.setContentOffset(.zero, animated: false)
    disarm()
  }

  override func updateProperties() {
    super.updateProperties()
    let current = model.thread(threadId).meta?.approval
    let online = model.link?.phase == .open && current?.id == request.id
    if connected != online {
      connected = online
      disarm()
    }
    if let current, current.id == request.id, current != request {
      request = current
      showRequest()
    }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    disarm()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    let frame = convert(bounds, to: window)
    if lastFrame != frame {
      lastFrame = frame
      disarm()
    }
  }

  // Glass and keyboard transitions can move the entire panel without changing its bounds.
  private var stationary: Bool {
    guard window != nil, alpha == 1 else { return false }
    var ancestor: UIView? = self
    while let view = ancestor {
      if let visible = view.layer.presentation(),
        visible.position != view.layer.position || visible.bounds != view.layer.bounds ||
        visible.opacity != view.layer.opacity || !CATransform3DEqualToTransform(visible.transform, view.layer.transform)
      { return false }
      ancestor = view.superview
    }
    return true
  }

  private func disarm() {
    arming?.cancel()
    ready = false
    pressedFrame = nil
    for button in [stop, deny, allow, always] { button.cancelTracking(with: nil) }
    refreshButtons()
    guard window != nil, connected else { return }
    arming = Task { [weak self] in
      do { try await Task.sleep(for: .milliseconds(450)) } catch { return }
      guard let self, self.window != nil, self.connected else { return }
      guard self.stationary else { self.disarm(); return }
      self.ready = true
      self.refreshButtons()
      self.box.flashScrollIndicators()
    }
  }

  private func applyFonts() {
    let traits = traitCollection
    title.font = .app(.headline, traits: traits)
    stop.titleLabel?.font = .app(.subheadline, traits: traits)
    subject.attributedText = words()
    reason.font = .app(.subheadline, traits: traits)
    note.font = .app(.footnote, traits: traits)
    always.titleLabel?.numberOfLines = 0
    always.titleLabel?.font = .app(.footnote, traits: traits)
    disarm()
  }

  /// Whether the request names what it is about. One that does not can only be denied here.
  private var saysWhat: Bool {
    let named = request.kind == "command" ? [request.subject] : [request.subject, request.path, request.reason]
    return named.contains { $0?.isEmpty == false }
  }

  private func refreshButtons() {
    let traits = traitCollection
    deny.configuration?.buttonSize = .large
    deny.configuration?.attributedTitle = AttributedString(
      "Deny", attributes: AttributeContainer([.font: UIFont.app(.body, traits: traits)]))
    deny.configuration?.baseForegroundColor = .label
    let enabled = ready && connected && !busy
    let canAllow = enabled && saysWhat
    allow.showAnswer("Allow", ready: canAllow, traits: traits)
    always.isEnabled = canAllow
    for button in [stop, deny] { button.isEnabled = enabled }
  }

  private func decide(_ decision: String) {
    if decision.hasPrefix("approve"), !saysWhat { return }
    if let pressedFrame, pressedFrame != convert(bounds, to: window) { disarm(); return }
    guard ready, connected, !busy, stationary, model.link?.phase == .open,
      model.thread(threadId).meta?.approval == request else { disarm(); return }
    (host as? ChatController)?.localDecision = request.id
    busy = true
    UIImpactFeedbackGenerator(style: .medium).impactOccurred()
    let request = request
    Task {
      do {
        guard model.thread(threadId).meta?.approval == request else { busy = false; return }
        _ = try await model.request([
          "type": "thread.decide", "threadId": threadId, "approvalId": request.id, "decision": decision,
          "seen": [
            "subject": request.subject as Any? ?? NSNull(), "path": request.path as Any? ?? NSNull(),
            "folder": request.folder as Any? ?? NSNull(), "reason": request.reason as Any? ?? NSNull(),
            "preview": request.preview as Any? ?? NSNull(),
          ],
        ])
      } catch {
        (host as? ChatController)?.localDecision = nil
        host?.showProblem(error.localizedDescription)
        busy = false
        disarm()
      }
    }
  }
}

/// The agent's questions, one at a time, answered where the composer was.
final class QuestionPanelView: UIView, UITextViewDelegate, UITextFieldDelegate {
  private let model = AppModel.shared
  private let threadId: String
  private let request: QuestionsView
  weak var host: UIViewController?
  /// Asks the bar to take the panel's new height on its glass.
  var onResize: () -> Void = {}

  private var index = 0
  private var chosen: [String: [String]] = [:]
  private var typed: [String: String] = [:]
  private var useOther: Set<String> = []
  private var busy = false

  private let header = UILabel()
  private let counter = UILabel()
  private let stop = UIButton(type: .system)
  private let question = UILabel()
  private let options = UIScrollView()
  private let optionList = UIStackView()
  private var optionsHeight: NSLayoutConstraint!
  private var optionsWidth: CGFloat = 0
  private let column = UIStackView()
  /// The same glass as the buttons under it, so the field and they read as one set.
  private let answerBox = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
  private let answerText = UITextView()
  private let answerSecret = UITextField()
  private let answerPlaceholder = UILabel()
  private var answerHeight: NSLayoutConstraint!
  /// Above and below the typed text, so one line sits in the middle of a button-high field.
  private var answerInsets: [NSLayoutConstraint] = []
  private var fieldRadius: CGFloat = 0
  private let backButton = UIButton(configuration: .glass())
  private let nextButton = UIButton(configuration: .prominentGlass())

  init(threadId: String, request: QuestionsView) {
    self.threadId = threadId
    self.request = request
    super.init(frame: .zero)
    build()
    show()
    registerForTraitChanges([
      UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self, FontDesignTrait.self,
      UITraitUserInterfaceStyle.self,
    ]) { (panel: QuestionPanelView, _: UITraitCollection) in
      panel.show()
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  private var current: QuestionView { request.questions[min(index, request.questions.count - 1)] }
  private var last: Bool { index >= request.questions.count - 1 }

  private func build() {
    header.textColor = .secondaryLabel
    header.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    counter.textColor = .secondaryLabel
    counter.setContentHuggingPriority(.required, for: .horizontal)
    stop.setTitle("Stop", for: .normal)
    stop.setTitleColor(.secondaryLabel, for: .normal)
    stop.setContentHuggingPriority(.required, for: .horizontal)
    stop.setContentCompressionResistancePriority(.required, for: .horizontal)
    stop.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    stop.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    stop.addAction(UIAction { [weak self] _ in self?.submit(stopping: true) }, for: .touchUpInside)
    let top = UIStackView(arrangedSubviews: [header, counter, stop])
    top.axis = .horizontal
    top.alignment = .center
    top.spacing = 8
    question.numberOfLines = 0

    optionList.axis = .vertical
    optionList.translatesAutoresizingMaskIntoConstraints = false
    options.addSubview(optionList)
    options.alwaysBounceVertical = false
    optionsHeight = options.heightAnchor.constraint(equalToConstant: 1)
    optionsHeight.priority = .init(749)
    options.keyboardDismissMode = .onDrag
    NSLayoutConstraint.activate([
      optionList.leadingAnchor.constraint(equalTo: options.contentLayoutGuide.leadingAnchor),
      optionList.trailingAnchor.constraint(equalTo: options.contentLayoutGuide.trailingAnchor),
      optionList.topAnchor.constraint(equalTo: options.contentLayoutGuide.topAnchor),
      optionList.bottomAnchor.constraint(equalTo: options.contentLayoutGuide.bottomAnchor),
      optionList.widthAnchor.constraint(equalTo: options.frameLayoutGuide.widthAnchor),
      optionsHeight,
      options.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
    ])

    // The question can arrive before its buttons have their first layout.
    answerBox.cornerConfiguration = .capsule()
    answerText.backgroundColor = .clear
    answerText.textContainerInset = .zero
    answerText.textContainer.lineFragmentPadding = 0
    answerText.isScrollEnabled = false
    answerText.delegate = self
    answerPlaceholder.textColor = .placeholderText
    answerPlaceholder.isUserInteractionEnabled = false
    answerPlaceholder.isAccessibilityElement = false
    answerSecret.isSecureTextEntry = true
    answerSecret.delegate = self
    answerSecret.addAction(UIAction { [weak self] _ in self?.secretChanged() }, for: .editingChanged)
    for field in [answerText, answerSecret] as [UIView] {
      field.translatesAutoresizingMaskIntoConstraints = false
      answerBox.contentView.addSubview(field)
      let top = field.topAnchor.constraint(equalTo: answerBox.contentView.topAnchor, constant: 10)
      let bottom = answerBox.contentView.bottomAnchor.constraint(equalTo: field.bottomAnchor, constant: 10)
      answerInsets += [top, bottom]
      NSLayoutConstraint.activate([
        top, bottom,
        field.leadingAnchor.constraint(equalTo: answerBox.contentView.leadingAnchor, constant: 18),
        field.trailingAnchor.constraint(equalTo: answerBox.contentView.trailingAnchor, constant: -18),
      ])
    }
    answerPlaceholder.translatesAutoresizingMaskIntoConstraints = false
    answerBox.contentView.addSubview(answerPlaceholder)
    answerHeight = answerText.heightAnchor.constraint(equalToConstant: 22)
    answerHeight.priority = .init(750)
    nextButton.setContentCompressionResistancePriority(.required, for: .vertical)
    stop.setContentCompressionResistancePriority(.required, for: .vertical)
    NSLayoutConstraint.activate([
      answerHeight,
      answerText.heightAnchor.constraint(greaterThanOrEqualToConstant: 22),
      answerPlaceholder.leadingAnchor.constraint(equalTo: answerText.leadingAnchor),
      answerPlaceholder.topAnchor.constraint(equalTo: answerText.topAnchor),
    ])

    backButton.addAction(UIAction { [weak self] _ in self?.go(by: -1) }, for: .touchUpInside)
    nextButton.addAction(UIAction { [weak self] _ in self?.advance() }, for: .touchUpInside)
    let buttons = UIStackView(arrangedSubviews: [backButton, nextButton])
    buttons.axis = .horizontal
    buttons.spacing = 10
    buttons.distribution = .fillEqually

    for part in [top, options, answerBox, buttons] { column.addArrangedSubview(part) }
    column.axis = .vertical
    column.spacing = 12
    addPinned(column, insets: UIEdgeInsets(top: 16, left: 16, bottom: 16, right: 16))
  }

  /// The field has the buttons' height and round ends, so the two read as one set.
  override func layoutSubviews() {
    super.layoutSubviews()
    if bounds.width != optionsWidth {
      optionsWidth = bounds.width
      fitOptions()
    }
    // The buttons are laid out after this view; without this the first pass reads no height
    // from them, and nothing asks for a second one.
    column.layoutIfNeeded()
    if !current.secret && !answerBox.isHidden {
      let scroll = answerText.contentSize.height > answerText.bounds.height + 1
      if answerText.isScrollEnabled != scroll { answerText.isScrollEnabled = scroll }
    }
    let pill = max(44, nextButton.bounds.height)
    if fieldRadius != pill / 2 {
      fieldRadius = pill / 2
      answerBox.cornerConfiguration = .corners(radius: .fixed(fieldRadius))
    }
    let line = ceil(answerText.font?.lineHeight ?? 22)
    let inset = max(10, ((pill - line) / 2).rounded(.down))
    if answerInsets.contains(where: { $0.constant != inset }) {
      for constraint in answerInsets { constraint.constant = inset }
      setNeedsLayout()
    }
  }

  /// Draws the question at `index`.
  private func show() {
    let traits = traitCollection
    let question = current
    header.font = .app(.subheadline, weight: .medium, traits: traits)
    header.text = question.header
    stop.titleLabel?.font = .app(.subheadline, traits: traits)
    counter.font = UIFont.app(.subheadline, traits: traits).monospacedDigits
    counter.text = "\(index + 1) of \(request.questions.count)"
    counter.setHiddenIfChanged(request.questions.count < 2)
    self.question.font = .app(.headline, traits: traits)
    self.question.text = question.question

    for view in optionList.arrangedSubviews { view.removeFromSuperview() }
    optionList.addArrangedSubview(self.question)
    optionList.setCustomSpacing(6, after: self.question)
    for (offset, option) in question.options.enumerated() {
      if offset > 0 {
        let line = UIView()
        line.backgroundColor = .separator
        line.heightAnchor.constraint(equalToConstant: 1 / max(1, traits.displayScale)).isActive = true
        optionList.addArrangedSubview(line)
      }
      let row = OptionRow(option: option, traits: traits)
      row.picked = chosen[question.id, default: []].contains(option.label)
      row.addAction(UIAction { [weak self, weak row] _ in
        guard let self, let row else { return }
        self.toggle(option.label)
        row.picked = self.chosen[question.id, default: []].contains(option.label)
      }, for: .touchUpInside)
      optionList.addArrangedSubview(row)
    }
    fitOptions()

    let prompt = question.options.isEmpty ? "Your answer" : "Other"
    let font = UIFont.app(.body, traits: traits)
    answerBox.setHiddenIfChanged(!question.other)
    answerText.setHiddenIfChanged(question.secret)
    answerSecret.setHiddenIfChanged(!question.secret)
    answerText.isAccessibilityElement = question.other && !question.secret
    answerSecret.isAccessibilityElement = question.other && question.secret
    answerText.font = font
    answerText.textColor = .label
    answerSecret.font = font
    answerSecret.placeholder = prompt
    answerText.accessibilityLabel = prompt
    answerSecret.accessibilityLabel = prompt
    answerPlaceholder.font = font
    answerPlaceholder.text = prompt
    let text = typed[question.id] ?? ""
    if question.secret {
      answerText.text = ""
      answerSecret.text = text
    } else {
      answerSecret.text = ""
      answerText.text = text
    }
    answerChanged()

    backButton.setHiddenIfChanged(index == 0)
    backButton.configuration?.buttonSize = .large
    backButton.configuration?.baseForegroundColor = .label
    backButton.configuration?.attributedTitle = AttributedString(
      "Back", attributes: AttributeContainer([.font: UIFont.app(.body, traits: traits)]))
    refreshNext()
  }

  /// As tall as the question and its options at the panel's real width, up to where they scroll.
  private func fitOptions() {
    let fits = optionList.systemLayoutSizeFitting(
      CGSize(width: max(bounds.width - 32, 300), height: UIView.layoutFittingCompressedSize.height),
      withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel
    ).height
    optionsHeight.constant = min(max(ceil(fits), 44), 300)
  }

  private func refreshNext() {
    let ready = !answer(current).isEmpty && !busy
    nextButton.showAnswer(last ? "Send" : "Next", ready: ready, traits: traitCollection)
    stop.isEnabled = !busy
    backButton.isEnabled = !busy
  }

  // MARK: Answers

  func textViewDidChange(_ textView: UITextView) {
    recordOther(answerText.text)
    answerChanged()
    refreshNext()
  }

  private func secretChanged() {
    recordOther(answerSecret.text ?? "")
    refreshNext()
  }

  private func recordOther(_ text: String) {
    typed[current.id] = text
    guard !current.multiple else { return }
    useOther.insert(current.id)
    chosen[current.id] = []
    for case let row as OptionRow in optionList.arrangedSubviews { row.picked = false }
  }

  func textViewDidBeginEditing(_ textView: UITextView) {
    if !textView.text.isEmpty {
      recordOther(textView.text)
      refreshNext()
    }
  }

  func textFieldDidBeginEditing(_ textField: UITextField) {
    if let text = textField.text, !text.isEmpty {
      recordOther(text)
      refreshNext()
    }
  }

  /// Keep space for the question and both actions when the keyboard is up.
  private func answerChanged() {
    answerPlaceholder.setHiddenIfChanged(current.secret || !answerText.text.isEmpty)
    guard let font = answerText.font else { return }
    let width = answerText.bounds.width > 0 ? answerText.bounds.width : 280
    let fits = ceil(answerText.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height)
    let most = ceil(font.lineHeight * (traitCollection.preferredContentSizeCategory.isAccessibilityCategory ? 2 : 4))
    let height = current.secret ? ceil(font.lineHeight) : min(max(fits, ceil(font.lineHeight)), most)
    guard answerHeight.constant != height else { return }
    answerHeight.constant = height
    onResize()
  }

  private func toggle(_ label: String) {
    UISelectionFeedbackGenerator().selectionChanged()
    let question = current
    var picked = chosen[question.id, default: []]
    if question.multiple {
      if let at = picked.firstIndex(of: label) { picked.remove(at: at) } else { picked.append(label) }
    } else {
      picked = picked == [label] ? [] : [label]
      useOther.remove(question.id)
      endEditing(true)
    }
    chosen[question.id] = picked
    if !question.multiple {
      // One choice: the others let go of theirs.
      for case let row as OptionRow in optionList.arrangedSubviews {
        row.picked = picked.contains(row.label)
      }
    }
    refreshNext()
  }

  private func answer(_ question: QuestionView) -> [String] {
    let other = typed[question.id]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let include = question.multiple || useOther.contains(question.id)
    return chosen[question.id, default: []] + (include && !other.isEmpty ? [other] : [])
  }

  private func go(by step: Int) {
    let target = index + step
    guard request.questions.indices.contains(target) else { return }
    endEditing(true)
    index = target
    options.setContentOffset(.zero, animated: false)
    UIView.transition(with: self, duration: UIAccessibility.isReduceMotionEnabled ? 0 : 0.2, options: .transitionCrossDissolve) {
      self.show()
    }
    onResize()
    UIAccessibility.post(notification: .layoutChanged, argument: question)
  }

  private func advance() {
    guard !busy, !answer(current).isEmpty else { return }
    if last { submit() } else { go(by: 1) }
  }

  private func submit(stopping: Bool = false) {
    guard !busy, model.thread(threadId).meta?.questions?.id == request.id else { return }
    busy = true
    refreshNext()
    endEditing(true)
    var action: [String: Any] = [
      "type": stopping ? "thread.stop" : "thread.answer", "threadId": threadId, "requestId": request.id,
    ]
    if !stopping {
      action["answers"] = Dictionary(
        request.questions.map { ($0.id, answer($0)) }, uniquingKeysWith: { first, _ in first })
    }
    Task {
      do {
        _ = try await model.request(action)
        UINotificationFeedbackGenerator().notificationOccurred(.success)
      } catch {
        host?.showProblem(error.localizedDescription)
        busy = false
        refreshNext()
      }
    }
  }
}

/// One answer to pick: its label, what it means, and a ring that fills when picked.
private final class OptionRow: UIControl {
  let label: String
  private let ring = UIImageView()

  var picked = false {
    didSet {
      ring.image = Tabler.image(picked ? "circle-check-filled" : "circle", size: 22)
      ring.tintColor = picked ? .label : .tertiaryLabel
      accessibilityTraits = picked ? [.button, .selected] : .button
    }
  }

  init(option: OptionView, traits: UITraitCollection) {
    label = option.label
    super.init(frame: .zero)
    let title = UILabel()
    title.text = option.label
    title.font = .app(.body, traits: traits)
    title.numberOfLines = 0
    let detail = UILabel()
    let codeSize = UIFont.preferredFont(forTextStyle: .caption1, compatibleWith: traits).pointSize
    detail.attributedText = InlineText.make(
      option.detail, font: .app(.footnote, traits: traits), color: .secondaryLabel,
      code: .monospacedSystemFont(ofSize: codeSize, weight: .regular))
    detail.numberOfLines = 0
    let words = UIStackView(arrangedSubviews: [title, detail])
    words.axis = .vertical
    words.spacing = 2
    ring.setContentHuggingPriority(.required, for: .horizontal)
    ring.setContentCompressionResistancePriority(.required, for: .horizontal)
    let row = UIStackView(arrangedSubviews: [words, ring])
    row.axis = .horizontal
    row.alignment = .firstBaseline
    row.spacing = 12
    row.isUserInteractionEnabled = false
    addPinned(row, insets: UIEdgeInsets(top: 14, left: 0, bottom: 14, right: 0))
    heightAnchor.constraint(greaterThanOrEqualToConstant: 52).isActive = true
    picked = false
    isAccessibilityElement = true
    accessibilityLabel = [option.label, option.detail].filter { !$0.isEmpty }.joined(separator: ", ")
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override var isHighlighted: Bool {
    didSet {
      UIView.animate(withDuration: isHighlighted ? 0.05 : 0.2) { self.alpha = self.isHighlighted ? 0.5 : 1 }
    }
  }
}

extension UIButton {
  /// A panel's one filled answer: the text's colour as the fill and the
  /// background's on it while it can be pressed; plain glass with a grey
  /// label while it waits. It is never disabled, which dims both into grey on
  /// grey; it takes no touch instead.
  func showAnswer(_ title: String, ready: Bool, traits: UITraitCollection) {
    var answer: UIButton.Configuration = ready ? .prominentGlass() : .glass()
    answer.buttonSize = .large
    answer.attributedTitle = AttributedString(
      title, attributes: AttributeContainer([.font: UIFont.app(.body, weight: .semibold, traits: traits)]))
    // Fixed colours: on the glass, dynamic ones turn into vibrancy and fade into the fill.
    answer.baseForegroundColor = (ready ? UIColor.systemBackground : .secondaryLabel).resolvedColor(with: traits)
    configuration = answer
    tintColor = .label
    isEnabled = true
    isUserInteractionEnabled = ready
    accessibilityTraits = ready ? .button : [.button, .notEnabled]
  }
}
