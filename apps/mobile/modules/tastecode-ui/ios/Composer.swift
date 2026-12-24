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
  /// Stands in for a picture this phone does not have.
  var isPlaceholder = false
}

/// What the composer shows, as a chat or the new chat hands it over.
struct ComposerState: Equatable {
  var placeholder: String
  var setup: SetupView
  var running = false
  var enabled = false
  var queue: [QueuedView] = []
  var canSteer = false
}

/// Multiline input where Return on a physical keyboard sends the message,
/// while Shift+Return (and the on-screen touch keyboard) inserts a newline.
private final class ComposerTextView: UITextView {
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
final class ComposerView: UIView, UITextViewDelegate {
  private let model = AppModel.shared
  /// Where what is typed is kept while it is not sent.
  var draftKey: String
  private let actions: SetupActions
  /// Sends text and the saved pictures' paths; throws to give the text back.
  private let onSend: (String, [String]) async throws -> Void
  var onStop: () -> Void = {}
  var onSteer: (String) -> Void = { _ in }
  var onUnqueue: (String) -> Void = { _ in }
  var onReorder: (String, _ index: Int) -> Void = { _, _ in }
  /// Takes a queued prompt out of the queue, for the composer to hold again.
  var onEdit: ((String) async throws -> TakenPrompt)? {
    didSet { queueView.canEdit = onEdit != nil }
  }
  /// The screen it sits on, to present pickers, the setup panel and problems from.
  weak var host: UIViewController?
  /// The setup as it is now, for the panel to follow while it is open.
  var liveSetup: () -> SetupView = { .empty }

  private var state: ComposerState
  private var images: [PendingImage] = []
  /// The pictures on their way, one after another: together they would hold up the link.
  private var uploads: Task<Void, Never>?
  private var sending = false

  private let queueView = QueueView()
  private let queueBox = UIView()
  /// What shows and hides with the queue: the box, or its own glass in the floating layouts.
  private lazy var queueHolder: UIView = queueBox
  /// What shows and hides with the send button.
  private lazy var sendHolder: UIView = sendButton
  private let strip = ImageStripView()
  private let stripBox = UIView()
  private let field = ComposerTextView()
  private let placeholder = UILabel()
  private let attach = UIButton(type: .system)
  private let chip = SetupChip()
  private let access = UIButton(type: .system)
  private let sendButton = PressableButton(type: .custom)
  private var fieldHeight: NSLayoutConstraint!
  private lazy var photos = PhotoSource(composer: self)

  init(
    draftKey: String, state: ComposerState, actions: SetupActions,
    onSend: @escaping (String, [String]) async throws -> Void
  ) {
    self.draftKey = draftKey
    self.state = state
    self.actions = actions
    self.onSend = onSend
    super.init(frame: .zero)
    build()
    field.text = model.drafts[draftKey] ?? ""
    show(state, force: true)
    textChanged()
    if let paths = model.returnedPictures.removeValue(forKey: draftKey) { hold(paths) }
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

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  /// The model capsule's and the access circle's height.
  static let control: CGFloat = 34

  private var trimmed: String { field.text.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var uploading: Bool { images.contains { $0.path == nil && !$0.failed } }
  private var canSend: Bool {
    state.enabled && !sending && !uploading && (!trimmed.isEmpty || images.contains { $0.path != nil })
  }
  private var showsStop: Bool { state.running && trimmed.isEmpty && images.isEmpty }

  // MARK: Building

  private func build() {
    queueView.onSteer = { [weak self] in self?.onSteer($0) }
    queueView.onUnqueue = { [weak self] in self?.onUnqueue($0) }
    queueView.onReorder = { [weak self] in self?.onReorder($0, $1) }
    queueView.onEdit = { [weak self] in self?.edit($0) }
    queueBox.addPinned(queueView, insets: UIEdgeInsets(top: 14, left: 16, bottom: 0, right: 16))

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
    NSLayoutConstraint.activate([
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
    queueHolder.setHiddenIfChanged(true)
    stripBox.setHiddenIfChanged(true)
    applyFonts()
    paint()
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

    let queueGlass = glass(radius: 22, interactive: false)
    queueGlass.contentView.addPinned(queueBox, insets: UIEdgeInsets(top: 0, left: 0, bottom: 12, right: 0))
    queueHolder = queueGlass

    let chipGlass = glass(radius: nil, interactive: true)
    chipGlass.contentView.addPinned(chip)
    chip.heightAnchor.constraint(equalToConstant: Self.control).isActive = true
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
    sendButton.translatesAutoresizingMaskIntoConstraints = false
    sendBox.addSubview(sendButton)
    // Held by its right edge: as the box folds away, the button fades where it
    // stands instead of sliding out past the glass.
    let lead = sendButton.leadingAnchor.constraint(equalTo: sendBox.leadingAnchor)
    lead.priority = .required - 1
    NSLayoutConstraint.activate([
      lead,
      sendButton.topAnchor.constraint(equalTo: sendBox.topAnchor),
      sendButton.trailingAnchor.constraint(equalTo: sendBox.trailingAnchor, constant: -6),
      sendButton.bottomAnchor.constraint(equalTo: sendBox.bottomAnchor, constant: -6),
    ])
    sendHolder = sendBox
    let inside = UIStackView(arrangedSubviews: [text, sendBox])
    inside.axis = .horizontal
    inside.alignment = .bottom
    let fieldGlass = glass(radius: 22, interactive: false)
    fieldGlass.contentView.addPinned(inside)
    fieldGlass.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    let bottom = UIStackView(arrangedSubviews: [attachGlass, fieldGlass])
    bottom.axis = .horizontal
    bottom.alignment = .bottom
    bottom.spacing = 8

    let column = UIStackView(arrangedSubviews: [queueGlass, top, bottom])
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
    queueView.applyFonts(traitCollection)
    textChanged()
  }

  // MARK: State

  /// Takes what the chat or new chat says now.
  func show(_ next: ComposerState, force: Bool = false) {
    guard force || next != state else { return }
    let queueChanged = next.queue != state.queue || next.canSteer != state.canSteer
    state = next
    placeholder.text = next.placeholder
    attach.setHiddenIfChanged(!next.setup.images)
    refreshChip()
    refreshAccess()
    if queueChanged || force {
      let animate = window != nil && !force
      queueView.show(next.queue, canSteer: next.canSteer, animated: animate)
      let hidden = next.queue.isEmpty
      if queueHolder.isHidden != hidden {
        if animate {
          queueHolder.alpha = hidden ? 1 : 0
          UIView.animate(springDuration: 0.32, bounce: 0) {
            self.queueHolder.setHiddenIfChanged(hidden)
            self.queueHolder.alpha = hidden ? 0 : 1
            self.window?.layoutIfNeeded()
          }
        } else {
          queueHolder.setHiddenIfChanged(hidden)
        }
      }
    }
    refreshSend()
  }

  /// UIKit runs this again when the catalog changes: the chip names the
  /// model's levels and the access menu its modes from it.
  override func updateProperties() {
    super.updateProperties()
    _ = model.catalog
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

  private var sendShown: (stop: Bool, active: Bool)?

  private func refreshSend() {
    let stop = showsStop
    let active = stop || canSend
    // Not disabled, which would dim it: it simply takes no touch until it can act.
    sendButton.isUserInteractionEnabled = active
    sendButton.accessibilityTraits = active ? .button : [.button, .notEnabled]
    sendButton.accessibilityLabel = stop ? "Stop" : "Send"
    guard sendShown?.stop != stop || sendShown?.active != active else { return }
    let first = sendShown == nil
    sendShown = (stop, active)
    // Fixed colours, the glyph drawn in its own: on the glass, tinted ones turn into muted vibrancy.
    let traits = traitCollection
    let glyph = Tabler.image(stop ? "player-stop-filled" : "arrow-up", size: stop ? 14 : 19)
      .withTintColor(UIColor.systemBackground.resolvedColor(with: traits), renderingMode: .alwaysOriginal)
    let apply = {
      self.sendButton.setImage(glyph, for: .normal)
      self.sendButton.backgroundColor = .label
      // It shows only when there is something to send or stop.
      self.sendHolder.setHiddenIfChanged(!active)
      self.sendHolder.alpha = active ? 1 : 0
      self.window?.layoutIfNeeded()
    }
    if first || window == nil {
      apply()
    } else {
      UIView.animate(springDuration: 0.22, bounce: 0.15, animations: apply)
    }
  }

  // MARK: Typing

  func textViewDidChange(_ textView: UITextView) {
    model.drafts[draftKey] = field.text
    textChanged()
  }

  private var laidOutWidth: CGFloat = 0

  override func layoutSubviews() {
    super.layoutSubviews()
    if field.bounds.width != laidOutWidth {
      laidOutWidth = field.bounds.width
      textChanged()
    }
  }

  /// One to seven lines tall; past seven it scrolls.
  private func textChanged() {
    placeholder.setHiddenIfChanged(!field.text.isEmpty)
    refreshSend()
    guard let font = field.font else { return }
    let width = field.bounds.width > 0 ? field.bounds.width : 300
    let fits = ceil(field.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height)
    let line = ceil(font.lineHeight)
    let most = ceil(font.lineHeight * 7)
    let height = min(max(fits, line), most)
    field.isScrollEnabled = fits > most
    if fieldHeight.constant != height {
      fieldHeight.constant = height
      if window != nil {
        UIView.animate(withDuration: 0.15) { self.window?.layoutIfNeeded() }
      }
    }
  }

  func focus() {
    field.becomeFirstResponder()
  }

  // MARK: Sending

  private func sendOrStop() {
    if showsStop {
      UIImpactFeedbackGenerator(style: .rigid).impactOccurred()
      onStop()
    } else {
      send()
    }
  }

  private func send() {
    guard canSend else { return }
    let value = trimmed
    let kept = images
    let paths = kept.compactMap(\.path)
    for image in kept {
      if let path = image.path, !image.isPlaceholder { model.images[path] = image.image }
    }
    sending = true
    setText("")
    images = []
    imagesChanged()
    UIImpactFeedbackGenerator(style: .light).impactOccurred()
    Task {
      do {
        try await onSend(value, paths)
      } catch {
        // Nothing is lost: the prompt and its pictures go back ahead of what was added since.
        putBack(value)
        images = kept + images
        imagesChanged()
        problem(error.localizedDescription)
        UINotificationFeedbackGenerator().notificationOccurred(.error)
      }
      sending = false
      refreshSend()
    }
  }

  private func setText(_ text: String) {
    field.text = text
    model.drafts[draftKey] = text
    textChanged()
  }

  /// Puts a prompt back into the field, ahead of anything typed since.
  private func putBack(_ text: String) {
    guard !text.isEmpty else { return }
    setText(trimmed.isEmpty ? text : "\(text)\n\n\(field.text ?? "")")
  }

  /// Brings a queued prompt back into the input, ahead of anything typed since.
  private func edit(_ id: String) {
    guard let onEdit else { return }
    Task {
      do {
        let taken = try await onEdit(id)
        putBack(taken.text)
        hold(taken.attachments)
        focus()
      } catch {
        problem(error.localizedDescription)
      }
    }
  }

  /// Holds pictures the computer already has.
  private func hold(_ paths: [String]) {
    for path in paths where !images.contains(where: { $0.path == path }) {
      let image = model.images[path]
      images.append(
        PendingImage(image: image ?? Tabler.image("photo"), path: path, isPlaceholder: image == nil))
    }
    imagesChanged()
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

  fileprivate func add(_ image: UIImage) {
    let pending = PendingImage(image: image)
    images.append(pending)
    imagesChanged()
    let earlier = uploads
    uploads = Task {
      await earlier?.value
      // Taken out again while it waited.
      guard images.contains(where: { $0.id == pending.id }) else { return }
      do {
        let scaled = image.scaledForUpload()
        guard let data = scaled.jpegData(compressionQuality: 0.8) else {
          throw ActionError(message: "That picture could not be prepared.")
        }
        let saved = try await model.request(
          SavedImage.self,
          ["type": "attach", "mimeType": "image/jpeg", "data": data.base64EncodedString()]
        )
        if let index = images.firstIndex(where: { $0.id == pending.id }) {
          images[index].path = saved.path
          // The chat keeps what was sent, not the photo at its full size.
          images[index].image = scaled
        }
      } catch {
        images.removeAll { $0.id == pending.id }
        problem(error.localizedDescription)
      }
      imagesChanged()
    }
  }

  fileprivate func couldNotRead() {
    problem("That picture could not be read.")
  }

  private func imagesChanged() {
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
    host?.present(SetupPanelController(setup: liveSetup, actions: actions), animated: false)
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
    configuration.selectionLimit = 4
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
    for result in results {
      let provider = result.itemProvider
      guard provider.canLoadObject(ofClass: UIImage.self) else {
        composer?.couldNotRead()
        continue
      }
      provider.loadObject(ofClass: UIImage.self) { [weak self] object, _ in
        let image = object as? UIImage
        Task { @MainActor in
          guard let composer = self?.composer else { return }
          if let image { composer.add(image) } else { composer.couldNotRead() }
        }
      }
    }
  }

  func imagePickerController(
    _ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
  ) {
    if let image = info[.originalImage] as? UIImage { composer?.add(image) }
    picker.dismiss(animated: true)
  }

  func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
    picker.dismiss(animated: true)
  }
}

/// What waits behind the running turn, in the order it will run. Drag a
/// prompt by its handle to reorder, tap it to edit, hold it for the rest.
private final class QueueView: UIView, UIContextMenuInteractionDelegate {
  var canSteer = false
  var canEdit = false
  var onSteer: (String) -> Void = { _ in }
  var onUnqueue: (String) -> Void = { _ in }
  var onReorder: (String, _ index: Int) -> Void = { _, _ in }
  var onEdit: (String) -> Void = { _ in }

  private let header = UILabel()
  private let list = UIStackView()
  private let divider = UIView()
  private var items: [QueuedView] = []
  private var rows: [String: QueueRow] = [:]
  /// The order a drop chose, shown until the queue itself arrives in it.
  private var dropped: [String]?
  private var dragging: String?
  private var dragOffset: CGFloat = 0
  private var traits = UITraitCollection.current
  private let spacing: CGFloat = 2
  /// A context menu lifts a row out and puts it back when it closes; a row moved or
  /// removed before then came back still dressed as the lifted preview. The queue
  /// and the menu's own actions wait for it.
  private var menuShown = false
  private var shownAfterMenu: (items: [QueuedView], canSteer: Bool)?
  private var afterMenu: [() -> Void] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    header.textColor = .secondaryLabel
    list.axis = .vertical
    list.spacing = spacing
    divider.backgroundColor = .separator
    let column = UIStackView(arrangedSubviews: [header, list, divider])
    column.axis = .vertical
    column.setCustomSpacing(6, after: header)
    column.setCustomSpacing(10, after: list)
    divider.heightAnchor.constraint(equalToConstant: 1 / max(1, traitCollection.displayScale)).isActive = true
    addPinned(column)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  /// `traits` come from the composer, whose trait change reaches this view later.
  func applyFonts(_ traits: UITraitCollection) {
    self.traits = traits
    header.font = .app(.caption1, weight: .semibold, traits: traits)
    for row in rows.values { row.applyFonts(traits) }
  }

  private var shown: [QueuedView] {
    guard let dropped else { return items }
    let byId = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
    let ordered = dropped.compactMap { byId[$0] }
    return ordered.count == items.count ? ordered : items
  }

  func show(_ next: [QueuedView], canSteer: Bool, animated: Bool) {
    if menuShown {
      shownAfterMenu = (next, canSteer)
      return
    }
    if next.map(\.id) != items.map(\.id) { dropped = nil }
    items = next
    self.canSteer = canSteer
    let order = shown
    header.text = order.count == 1 ? "Up next" : "Up next · \(order.count)"
    let keep = Set(order.map(\.id))
    for (id, row) in rows where !keep.contains(id) {
      rows[id] = nil
      guard animated else {
        row.removeFromSuperview()
        continue
      }
      UIView.animate(springDuration: 0.32, bounce: 0) {
        row.alpha = 0
        row.transform = CGAffineTransform(scaleX: 0.96, y: 0.96)
        row.setHiddenIfChanged(true)
      } completion: { _ in
        row.removeFromSuperview()
      }
    }
    var inserted: [QueueRow] = []
    for item in order {
      let row = rows[item.id] ?? makeRow(item.id, inserted: &inserted, animated: animated)
      row.show(
        item, canSteer: canSteer && !item.pending, canEdit: canEdit && !item.pending,
        canDrag: !item.pending && order.count > 1)
    }
    // The rows in the queue's order, after any still fading out.
    let live = order.compactMap { rows[$0.id] }
    if list.arrangedSubviews.compactMap({ $0 as? QueueRow }).filter(live.contains) != live {
      for row in live {
        list.removeArrangedSubview(row)
        list.addArrangedSubview(row)
      }
    }
    guard animated, !inserted.isEmpty else { return }
    for row in inserted {
      row.alpha = 0
      row.transform = CGAffineTransform(translationX: 0, y: 10)
    }
    UIView.animate(springDuration: 0.32, bounce: 0) {
      for row in inserted {
        row.setHiddenIfChanged(false)
        row.alpha = 1
        row.transform = .identity
      }
      self.window?.layoutIfNeeded()
    }
  }

  private func makeRow(_ id: String, inserted: inout [QueueRow], animated: Bool) -> QueueRow {
    let row = QueueRow()
    row.applyFonts(traits)
    row.onEdit = { [weak self] in self?.onEdit(id) }
    row.onSteer = { [weak self] in self?.onSteer(id) }
    row.onRemove = { [weak self] in self?.onUnqueue(id) }
    row.handle.addGestureRecognizer(UIPanGestureRecognizer(target: self, action: #selector(dragged(_:))))
    row.addInteraction(UIContextMenuInteraction(delegate: self))
    row.queueId = id
    rows[id] = row
    if animated {
      row.setHiddenIfChanged(true)
      inserted.append(row)
    }
    return row
  }

  // MARK: Dragging

  @objc private func dragged(_ pan: UIPanGestureRecognizer) {
    guard let row = pan.view?.superview(of: QueueRow.self), let id = row.queueId else { return }
    let order = shown
    switch pan.state {
    case .began:
      dragging = id
      dragOffset = 0
      list.bringSubviewToFront(row)
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
      UIView.animate(springDuration: 0.2, bounce: 0) { row.lifted = true }
    case .changed:
      let before = target(of: id, in: order)
      dragOffset = pan.translation(in: self).y
      row.transform = CGAffineTransform(translationX: 0, y: dragOffset).scaledBy(x: 1.02, y: 1.02)
      let after = target(of: id, in: order)
      if after != before {
        UISelectionFeedbackGenerator().selectionChanged()
        UIView.animate(springDuration: 0.25, bounce: 0) { self.stepAside(order) }
      }
    case .ended, .cancelled, .failed:
      let to = target(of: id, in: order)
      let from = order.firstIndex { $0.id == id }
      UIView.animate(springDuration: 0.28, bounce: 0) {
        if to != from { self.reorder(id, to: to, in: order) }
        self.dragging = nil
        self.dragOffset = 0
        for other in self.rows.values { other.transform = .identity }
        row.lifted = false
        self.layoutIfNeeded()
      }
    default:
      break
    }
  }

  private func reorder(_ id: String, to index: Int, in order: [QueuedView]) {
    var ids = order.map(\.id)
    guard let from = ids.firstIndex(of: id) else { return }
    ids.remove(at: from)
    ids.insert(id, at: min(index, ids.count))
    dropped = ids
    for (position, each) in ids.enumerated() {
      guard let row = rows[each] else { continue }
      list.removeArrangedSubview(row)
      list.insertArrangedSubview(row, at: position)
    }
    onReorder(id, index)
  }

  private func height(_ id: String) -> CGFloat {
    (rows[id]?.bounds.height ?? 40) + spacing
  }

  /// Where the dragged prompt would land: past every neighbour it has moved halfway over.
  private func target(of id: String, in order: [QueuedView]) -> Int {
    guard let from = order.firstIndex(where: { $0.id == id }) else { return 0 }
    var index = from
    var left = dragOffset
    if left > 0 {
      while index + 1 < order.count {
        let next = height(order[index + 1].id)
        guard left > next / 2 else { break }
        left -= next
        index += 1
      }
    } else {
      while index > 0 {
        let previous = height(order[index - 1].id)
        guard -left > previous / 2 else { break }
        left += previous
        index -= 1
      }
    }
    return index
  }

  /// The prompts the dragged one passes step aside for it.
  private func stepAside(_ order: [QueuedView]) {
    guard let dragging, let from = order.firstIndex(where: { $0.id == dragging }) else { return }
    let to = target(of: dragging, in: order)
    let gap = height(dragging)
    for (index, item) in order.enumerated() where item.id != dragging {
      let shift: CGFloat = from < index && index <= to ? -gap : to <= index && index < from ? gap : 0
      rows[item.id]?.transform = CGAffineTransform(translationX: 0, y: shift)
    }
  }

  // MARK: Menu

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction, willDisplayMenuFor configuration: UIContextMenuConfiguration,
    animator: (any UIContextMenuInteractionAnimating)?
  ) {
    menuShown = true
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction, willEndFor configuration: UIContextMenuConfiguration,
    animator: (any UIContextMenuInteractionAnimating)?
  ) {
    let settle = { [weak self] in
      guard let self else { return }
      self.menuShown = false
      if let next = self.shownAfterMenu {
        self.shownAfterMenu = nil
        self.show(next.items, canSteer: next.canSteer, animated: self.window != nil)
      }
      let work = self.afterMenu
      self.afterMenu = []
      for run in work { run() }
    }
    if let animator { animator.addCompletion(settle) } else { settle() }
  }

  /// Runs `work` now, or once a menu that holds a row has closed.
  private func afterMenuCloses(_ work: @escaping () -> Void) {
    if menuShown { afterMenu.append(work) } else { work() }
  }

  func contextMenuInteraction(
    _ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint
  ) -> UIContextMenuConfiguration? {
    guard dragging == nil, let row = interaction.view as? QueueRow, let id = row.queueId,
      let item = items.first(where: { $0.id == id })
    else { return nil }
    let order = shown
    let position = (order.firstIndex { $0.id == id } ?? 0) + 1
    let count = order.count
    let traits = traits
    return UIContextMenuConfiguration(identifier: id as NSString) {
      QueuePreview(
        title: "Queued \(position) of \(count)", text: item.text.isEmpty ? "Pictures only" : item.text, traits: traits)
    } actionProvider: { [weak self] _ in
      guard let self else { return nil }
      var actions: [UIMenuElement] = []
      if self.canEdit && !item.pending {
        actions.append(UIAction(title: "Edit", image: Tabler.image("pencil")) { _ in
          self.afterMenuCloses { self.onEdit(id) }
        })
      }
      if self.canSteer && !item.pending {
        actions.append(UIAction(title: "Send Now", image: Tabler.image("circle-arrow-up")) { _ in
          self.afterMenuCloses { self.onSteer(id) }
        })
      }
      if id != order.first?.id && !item.pending {
        actions.append(
          UIAction(title: "Move to Top", image: Tabler.image("arrow-bar-to-up")) { _ in
            self.afterMenuCloses {
              UIView.animate(springDuration: 0.28, bounce: 0) {
                self.reorder(id, to: 0, in: self.shown)
                self.layoutIfNeeded()
              }
            }
          })
      }
      actions.append(
        UIAction(
          title: "Remove", image: Tabler.image("trash"), attributes: item.pending ? [.destructive, .disabled] : .destructive
        ) { _ in self.afterMenuCloses { self.onUnqueue(id) } })
      return UIMenu(children: actions)
    }
  }
}

/// One queued prompt: the handle to drag it by, its words, and its buttons.
private final class QueueRow: UIView {
  var queueId: String?
  var onEdit: () -> Void = {}
  var onSteer: () -> Void = {}
  var onRemove: () -> Void = {}
  let handle = UIImageView(image: Tabler.image("grip-horizontal", size: 17))
  private let text = UILabel()
  private let pictures = UILabel()
  private let body = UIControl()
  private let steer = UIButton(type: .system)
  private let remove = UIButton(type: .system)
  private let ground = UIView()

  /// Picked up and following the finger, on its own ground.
  var lifted = false {
    didSet { ground.alpha = lifted ? 1 : 0 }
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    ground.backgroundColor = .systemBackground
    ground.layer.cornerRadius = 12
    ground.layer.cornerCurve = .continuous
    ground.layer.shadowColor = UIColor.black.cgColor
    ground.layer.shadowOpacity = 0.12
    ground.layer.shadowRadius = 10
    ground.layer.shadowOffset = CGSize(width: 0, height: 4)
    ground.alpha = 0
    addPinned(ground)

    handle.tintColor = .tertiaryLabel
    handle.contentMode = .center
    handle.isUserInteractionEnabled = true
    handle.accessibilityLabel = "Reorder"
    text.textColor = .label
    text.numberOfLines = 2
    pictures.textColor = .secondaryLabel
    let words = UIStackView(arrangedSubviews: [text, pictures])
    words.axis = .vertical
    words.spacing = 3
    words.alignment = .leading
    words.isUserInteractionEnabled = false
    body.addPinned(words)
    body.addAction(UIAction { [weak self] _ in self?.onEdit() }, for: .touchUpInside)
    body.accessibilityHint = "Edit"
    steer.setImage(Tabler.image("circle-arrow-up", size: 21), for: .normal)
    steer.tintColor = .secondaryLabel
    steer.accessibilityLabel = "Send now"
    steer.addAction(UIAction { [weak self] _ in self?.onSteer() }, for: .touchUpInside)
    remove.setImage(Tabler.image("x", size: 15), for: .normal)
    remove.tintColor = .tertiaryLabel
    remove.accessibilityLabel = "Remove from the queue"
    remove.addAction(UIAction { [weak self] _ in self?.onRemove() }, for: .touchUpInside)

    let row = UIStackView(arrangedSubviews: [handle, body, steer, remove])
    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 6
    addPinned(row, insets: UIEdgeInsets(top: 2, left: 0, bottom: 2, right: 4))
    NSLayoutConstraint.activate([
      handle.widthAnchor.constraint(equalToConstant: 28),
      handle.heightAnchor.constraint(equalToConstant: 36),
      steer.widthAnchor.constraint(equalToConstant: 30),
      steer.heightAnchor.constraint(equalToConstant: 30),
      remove.widthAnchor.constraint(equalToConstant: 30),
      remove.heightAnchor.constraint(equalToConstant: 30),
    ])
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func applyFonts(_ traits: UITraitCollection) {
    text.font = .app(.subheadline, traits: traits)
    pictures.font = .app(.caption1, traits: traits)
  }

  func show(_ item: QueuedView, canSteer: Bool, canEdit: Bool, canDrag: Bool) {
    text.text = item.text
    text.setHiddenIfChanged(item.text.isEmpty)
    if item.images > 0 {
      let line = NSMutableAttributedString(attachment: NSTextAttachment(image: Tabler.image("photo", size: 13)))
      line.append(NSAttributedString(string: item.images == 1 ? " 1 picture" : " \(item.images) pictures"))
      pictures.attributedText = line
      pictures.setHiddenIfChanged(false)
    } else {
      pictures.setHiddenIfChanged(true)
    }
    steer.setHiddenIfChanged(!canSteer)
    body.isEnabled = canEdit
    remove.isEnabled = !item.pending
    handle.gestureRecognizers?.forEach { $0.isEnabled = canDrag }
    alpha = item.pending ? 0.5 : 1
  }
}

/// A queued prompt held up on its own, since the row lives on the composer's glass.
private final class QueuePreview: UIViewController {
  private let heading: String
  private let text: String
  /// The chat's, as a preview is drawn outside it.
  private let traits: UITraitCollection

  init(title: String, text: String, traits: UITraitCollection) {
    heading = title
    self.text = text
    self.traits = traits
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    let title = UILabel()
    title.text = heading
    title.font = .app(.caption1, weight: .semibold, traits: traits)
    title.textColor = .secondaryLabel
    let body = UILabel()
    body.text = text
    body.font = .app(.subheadline, traits: traits)
    body.numberOfLines = 0
    let column = UIStackView(arrangedSubviews: [title, body])
    column.axis = .vertical
    column.spacing = 4
    view.addPinned(column, insets: UIEdgeInsets(top: 16, left: 16, bottom: 16, right: 16))
    let size = view.systemLayoutSizeFitting(
      CGSize(width: 300, height: UIView.layoutFittingCompressedSize.height),
      withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel)
    preferredContentSize = CGSize(width: 300, height: size.height)
  }
}

/// The pictures waiting to go with the message, each with a way to take it back.
private final class ImageStripView: UIScrollView {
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
        made.onRemove = { [weak self] in self?.onRemove(pending.id) }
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
    remove.setImage(Tabler.image("x", size: 13, fixed: true), for: .normal)
    remove.tintColor = .white
    remove.backgroundColor = UIColor.black.withAlphaComponent(0.55)
    remove.layer.cornerRadius = 10
    remove.accessibilityLabel = "Remove picture"
    remove.addAction(UIAction { [weak self] _ in self?.onRemove() }, for: .touchUpInside)
    remove.translatesAutoresizingMaskIntoConstraints = false
    addSubview(remove)
    NSLayoutConstraint.activate([
      widthAnchor.constraint(equalToConstant: 58),
      heightAnchor.constraint(equalToConstant: 58),
      remove.widthAnchor.constraint(equalToConstant: 20),
      remove.heightAnchor.constraint(equalToConstant: 20),
      remove.centerXAnchor.constraint(equalTo: trailingAnchor, constant: -5),
      remove.centerYAnchor.constraint(equalTo: topAnchor, constant: 5),
    ])
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func show(_ pending: PendingImage) {
    picture.image = pending.image
    let uploading = pending.path == nil
    veil.setHiddenIfChanged(!uploading)
    spinner.setAnimating(uploading)
  }
}

extension UIImage {
  /// At most 2048 points on the long side: plenty for an agent to read, quick to send.
  func scaledForUpload(maxSide: CGFloat = 2048) -> UIImage {
    let longest = max(size.width, size.height)
    guard longest > maxSide else { return self }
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
