import Foundation

enum ComposerSwipe {
  static func isDown(_ movement: CGPoint) -> Bool {
    movement.y > abs(movement.x)
  }

  static func dismisses(translation: CGPoint, velocity: CGPoint) -> Bool {
    guard isDown(translation), velocity.y >= 0 else { return false }
    return translation.y >= 36 || (isDown(velocity) && velocity.y > 450)
  }
}

#if canImport(UIKit)
import PhotosUI
import UIKit

/// What the composer changes: a chat's setup, or the next new chat's.
struct SetupActions {
  var model: (_ sourceKey: String, _ model: String) -> Void
  var effort: (_ effort: String) -> Void
  /// A faster routing the model offers, or nil for the standard one.
  var tier: (_ tier: String?) -> Void
  var access: (_ mode: String) -> Void
}

/// A picture on its way to the computer, shown in the composer until it is sent.
struct PendingImage: Identifiable {
  let id = UUID()
  var image: UIImage
  var path: String?
  var failed = false
  var jpeg: Data?
  /// An icon in the picture's place until the computer sends the real one.
  var standIn = false
}

/// What the composer shows, as a chat or the new chat hands it over.
struct ComposerState: Equatable {
  var placeholder: String
  var setup: SetupView
  var running = false
  var enabled = false
  var draftOnly = false
  var queue: [QueuedView] = []
  var canSteer = false
}

/// Multiline input where Return on a physical keyboard sends the message,
/// while Shift+Return (and the on-screen touch keyboard) inserts a newline.
private final class ComposerTextView: UITextView {
  var pasteImage: ((UIImage) -> Void)?
  var acceptsPictures = false

  override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
    if action == #selector(paste(_:)), acceptsPictures, UIPasteboard.general.hasImages { return true }
    return super.canPerformAction(action, withSender: sender)
  }

  override func paste(_ sender: Any?) {
    if acceptsPictures, let images = UIPasteboard.general.images, !images.isEmpty {
      images.forEach { pasteImage?($0) }
    } else {
      super.paste(sender)
    }
  }

  var onHardwareReturn: (() -> Void)?

  override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
    var forwarded = Set<UIPress>()
    for press in presses {
      if shouldSend(for: press) {
        onHardwareReturn?()
      } else {
        forwarded.insert(press)
      }
    }
    if !forwarded.isEmpty {
      super.pressesBegan(forwarded, with: event)
    }
  }

  private func shouldSend(for press: UIPress) -> Bool {
    guard markedTextRange == nil, let key = press.key else { return false }
    guard key.keyCode == .keyboardReturnOrEnter || key.keyCode == .keypadEnter else { return false }
    return key.modifierFlags.intersection([.shift, .control, .alternate, .command]).isEmpty
  }
}

/// The input: what you type, what you attach, where it goes (the model and its
/// reasoning in one chip, access) and the button that sends or stops. It sits
/// on the bar's glass.
final class ComposerView: UIView, UITextViewDelegate, UIGestureRecognizerDelegate {
  private let model = AppModel.shared
  /// Where what is typed is kept while it is not sent.
  var draftKey: String {
    didSet {
      guard oldValue != draftKey else { return }
      Drafts.shared.flush(oldValue)
      mic.stop()
      commands.close()
      lease = Drafts.shared.claim(savedKey)
      inFlight = nil
      retry = nil
      checking = false
      querying = false
      restoring = true
      field.text = ""
      images = []
      imagesChanged()
      textChanged()
      restore()
    }
  }
  private let saveWarning = UILabel()
  private let actions: SetupActions
  private let onSend: (DraftSubmission) -> Void
  var onStop: () -> Void = {}
  /// The screen it sits on, to present pickers, the setup panel and problems from.
  weak var host: UIViewController?
  /// The setup as it is now, for the panel to follow while it is open.
  var liveSetup: () -> SetupView = { .empty }

  private var state: ComposerState
  private var images: [PendingImage] = []
  private var inFlight: Drafts.Snapshot?
  private var retry: DraftSubmission?
  private var checking = false
  private var querying = false
  private var sending: Bool { inFlight != nil }
  private var restoring = true
  /// Whose turn it is to keep this draft; another composer on the same one takes it over.
  private var lease: UUID
  private var savedKey: String { draftKey }
  private let commands = CommandPicker()
  private weak var setupRow: UIView?
  private weak var attachmentHolder: UIView?
  private lazy var mic = Dictation(field: field)

  private lazy var sendHolder: UIView = sendButton
  private let strip = ImageStripView()
  private let stripBox = UIView()
  private let field = ComposerTextView()
  private lazy var dismissPan = UIPanGestureRecognizer(target: self, action: #selector(pulledDown))
  private var panStart = CGPoint.zero
  private let placeholder = UILabel()
  private let attach = UIButton(type: .system)
  private let chip = SetupChip()
  private let access = UIButton(type: .system)
  private let sendButton = PressableButton(type: .custom)
  private var fieldHeight: NSLayoutConstraint!
  private var minimumFieldHeight: NSLayoutConstraint!
  private var fittedHeight: CGFloat = 0
  private lazy var photos = PhotoSource(composer: self)

  init(
    draftKey: String, state: ComposerState, actions: SetupActions,
    onSend: @escaping (DraftSubmission) -> Void
  ) {
    self.draftKey = draftKey
    lease = Drafts.shared.claim(draftKey)
    self.state = state
    self.actions = actions
    self.onSend = onSend
    super.init(frame: .zero)
    build()
    restore()
    show(state, force: true)
    textChanged()
    registerForTraitChanges([
      UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self, FontDesignTrait.self,
    ]) { (composer: ComposerView, _: UITraitCollection) in
      composer.applyFonts()
    }
    registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (composer: ComposerView, _: UITraitCollection) in
      composer.paint()
      composer.sendShown = nil
      composer.refreshSend()
    }
  }

  /// Puts the saved draft in the field, under anything typed before it was read.
  private func restore() {
    restoring = true
    let mine = lease
    Drafts.shared.read(savedKey) { [weak self] draft in
      guard let self, mine == self.lease, Drafts.shared.owns(self.savedKey, mine) else { return }
      var draft = draft
      self.inFlight = nil
      self.retry = nil
      self.checking = false
      if let send = draft.submission {
        if send.checking {
          self.inFlight = .init(text: send.text, images: Array(draft.images.prefix(send.stagedPhotos)), submission: send)
          draft.images = Array(draft.images.dropFirst(send.stagedPhotos))
          self.checking = true
        } else {
          self.retry = send
        }
      }
      let extra = self.field.text ?? ""
      let edited = !extra.isEmpty || !self.images.isEmpty
      if !draft.text.isEmpty {
        self.field.text = [draft.text, extra].filter { !$0.isEmpty }.joined(separator: "\n\n")
      }
      self.images = draft.images + self.images
      self.textChanged()
      self.imagesChanged()
      self.restoring = false
      if draft.uncertain { self.problem(UnconfirmedDelivery.message) }
      if edited || draft.uncertain { self.saveDraft() }
      self.checkDelivery()
      self.refreshSend()
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  /// The model capsule's and the access circle's height.
  static let control: CGFloat = 34

  private var trimmed: String { field.text.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var uploading: Bool { arriving > 0 || images.contains { $0.path == nil && $0.jpeg == nil && !$0.failed } }
  /// Pictures picked that the library has not handed over yet; one in iCloud can take a while.
  fileprivate var arriving = 0 {
    didSet { refreshSend() }
  }
  private var canSend: Bool {
    (state.enabled || state.draftOnly || (draftKey.hasPrefix("new:") && draftKey != "new:" && model.link?.phase != .open))
      && model.link?.paired == true && !restoring && !sending && !uploading
      && (images.isEmpty || state.setup.images && images.allSatisfy { $0.path != nil || $0.jpeg != nil })
      && (!trimmed.isEmpty || !images.isEmpty)
  }
  private var showsStop: Bool { state.running && trimmed.isEmpty && images.isEmpty }

  // MARK: Building

  private func build() {
    strip.onRetry = { [weak self] id in self?.upload(id) }
    strip.onMarkup = { [weak self] id in self?.markUp(id) }
    field.pasteImage = { [weak self] in self?.attach($0) }
    mic.problem = { [weak self] in self?.problem($0) }
    mic.availabilityChanged = { [weak self] in self?.refreshSend() }
    mic.changed = { [weak self] in
      self?.textChanged()
      self?.saveDraft()
    }
    commands.choose = { [weak self] range, text in
      guard let self, NSMaxRange(range) <= self.field.textStorage.length else { return }
      self.field.textStorage.replaceCharacters(in: range, with: text)
      self.field.selectedRange = NSRange(location: range.location + text.utf16.count, length: 0)
      self.textViewDidChange(self.field)
    }
    strip.onRemove = { [weak self] id in
      self?.images.removeAll { $0.id == id }
      self?.imagesChanged()
    }
    stripBox.addPinned(strip, insets: UIEdgeInsets(top: 12, left: 12, bottom: 0, right: 12))
    strip.heightAnchor.constraint(equalToConstant: 64).isActive = true

    field.backgroundColor = .clear
    field.textContainerInset = .zero
    field.textContainer.lineFragmentPadding = 0
    field.isScrollEnabled = false
    field.delegate = self
    field.onHardwareReturn = { [weak self] in self?.send() }
    field.adjustsFontForContentSizeCategory = false
    placeholder.textColor = .placeholderText
    placeholder.isUserInteractionEnabled = false
    let fieldBox = UIView()
    // One line sits in the middle of the 44-point capsule.
    fieldBox.addPinned(field, insets: UIEdgeInsets(top: 11, left: 16, bottom: 11, right: 6))
    fieldBox.addSubview(placeholder)
    placeholder.translatesAutoresizingMaskIntoConstraints = false
    fieldHeight = field.heightAnchor.constraint(equalToConstant: 22)
    fieldHeight.priority = .init(997)
    minimumFieldHeight = field.heightAnchor.constraint(greaterThanOrEqualToConstant: 22)
    NSLayoutConstraint.activate([
      minimumFieldHeight,
      fieldHeight,
      placeholder.leadingAnchor.constraint(equalTo: field.leadingAnchor),
      placeholder.trailingAnchor.constraint(lessThanOrEqualTo: field.trailingAnchor),
      placeholder.topAnchor.constraint(equalTo: field.topAnchor),
    ])

    attach.showsMenuAsPrimaryAction = true
    attach.preferredMenuElementOrder = .fixed
    attach.accessibilityLabel = "Attach"
    attach.menu = UIMenu(children: [
      UIDeferredMenuElement.uncached { [weak self] completion in completion(self?.attachMenu() ?? []) }
    ])

    chip.addAction(UIAction { [weak self] _ in self?.openSetup() }, for: .touchUpInside)

    access.showsMenuAsPrimaryAction = true
    access.preferredMenuElementOrder = .fixed
    access.menu = UIMenu(children: [
      UIDeferredMenuElement.uncached { [weak self] completion in completion(self?.accessMenu() ?? []) }
    ])

    sendButton.addAction(UIAction { [weak self] _ in self?.sendOrStop() }, for: .touchUpInside)

    let column = buildPieces(fieldBox)
    column.axis = .vertical
    addPinned(column)
    // The transcript's interactive dismissal cannot see touches on this bar.
    dismissPan.maximumNumberOfTouches = 1
    dismissPan.delegate = self
    field.panGestureRecognizer.require(toFail: dismissPan)
    stripBox.setHiddenIfChanged(true)
    applyFonts()
    paint()
  }

  func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
    guard field.isFirstResponder, let screen = host?.view,
      screen.keyboardLayoutGuide.layoutFrame.minY < screen.safeAreaLayoutGuide.layoutFrame.maxY,
      let hit = touch.view, !hit.isDescendant(of: commands)
    else { return false }
    // Decide at touch-down so a scroll that reaches the top stays a scroll.
    if hit.isDescendant(of: field), field.isScrollEnabled,
      field.contentOffset.y > -field.adjustedContentInset.top + 0.5 { return false }
    panStart = touch.location(in: nil)
    return true
  }

  // UIKit can recognize a quick flick in a single move, before it has a
  // velocity and after the finger has already travelled most of the way.
  private var panDistance: CGPoint {
    let point = dismissPan.location(in: nil)
    return CGPoint(x: point.x - panStart.x, y: point.y - panStart.y)
  }

  override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
    guard gestureRecognizer === dismissPan else { return super.gestureRecognizerShouldBegin(gestureRecognizer) }
    return ComposerSwipe.isDown(panDistance)
  }

  @objc private func pulledDown() {
    // Wait for release so the finger can turn back. The keyboard layout guide
    // takes the bar down with the keyboard in the same animation.
    guard dismissPan.state == .ended,
      ComposerSwipe.dismisses(translation: panDistance, velocity: dismissPan.velocity(in: nil))
    else { return }
    field.resignFirstResponder()
  }

  private func square(_ view: UIView, _ side: CGFloat) {
    view.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      view.widthAnchor.constraint(equalToConstant: side), view.heightAnchor.constraint(equalToConstant: side),
    ])
  }

  /// iOS 26's own way, as in Messages and Safari: separate pieces of glass.
  /// Attach in a round one beside the text's capsule, send inside it once
  /// there is something to send; the model's capsule and the access circle
  /// above them.
  private func buildPieces(_ fieldBox: UIView) -> UIStackView {
    func glass(radius: CGFloat?, interactive: Bool) -> UIVisualEffectView {
      let effect = UIGlassEffect(style: .regular)
      effect.isInteractive = interactive
      let view = UIVisualEffectView(effect: effect)
      view.cornerConfiguration = radius.map { .corners(radius: .fixed($0)) } ?? .capsule()
      return view
    }
    sendButton.layer.cornerRadius = 16
    square(sendButton, 32)

    let chipGlass = glass(radius: nil, interactive: true)
    chipGlass.contentView.addPinned(chip)
    chip.controlHeight.isActive = true
    let accessGlass = glass(radius: nil, interactive: true)
    accessGlass.contentView.addPinned(access)
    square(access, Self.control)
    let top = UIStackView(arrangedSubviews: [chipGlass, accessGlass, UIView()])
    top.spacing = 8
    top.axis = .horizontal
    top.alignment = .center

    let attachGlass = glass(radius: nil, interactive: true)
    attachGlass.contentView.addPinned(attach)
    square(attach, 44)
    let text = UIStackView(arrangedSubviews: [stripBox, fieldBox])
    text.axis = .vertical
    let sendBox = UIView()
    sendButton.hitInset = 6
    sendButton.translatesAutoresizingMaskIntoConstraints = false
    sendBox.addSubview(sendButton)
    // Held by its right edge: as the box folds away, the button fades where it
    // stands instead of sliding out past the glass.
    let lead = sendButton.leadingAnchor.constraint(equalTo: sendBox.leadingAnchor, constant: 6)
    lead.priority = .required - 1
    NSLayoutConstraint.activate([
      lead,
      sendButton.topAnchor.constraint(equalTo: sendBox.topAnchor, constant: 6),
      sendButton.trailingAnchor.constraint(equalTo: sendBox.trailingAnchor, constant: -6),
      sendButton.bottomAnchor.constraint(equalTo: sendBox.bottomAnchor, constant: -6),
    ])
    sendHolder = sendBox
    let width = mic.widthAnchor.constraint(equalToConstant: 44)
    width.priority = .required - 1
    width.isActive = true
    mic.heightAnchor.constraint(equalToConstant: 44).isActive = true
    let inside = UIStackView(arrangedSubviews: [text, mic, sendBox])
    inside.axis = .horizontal
    inside.alignment = .bottom
    let fieldGlass = glass(radius: 22, interactive: false)
    fieldGlass.contentView.addPinned(inside)
    fieldGlass.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    let bottom = UIStackView(arrangedSubviews: [attachGlass, fieldGlass])
    bottom.axis = .horizontal
    bottom.alignment = .bottom
    bottom.spacing = 8

    setupRow = top
    attachmentHolder = attachGlass
    saveWarning.font = .preferredFont(forTextStyle: .footnote)
    saveWarning.adjustsFontForContentSizeCategory = true
    saveWarning.textColor = .systemRed
    saveWarning.numberOfLines = 0
    saveWarning.isHidden = true
    let column = UIStackView(arrangedSubviews: [saveWarning, commands, top, bottom])
    column.spacing = 8
    return column
  }

  /// Colours drawn as they are, resolved for light or dark: on the glass,
  /// dynamic ones turn into vibrancy and lose their tone.
  private func paint() {
    let traits = traitCollection
    attach.setImage(
      Tabler.image("plus", size: 21).withTintColor(UIColor.label.resolvedColor(with: traits), renderingMode: .alwaysOriginal),
      for: .normal)
    chip.paint(traits)
    refreshAccess()
  }

  private func applyFonts() {
    let font = UIFont.app(.body, traits: traitCollection)
    field.font = font
    field.textColor = .label
    placeholder.font = font
    chip.applyFonts(traitCollection)
    textChanged()
  }

  // MARK: State

  /// Takes what the chat or new chat says now.
  func show(_ next: ComposerState, force: Bool = false) {
    guard force || next != state else { return }
    state = next
    placeholder.text = next.placeholder
    // While the chat cannot take a change (its link is down, or its first message is on the way)
    // the row stays as it was and rests: taken away and put back, it moved the whole bar.
    setupRow?.setHiddenIfChanged(next.draftOnly && next.setup.model == nil && next.setup.sourceName == nil)
    if let setupRow, setupRow.isUserInteractionEnabled == next.draftOnly {
      setupRow.isUserInteractionEnabled = !next.draftOnly
      let resting = next.draftOnly && !next.enabled
      UIView.animate(withDuration: 0.25, delay: resting ? 1 : 0, options: [.beginFromCurrentState, .allowUserInteraction]) {
        setupRow.alpha = resting ? 0.4 : 1
      }
    }
    attachmentHolder?.setHiddenIfChanged(false)
    field.acceptsPictures = next.setup.images
    attach.setHiddenIfChanged(!next.setup.images)
    updateCommands()
    refreshChip()
    refreshAccess()
    refreshSend()
  }

  /// UIKit runs this again when the catalog changes: the chip names the
  /// model's levels and the access menu its modes from it.
  override func updateProperties() {
    super.updateProperties()
    _ = model.catalog
    let failures = Drafts.shared.failures
    let notesFailed = failures.contains("review:" + savedKey)
    saveWarning.text = (notesFailed ? "Review notes not saved." : "Draft not saved.")
      + " Keep Syntax open and check available storage."
    saveWarning.setHiddenIfChanged(!notesFailed && !failures.contains(savedKey))
    _ = model.commandRevision
    _ = model.link
    checkDelivery()
    updateCommands()
    refreshSend()
    refreshChip()
  }

  private func refreshChip() {
    let setup = state.setup
    let efforts = model.catalog.source(setup.sourceKey)?.models.first { $0.id == setup.model }?.efforts ?? []
    let name = setup.modelName ?? setup.sourceName ?? "Model"
    chip.show(
      mark: setup.mark ?? "custom", name: name, fast: setup.tier != nil, effort: efforts.isEmpty ? nil : setup.effortLabel)
    chip.accessibilityLabel = [name, setup.tierName, efforts.isEmpty ? nil : setup.effortLabel]
      .compactMap { $0 }.joined(separator: ", ")
  }

  private func refreshAccess() {
    // The desktop's icon for each level, coloured where it reaches further than asking.
    let symbol: String
    let ink: UIColor
    switch state.setup.access {
    case "ask": (symbol, ink) = ("shield-question", ComposerInk.glyph)
    case "auto": (symbol, ink) = ("shield-check", ComposerInk.glyph)
    case "auto-review": (symbol, ink) = ("scan-eye", ComposerInk.review)
    case "full": (symbol, ink) = ("lock-open", ComposerInk.danger)
    default: (symbol, ink) = ("shield", ComposerInk.glyph)
    }
    access.setImage(
      Tabler.image(symbol, size: 18).withTintColor(ink.resolvedColor(with: traitCollection), renderingMode: .alwaysOriginal),
      for: .normal)
    access.accessibilityLabel = "Access: \(state.setup.accessTitle)"
  }

  private var sendShown: (stop: Bool, active: Bool, offline: Bool)?

  private func refreshSend() {
    mic.setHiddenIfChanged(state.draftOnly || restoring || !mic.available || !(field.text.isEmpty || field.isFirstResponder || mic.active))
    let offline = model.link?.phase != .open && showsStop
    let stop = showsStop && !offline
    let active = stop || canSend
    var options: [UIMenuElement] = []
    if state.running && canSend {
      options.append(UIAction(title: "Add to Queue") { [weak self] _ in self?.sendImmediately = false; self?.send() })
      if state.canSteer {
        options.append(UIAction(title: "Send Now") { [weak self] _ in
          guard let self, canSend, model.link?.phase == .open else { return }
          sendImmediately = true
          send()
        })
      }
    }
    if canSend, let source = state.setup.sourceKey, model.area("queuePlans", as: [String].self)?.contains(source) == true {
      options.append(UIAction(title: "Plan First") { [weak self] _ in
        guard let self, canSend else { return }
        planFirst = true
        send()
      })
    }
    sendButton.menu = options.isEmpty ? nil : UIMenu(children: options)
    // The offline glyph is tappable so it can explain how to send this draft.
    sendButton.isUserInteractionEnabled = active || offline
    sendButton.accessibilityTraits = active || offline ? .button : [.button, .notEnabled]
    sendButton.accessibilityLabel = offline ? "Computer offline. Reconnect to send." : stop ? "Stop" : "Send"
    guard sendShown?.stop != stop || sendShown?.active != active || sendShown?.offline != offline else { return }
    let first = sendShown == nil
    sendShown = (stop, active, offline)
    // Fixed colours, the glyph drawn in its own: on the glass, tinted ones turn into muted vibrancy.
    let traits = traitCollection
    let glyph = Tabler.image(offline ? "wifi-off" : stop ? "player-stop-filled" : "arrow-up", size: stop ? 14 : 19)
      .withTintColor(UIColor.systemBackground.resolvedColor(with: traits), renderingMode: .alwaysOriginal)
    let apply = {
      self.sendButton.setImage(glyph, for: .normal)
      self.sendButton.backgroundColor = offline ? .secondaryLabel : .label
      // It shows only when there is something to send or stop.
      self.sendHolder.setHiddenIfChanged(!active && !offline)
      self.sendHolder.alpha = active || offline ? 1 : 0
      self.window?.layoutIfNeeded()
    }
    if first || window == nil || UIAccessibility.isReduceMotionEnabled {
      apply()
    } else {
      UIView.animate(springDuration: 0.22, bounce: 0.15, animations: apply)
    }
  }

  // MARK: Typing

  func textViewDidChange(_ textView: UITextView) {
    mic.userEdited()
    saveDraft()
    textChanged()
  }

  private func saveDraft() {
    guard !restoring, Drafts.shared.owns(savedKey, lease) else { return }
    Drafts.shared.save(savedKey, snapshot())
  }

  private func snapshot() -> Drafts.Snapshot {
    return .init(text: field.text ?? "", images: (inFlight?.images ?? []) + images,
      submission: inFlight?.submission ?? (inFlight == nil && retry?.matches(trimmed, images.compactMap(\.path)) == true ? retry : nil))
  }

  private enum UnconfirmedDelivery {
    static let message = "Check the chat on your computer. Syntax could not confirm delivery."
  }

  private func checkDelivery() {
    guard checking, !querying, model.link?.phase == .open, let send = inFlight?.submission,
      Drafts.shared.owns(savedKey, lease) else { return }
    querying = true
    let mine = lease
    Task {
      defer { if lease == mine { querying = false } }
      do {
        guard lease == mine, Drafts.shared.owns(savedKey, mine) else { return }
        let received = try await Drafts.shared.check(send)
        guard lease == mine, Drafts.shared.owns(savedKey, mine), inFlight?.submission == send else { return }
        checking = false
        finish(received)
        if received == nil { problem(UnconfirmedDelivery.message) }
      } catch {
        // A dropped read is safe to repeat when the link opens again.
        if model.link?.phase == .open, lease == mine { problem(error.localizedDescription) }
      }
    }
  }

  private func finish(_ received: Bool?) {
    guard let sent = inFlight else { return }
    inFlight = nil
    retry = nil
    if received != true {
      if received == false {
        retry = sent.submission
        retry?.checking = false
      }
      images = sent.images + images
      setText([sent.text, field.text ?? ""].filter { !$0.isEmpty }.joined(separator: "\n\n"))
      imagesChanged()
    }
    saveDraft()
    Drafts.shared.flush(savedKey)
    refreshSend()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      dismissPan.view?.removeGestureRecognizer(dismissPan)
      mic.stop()
      commands.close()
      Drafts.shared.flush(savedKey)
    } else {
      // Include the Review chip and its gap in a chat. New Chat has just
      // the composer. A decision replacing it keeps its own gestures.
      let bar: UIView = superview(of: ChatBarView.self) ?? self
      bar.addGestureRecognizer(dismissPan)
      mic.check()
      // Back on screen after another composer kept this draft: take up what that one left.
      if !Drafts.shared.owns(savedKey, lease) {
        lease = Drafts.shared.claim(savedKey)
        images = []
        field.text = ""
        restore()
      }
    }
  }

  func textViewDidBeginEditing(_ textView: UITextView) {
    textView.accessibilityCustomActions = [
      UIAccessibilityCustomAction(name: "Hide Keyboard") { [weak textView] _ in
        textView?.resignFirstResponder() ?? false
      }
    ]
    mic.check()
    refreshSend()
    updateCommands()
  }

  func textViewDidEndEditing(_ textView: UITextView) {
    textView.accessibilityCustomActions = nil
    mic.stop()
    commands.close()
    refreshSend()
  }

  func textViewDidChangeSelection(_ textView: UITextView) {
    mic.selectionChanged()
    updateCommands()
  }

  private func updateCommands() {
    if state.draftOnly || mic.active { commands.close(); return }
    commands.update(field, source: state.setup.sourceKey, key: draftKey)
  }

  private var laidOutWidth: CGFloat = 0

  override func layoutSubviews() {
    super.layoutSubviews()
    if field.bounds.width != laidOutWidth {
      laidOutWidth = field.bounds.width
      textChanged()
    }
    let scroll = fittedHeight > field.bounds.height + 0.5
    if field.isScrollEnabled != scroll { field.isScrollEnabled = scroll }
  }

  /// One to seven lines tall; past seven it scrolls.
  private func textChanged() {
    placeholder.setHiddenIfChanged(!field.text.isEmpty)
    updateCommands()
    refreshSend()
    guard let font = field.font else { return }
    let width = field.bounds.width > 0 ? field.bounds.width : 300
    let fits = ceil(field.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height)
    let line = ceil(font.lineHeight)
    let most = ceil(font.lineHeight * 7)
    let height = min(max(fits, line), most)
    fittedHeight = fits
    minimumFieldHeight.constant = line
    setNeedsLayout()
    if fieldHeight.constant != height {
      fieldHeight.constant = height
      if window != nil && !UIAccessibility.isReduceMotionEnabled {
        UIView.animate(withDuration: 0.15) { self.window?.layoutIfNeeded() }
      }
    }
  }

  func insert(_ text: String) {
    guard !text.isEmpty else { return }
    let current = field.text ?? ""
    let gap = current.isEmpty || current.hasSuffix("\n\n") ? "" : current.hasSuffix("\n") ? "\n" : "\n\n"
    setText(current + gap + text)
    field.selectedRange = NSRange(location: field.text.utf16.count, length: 0)
    focus()
    field.scrollRangeToVisible(field.selectedRange)
  }

  func quote(_ text: String) {
    insert(text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline)
      .map { "> " + $0 }.joined(separator: "\n") + "\n\n")
  }

  func focus() {
    field.becomeFirstResponder()
  }

  // MARK: Sending

  private func sendOrStop() {
    guard !showsStop || model.link?.phase == .open else {
      problem("Reconnect to stop this turn.")
      return
    }
    if showsStop {
      mic.stop()
      UIImpactFeedbackGenerator(style: .rigid).impactOccurred()
      onStop()
    } else {
      send()
    }
  }

  private var sendImmediately: Bool?
  private var planFirst = false

  func send() {
    guard canSend else { return }
    mic.stop()
    Drafts.shared.flush(savedKey)
    let value = trimmed
    let kept = images
    let paths = kept.compactMap(\.path)
    for image in kept {
      if let path = image.path { model.images[path] = image.image }
    }
    let key = savedKey
    let mine = lease
    guard let owner = Drafts.shared.computer, Drafts.shared.owns(key, mine) else { return }
    let previous = retry.flatMap { $0.matches(value, paths) ? $0 : nil }
    let send = DraftSubmission(id: previous?.id ?? "local:" + UUID().uuidString,
      threadId: previous?.threadId ?? (key.hasPrefix("new:") ? "" : key),
      key: key, text: value, paths: paths, photoCount: kept.count)
    let setup = state.setup
    let parent = PhoneQueue.shared.newChat(key)
    let prompt = WaitingPrompt(id: send.id, key: parent?.key ?? key, threadId: parent == nil ? send.threadId : "", text: value,
      pictures: kept.map { .init(upload: UUID(), bytes: $0.jpeg ?? Data(), path: $0.path) },
      source: setup.sourceKey ?? "", model: setup.model ?? "", effort: setup.effort ?? "",
      tier: setup.tier ?? "", access: setup.access, isolate: parent?.isolate ?? model.newChat.isolate, plan: planFirst,
      chatTitle: model.chats.chats.first(where: { $0.id == key })?.title,
      conversation: parent?.group ?? (send.threadId.isEmpty ? send.id : nil), created: Date.now.timeIntervalSince1970 * 1000,
      sourceName: setup.sourceName, modelName: setup.modelName, mark: setup.mark)
    for (picture, image) in zip(prompt.pictures, kept) {
      model.images[picture.path ?? picture.upload.uuidString] = image.image
    }
    let steer = state.running && state.canSteer &&
      (sendImmediately ?? (model.area("whileWorking", as: String.self) == "now"))
    sendImmediately = nil
    planFirst = false
    inFlight = .init(text: field.text, images: kept, submission: send)
    images = []
    setText("")
    imagesChanged()
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
    Task {
      defer { Drafts.shared.finishedSending(key) }
      do {
        guard lease == mine, Drafts.shared.owns(key, mine) else { return }
        try await Drafts.shared.stage(key, snapshot(), lease: mine)
        try await PhoneQueue.shared.append(prompt, owner: owner, steer: steer)
        guard lease == mine, Drafts.shared.owns(key, mine) else { return }
        finish(true)
        onSend(send)
      } catch {
        guard lease == mine, Drafts.shared.owns(key, mine) else { return }
        if (error as? ActionError)?.message == "submission_unconfirmed" {
          checking = true
          checkDelivery()
          return
        }
        finish(false)
        problem(error.localizedDescription)
        UINotificationFeedbackGenerator().notificationOccurred(.error)
      }
    }
  }

  private func setText(_ text: String) {
    mic.stop()
    field.text = text
    saveDraft()
    textChanged()
  }

  private func problem(_ message: String) {
    host?.showProblem(message)
  }

  // MARK: Pictures

  private func attachMenu() -> [UIMenuElement] {
    var items = [
      UIAction(title: "Photo Library", image: Tabler.image("photo")) { [weak self] _ in self?.photos.pickFromLibrary() }
    ]
    if UIImagePickerController.isSourceTypeAvailable(.camera) {
      items.append(UIAction(title: "Take Photo", image: Tabler.image("camera")) { [weak self] _ in self?.photos.takePhoto() })
    }
    return items
  }

  func attach(_ image: UIImage) {
    guard state.setup.images else { return problem("Choose a model that accepts pictures.") }
    guard images.count < 8 else { return problem("Attach up to eight pictures at once.") }
    let pending = PendingImage(image: image)
    images.append(pending)
    upload(pending.id)
  }

  private func markUp(_ id: UUID) {
    guard let pending = images.first(where: { $0.id == id }) else { return }
    guard !pending.standIn else { return problem("This picture is still on your computer. Try again in a moment.") }
    let editor = MarkupController(image: pending.image) { [weak self] image, notes in
      guard let self, let index = self.images.firstIndex(where: { $0.id == id }) else { return }
      let replacement = PendingImage(image: image)
      self.images[index] = replacement
      self.upload(replacement.id)
      if let notes { self.insert(notes) }
    }
    editor.modalPresentationStyle = .fullScreen
    host?.present(editor, animated: true)
  }

  private func upload(_ id: UUID) {
    guard let index = images.firstIndex(where: { $0.id == id }) else { return }
    images[index].failed = false
    let pending = images[index]
    imagesChanged()
    Task { [weak self] in
      let data = await Task.detached(priority: .userInitiated) {
        pending.jpeg ?? pending.image.scaledForUpload().jpegData(compressionQuality: 0.8)
      }.value
      guard let self, Drafts.shared.owns(savedKey, lease),
        let index = images.firstIndex(where: { $0.id == id }) else { return }
      images[index].jpeg = data
      if let data, let scaled = UIImage(data: data) { images[index].image = scaled }
      images[index].failed = data == nil
      imagesChanged()
    }
  }

  fileprivate func couldNotRead() {
    problem("That picture could not be read.")
  }

  private func imagesChanged() {
    saveDraft()
    strip.show(images)
    let hidden = images.isEmpty
    if stripBox.isHidden != hidden {
      stripBox.setHiddenIfChanged(hidden)
      if window != nil {
        UIView.animate(springDuration: 0.3, bounce: 0) { self.window?.layoutIfNeeded() }
      }
    }
    refreshSend()
  }

  // MARK: Setup

  private func openSetup() {
    UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 0.6)
    // The keyboard goes away before the panel covers it.
    endEditing(true)
    let panel = SetupPanelController(setup: liveSetup, actions: actions)
    if traitCollection.userInterfaceIdiom == .pad, traitCollection.horizontalSizeClass == .regular {
      panel.modalPresentationStyle = .popover
      panel.popoverPresentationController?.sourceView = chip
      panel.popoverPresentationController?.sourceRect = chip.bounds
    }
    host?.present(panel, animated: panel.modalPresentationStyle == .popover)
  }

  private func accessMenu() -> [UIMenuElement] {
    let setup = state.setup
    let levels = model.catalog.source(setup.sourceKey)?.access ?? []
    let items = levels.map { level in
      let action = UIAction(title: level.title, state: setup.access == level.mode ? .on : .off) { [weak self] _ in
        self?.actions.access(level.mode)
      }
      action.subtitle = level.detail
      return action
    }
    return [UIMenu(title: "Access", options: .displayInline, children: items)]
  }
}

/// The model in its glass capsule: the provider's logo, the model's name, a
/// bolt for a faster tier, the reasoning level and a chevron. It opens the
/// panel that changes them.
private final class SetupChip: UIControl {
  lazy var controlHeight = heightAnchor.constraint(equalToConstant: ComposerView.control)
  private let mark = ProviderMarkView()
  private let name = UILabel()
  private let fast = UIImageView()
  private let effort = UILabel()
  private let chevron = UIImageView()

  override init(frame: CGRect) {
    super.init(frame: frame)
    name.lineBreakMode = .byTruncatingTail
    name.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    for fixed in [mark, fast, effort, chevron] as [UIView] {
      fixed.setContentCompressionResistancePriority(.required, for: .horizontal)
      fixed.setContentHuggingPriority(.required, for: .horizontal)
    }
    NSLayoutConstraint.activate([
      mark.widthAnchor.constraint(equalToConstant: 14),
      mark.heightAnchor.constraint(equalToConstant: 14),
    ])
    let row = UIStackView(arrangedSubviews: [mark, name, fast, effort, chevron])
    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 5
    row.isUserInteractionEnabled = false
    row.translatesAutoresizingMaskIntoConstraints = false
    addSubview(row)
    NSLayoutConstraint.activate([
      row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 13),
      row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -11),
      row.centerYAnchor.constraint(equalTo: centerYAnchor),
    ])
    setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
    isAccessibilityElement = true
    accessibilityTraits = .button
    accessibilityHint = "Changes the model and how hard it thinks"
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  /// `traits` come from the composer: inside its trait change, this view's own are not updated yet.
  func applyFonts(_ traits: UITraitCollection) {
    let font = UIFont.app(.subheadline, weight: .medium, traits: traits)
    name.font = font
    effort.font = font
    controlHeight.constant = max(ComposerView.control, ceil(font.lineHeight) + 8)
  }

  func paint(_ traits: UITraitCollection) {
    let ink = UIColor.label.resolvedColor(with: traits)
    name.textColor = ink
    effort.textColor = UIColor.secondaryLabel.resolvedColor(with: traits)
    mark.tintColor = ink
    fast.image = Tabler.image("bolt", size: 13).withTintColor(ink, renderingMode: .alwaysOriginal)
    chevron.image = Tabler.image("chevron-down", size: 13)
      .withTintColor(UIColor.tertiaryLabel.resolvedColor(with: traits), renderingMode: .alwaysOriginal)
  }

  func show(mark logo: String, name text: String, fast faster: Bool, effort label: String?) {
    mark.mark = logo
    name.text = text
    fast.setHiddenIfChanged(!faster)
    effort.text = label
    effort.setHiddenIfChanged(label == nil)
  }

  override var isHighlighted: Bool {
    didSet {
      UIView.animate(withDuration: isHighlighted ? 0.05 : 0.2) { self.alpha = self.isHighlighted ? 0.5 : 1 }
    }
  }
}

/// The composer's colours, the access ones the desktop's.
enum ComposerInk {
  /// The controls' icons: the desktop's text colour mixed a little toward its secondary one.
  static let glyph = UIColor {
    $0.userInterfaceStyle == .dark ? UIColor(white: 0.8, alpha: 1) : UIColor(red: 0.2, green: 0.2, blue: 0.22, alpha: 1)
  }
  /// Auto-review and full access, in the desktop's colours for them.
  static let review = UIColor { $0.userInterfaceStyle == .dark ? UIColor(rgb: 0x65B8FF) : UIColor(rgb: 0x2D72DC) }
  static let danger = UIColor { $0.userInterfaceStyle == .dark ? UIColor(rgb: 0xFE8549) : UIColor(rgb: 0xEF4D05) }
}

extension UIColor {
  convenience init(rgb: UInt32) {
    self.init(
      red: CGFloat((rgb >> 16) & 0xFF) / 255, green: CGFloat((rgb >> 8) & 0xFF) / 255, blue: CGFloat(rgb & 0xFF) / 255,
      alpha: 1)
  }
}

/// A button that gives a little under the finger, as iOS's own buttons do.
final class PressableButton: UIButton {
  var hitInset: CGFloat = 0

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    guard hitInset > 0 else { return super.point(inside: point, with: event) }
    return bounds.insetBy(dx: -hitInset, dy: -hitInset).contains(point)
  }

  override var isHighlighted: Bool {
    didSet {
      UIView.animate(springDuration: 0.18, bounce: 0) {
        self.transform = self.isHighlighted ? CGAffineTransform(scaleX: 0.9, y: 0.9) : .identity
      }
    }
  }
}

/// The photo library and the camera, handing the composer what was picked.
@MainActor
private final class PhotoSource: NSObject, PHPickerViewControllerDelegate, UIImagePickerControllerDelegate,
  UINavigationControllerDelegate
{
  private weak var composer: ComposerView?

  init(composer: ComposerView) {
    self.composer = composer
  }

  func pickFromLibrary() {
    var configuration = PHPickerConfiguration()
    configuration.selectionLimit = 8
    configuration.selection = .ordered
    configuration.filter = .images
    let picker = PHPickerViewController(configuration: configuration)
    picker.delegate = self
    composer?.host?.present(picker, animated: true)
  }

  func takePhoto() {
    let picker = UIImagePickerController()
    picker.sourceType = .camera
    picker.delegate = self
    picker.modalPresentationStyle = .fullScreen
    composer?.host?.present(picker, animated: true)
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    // Keep the order the user picked, even if a photo has to come from iCloud.
    composer?.arriving += results.count
    Task { @MainActor [weak composer] in
      for result in results {
        defer { composer?.arriving -= 1 }
        let provider = result.itemProvider
        guard provider.canLoadObject(ofClass: UIImage.self) else {
          composer?.couldNotRead()
          continue
        }
        let image: UIImage? = await withCheckedContinuation { continuation in
          provider.loadObject(ofClass: UIImage.self) { object, _ in
            continuation.resume(returning: object as? UIImage)
          }
        }
        if let image { composer?.attach(image) } else { composer?.couldNotRead() }
      }
    }
  }

  func imagePickerController(
    _ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
  ) {
    if let image = info[.originalImage] as? UIImage { composer?.attach(image) }
    picker.dismiss(animated: true)
  }

  func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
    picker.dismiss(animated: true)
  }
}

/// The pictures waiting to go with the message, each with a way to take it back.
private final class ImageStripView: UIScrollView {
  var onRetry: (UUID) -> Void = { _ in }
  var onMarkup: (UUID) -> Void = { _ in }
  var onRemove: (UUID) -> Void = { _ in }
  private let row = UIStackView()
  private var thumbs: [UUID: ImageThumb] = [:]

  override init(frame: CGRect) {
    super.init(frame: frame)
    showsHorizontalScrollIndicator = false
    alwaysBounceHorizontal = false
    row.axis = .horizontal
    row.spacing = 8
    row.alignment = .bottom
    row.translatesAutoresizingMaskIntoConstraints = false
    addSubview(row)
    NSLayoutConstraint.activate([
      row.leadingAnchor.constraint(equalTo: contentLayoutGuide.leadingAnchor),
      row.trailingAnchor.constraint(equalTo: contentLayoutGuide.trailingAnchor, constant: -5),
      row.topAnchor.constraint(equalTo: contentLayoutGuide.topAnchor, constant: 5),
      row.bottomAnchor.constraint(equalTo: contentLayoutGuide.bottomAnchor),
      row.heightAnchor.constraint(equalTo: frameLayoutGuide.heightAnchor, constant: -5),
    ])
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func show(_ images: [PendingImage]) {
    let keep = Set(images.map(\.id))
    for (id, thumb) in thumbs where !keep.contains(id) {
      thumb.removeFromSuperview()
      thumbs[id] = nil
    }
    for (index, pending) in images.enumerated() {
      let thumb = thumbs[pending.id] ?? {
        let made = ImageThumb()
        made.onRetry = { [weak self, id = pending.id] in self?.onRetry(id) }
        made.onMarkup = { [weak self, id = pending.id] in self?.onMarkup(id) }
        made.onRemove = { [weak self, id = pending.id] in self?.onRemove(id) }
        thumbs[pending.id] = made
        return made
      }()
      thumb.show(pending)
      if row.arrangedSubviews.firstIndex(of: thumb) != index {
        row.removeArrangedSubview(thumb)
        row.insertArrangedSubview(thumb, at: min(index, row.arrangedSubviews.count))
      }
    }
  }
}

private final class ImageThumb: UIView {
  var onRetry: () -> Void = {}
  var onMarkup: () -> Void = {}
  var onRemove: () -> Void = {}
  private let picture = UIImageView()
  private let veil = UIVisualEffectView(effect: UIBlurEffect(style: .systemUltraThinMaterial))
  private let spinner = UIActivityIndicatorView(style: .medium)
  private let remove = UIButton(type: .custom)

  override init(frame: CGRect) {
    super.init(frame: frame)
    picture.contentMode = .scaleAspectFill
    picture.clipsToBounds = true
    picture.layer.cornerRadius = 14
    picture.layer.cornerCurve = .continuous
    addPinned(picture)
    veil.layer.cornerRadius = 14
    veil.layer.cornerCurve = .continuous
    veil.clipsToBounds = true
    addPinned(veil)
    spinner.transform = CGAffineTransform(scaleX: 0.8, y: 0.8)
    veil.contentView.addPinned(spinner)
    remove.showsMenuAsPrimaryAction = true
    remove.tintColor = .label
    addPinned(remove)
    widthAnchor.constraint(equalToConstant: 58).isActive = true
    heightAnchor.constraint(equalToConstant: 58).isActive = true
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func show(_ pending: PendingImage) {
    picture.image = pending.image
    let uploading = pending.path == nil && pending.jpeg == nil
    veil.setHiddenIfChanged(!uploading)
    spinner.setAnimating(uploading && !pending.failed)
    remove.setImage(pending.failed ? Tabler.image("refresh", size: 22) : nil, for: .normal)
    remove.accessibilityLabel = pending.failed ? "Upload failed. Picture options" :
      uploading ? "Uploading picture" : "Picture options"
    var actions: [UIMenuElement] = []
    if pending.failed {
      actions.append(UIAction(title: "Retry Upload") { [weak self] _ in self?.onRetry() })
    }
    actions.append(UIAction(title: "Mark Up") { [weak self] _ in self?.onMarkup() })
    actions.append(UIAction(title: "Remove", attributes: .destructive) { [weak self] _ in self?.onRemove() })
    remove.menu = UIMenu(children: actions)
  }
}

extension UIImage {
  /// At most 2048 pixels on the long side: plenty for an agent to read, quick to send.
  func scaledForUpload(maxSide: CGFloat = 2048) -> UIImage {
    let longest = max(size.width, size.height)
    guard longest * self.scale > maxSide else { return self }
    let scale = maxSide / longest
    let target = CGSize(width: size.width * scale, height: size.height * scale)
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    return UIGraphicsImageRenderer(size: target, format: format).image { _ in
      draw(in: CGRect(origin: .zero, size: target))
    }
  }
}

extension UIView {
  /// Adds `view` filling this one, inset by `insets`.
  func addPinned(_ view: UIView, insets: UIEdgeInsets = .zero) {
    view.translatesAutoresizingMaskIntoConstraints = false
    addSubview(view)
    NSLayoutConstraint.activate([
      view.leadingAnchor.constraint(equalTo: leadingAnchor, constant: insets.left),
      view.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -insets.right),
      view.topAnchor.constraint(equalTo: topAnchor, constant: insets.top),
      view.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -insets.bottom),
    ])
  }

  /// The nearest view of `type` this one sits in, itself included.
  func superview<T: UIView>(of type: T.Type) -> T? {
    var current: UIView? = self
    while let view = current {
      if let match = view as? T { return match }
      current = view.superview
    }
    return nil
  }
}

final class QueueOverview: FormController {
  struct Remote: Decodable {
    struct Prompt: Decodable { let id, text: String }
    let items: [Prompt]
    let canSteer: Bool?
    let held: Bool?
    let resetAt: Double?
    let scheduled: Bool?
  }
  static func caption(name: String, held: Bool, at: Double?) -> String {
    if let at {
      let time = Date(timeIntervalSince1970: at / 1000).formatted(date: .omitted, time: .shortened)
      return "On " + name + " · Continues at " + time
    }
    return "On " + name + (held ? " · Paused" : " · Goes when this turn ends")
  }

  static var queues: [String: Remote] {
    AppModel.shared.area("queues", as: [String: Remote].self) ?? [:]
  }
  static var count: Int {
    Set(queues.values.flatMap { $0.items.map(\.id) } + PhoneQueue.shared.items.map(\.id)).count
      + PhoneQueue.shared.inactive.values.reduce(0) { $0 + $1.count }
  }

  override func viewDidLoad() {
    title = "Queue"
    super.viewDidLoad()
    navigationItem.leftBarButtonItem = UIBarButtonItem(
      systemItem: .close, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
    NotificationCenter.default.addObserver(self, selector: #selector(refreshQueue), name: PhoneQueue.changed, object: nil)
  }
  @objc private func refreshQueue() { reload() }

  override func sections() -> [Section] {
    let remote = Self.queues
    let phone = PhoneQueue.shared
    let name = model.link?.computerName ?? "computer"
    let local = Dictionary(grouping: phone.items, by: \.group)
    let groups = Set(remote.keys).union(local.keys)
    var other: [Section] = []
    for computer in model.link?.computers ?? [] {
      guard let prompts = phone.inactive[computer.key] else { continue }
      let conversations = Dictionary(grouping: prompts, by: \.group)
      for key in conversations.keys.sorted() {
        guard let group = conversations[key], let first = group.first else { continue }
        let rows = group.map { prompt in
          row(computer.key + prompt.id, prompt.text.isEmpty ? "Picture" : prompt.text, disclosure: true) { [weak self] in
            self?.dismiss(animated: true) { AppModel.shared.send(["type": "computer.switch", "key": computer.key]) }
          }
        }
        let title = first.chatTitle ?? String(first.text.prefix(50))
        other.append(Section(id: "computer:" + computer.key + key, header: title + " · " + String(group.count),
          footer: "On this phone · Switch to " + computer.name + " to send", rows: rows))
      }
    }
    if groups.isEmpty && other.isEmpty {
      if !phone.ready {
        return [Section(id: "unavailable", rows: [noteRow("unavailable", "Waiting messages are not available yet.")])]
      }
      return [Section(id: "empty", rows: [noteRow("nothing", model.link?.phase == .open ?
        "No messages waiting." : "No messages on this phone. Reconnect to check the computer.")])]
    }
    return other + groups.sorted().map { key in
      let chat = model.chats.chats.first { $0.id == key }
      let queue = remote[key]
      let saved = local[key] ?? []
      let title = chat?.title ?? saved.first?.shortTitle ?? "Chat"
      var rows = (queue?.items ?? []).map { item in
        row(key + item.id, item.text.isEmpty ? "Picture" : item.text, disclosure: true) { [weak self] in
          // A sheet over the iPad sidebar can already have this chat open beside it.
          guard let navigation = AppNavigation.current else { return }
          let computer = AppModel.shared.link?.computerKey
          self?.dismiss(animated: true) { [weak navigation] in
            guard let navigation, navigation === AppNavigation.current,
              AppModel.shared.link?.computerKey == computer else { return }
            navigation.open(.chat(key), showQueue: true)
          }
        }
      }
      var states: [String] = []
      if let queue, !queue.items.isEmpty {
        states.append(Self.caption(name: name, held: queue.held == true, at: queue.scheduled == true ? queue.resetAt : nil))
      }
      let pending = saved.filter { item in queue?.items.contains(where: { $0.id == item.id }) != true }
      for item in pending {
        let detail = item.problem.map { "Could not send. " + $0 } ?? (phone.active == item.id ? "Sending" : nil)
        let text = item.text.isEmpty ? "Picture" : item.text
        let inspect: () -> Void = { [weak self] in self?.inspect(item) }
        rows.append(detail.map { subtitleRow("local:" + item.id, text, detail: $0, action: inspect) }
          ?? row("local:" + item.id, text, disclosure: true, action: inspect))
      }
      let count = rows.count
      if !pending.isEmpty {
        states.append("On this phone · Goes when you’re connected")
        if let first = pending.first, phone.active != first.id {
          rows.append(buttonRow("retry:" + key, "Send Now") { [weak self] in
            Task { [weak self] in
              do {
                try await PhoneQueue.shared.edit(first.id, .retry)
                if AppModel.shared.link?.phase != .open { AppModel.shared.send(["type": "reconnect"]) }
              } catch { self?.showProblem(error.localizedDescription) }
            }
          })
        }
      }
      if let first = queue?.items.first, model.link?.phase == .open,
        queue?.canSteer == true || queue?.held == true {
        rows.append(buttonRow("send:" + key, queue?.held == true ? "Resume Queue" : "Send Now") { [weak self] in
          guard let self, let owner = Drafts.shared.computer else { return }
          model.perform(["type": "outbox.steer", "owner": owner, "threadId": key, "id": first.id]) {
            [weak self] error in self?.showProblem(error)
          }
        })
      }
      if let at = queue?.resetAt, let first = queue?.items.first, let owner = Drafts.shared.computer,
        model.link?.phase == .open, at > Date.now.timeIntervalSince1970 * 1000 {
        let scheduled = queue?.scheduled == true
        let when = Date(timeIntervalSince1970: at / 1000).formatted(date: .omitted, time: .shortened)
        rows.append(buttonRow("resume:" + key, scheduled ? "Cancel Continue at " + when : "Continue at " + when) { [weak self] in
          Task { [weak self] in
            do {
              _ = try await AppModel.shared.request(["type": "outbox.continue", "owner": owner,
                "threadId": key, "id": first.id, "at": scheduled ? 0 : at])
            } catch { self?.showProblem(error.localizedDescription) }
          }
        })
      }
      return Section(id: key, header: title + " · " + String(count), footer: states.joined(separator: "\n"), rows: rows)
    }
  }

  private func inspect(_ item: WaitingPrompt) {
    let alert = UIAlertController(title: "On This Phone", message: item.problem ?? item.text, preferredStyle: .alert)
    func change(_ edit: PhoneQueue.Edit) {
      Task { [weak self] in
        do { try await PhoneQueue.shared.edit(item.id, edit) }
        catch { self?.showProblem(error.localizedDescription) }
      }
    }
    if PhoneQueue.shared.active != item.id {
      if !item.attempted {
        alert.addTextField { $0.text = item.text }
        alert.addAction(UIAlertAction(title: "Save", style: .default) { [weak alert] _ in
          if let text = alert?.textFields?.first?.text, !text.isEmpty { change(.replace(text)) }
        })
        alert.addAction(UIAlertAction(title: "Move to Top", style: .default) { _ in change(.move(0)) })
        alert.addAction(UIAlertAction(title: "Remove", style: .destructive) { _ in change(.remove) })
      }
      alert.addAction(UIAlertAction(title: "Retry", style: .default) { _ in change(.retry) })
    }
    alert.addAction(UIAlertAction(title: "Close", style: .cancel))
    present(alert, animated: true)
  }
}
#endif
