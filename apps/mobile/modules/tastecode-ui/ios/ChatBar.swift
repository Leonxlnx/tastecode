import UIKit

/// The bottom of a chat: the composer, which brings its own pieces of glass,
/// or on one piece of glass the decision the agent waits for in its place.
/// It reshapes from one to the other.
final class GlassBar: UIView {
  private let glass = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
  private(set) var content: UIView?
  private var pins: [ObjectIdentifier: [NSLayoutConstraint]] = [:]

  override init(frame: CGRect) {
    super.init(frame: frame)
    glass.cornerConfiguration = .corners(radius: .fixed(26))
    glass.clipsToBounds = true
    addPinned(glass)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  /// Puts `next` on the glass. Animated, the old content fades as the glass
  /// takes the new one's height.
  func show(_ next: UIView, animated: Bool) {
    guard next !== content else { return }
    // The composer brings its own pieces of glass; a decision sits on the bar's.
    let bare = next is ComposerView
    // Its pieces' rims and shadows reach past the bar's edge, so nothing is cut off then.
    glass.clipsToBounds = !bare
    let shape = { self.glass.effect = bare ? nil : UIGlassEffect(style: .regular) }
    if animated && window != nil && content != nil {
      UIView.animate(springDuration: 0.35, bounce: 0, animations: shape)
    } else {
      shape()
    }
    let old = content
    content = next
    let box = glass.contentView
    let animate = animated && window != nil && old != nil
    if animate { window?.layoutIfNeeded() }
    // The old content lets go of the top and stays on the bottom edge while it fades.
    if let old { pins[ObjectIdentifier(old)]?.first?.isActive = false }
    if let held = pins[ObjectIdentifier(next)] { NSLayoutConstraint.deactivate(held) }
    next.translatesAutoresizingMaskIntoConstraints = false
    if next.superview !== box { box.addSubview(next) }
    let constraints = [
      next.topAnchor.constraint(equalTo: box.topAnchor),
      next.leadingAnchor.constraint(equalTo: box.leadingAnchor),
      next.trailingAnchor.constraint(equalTo: box.trailingAnchor),
      next.bottomAnchor.constraint(equalTo: box.bottomAnchor),
    ]
    NSLayoutConstraint.activate(constraints)
    pins[ObjectIdentifier(next)] = constraints
    guard animate, let old else {
      if let old { drop(old) }
      next.alpha = 1
      return
    }
    // The new content starts out laid out at its own size, on the bottom edge, so only the glass moves.
    let width = box.bounds.width
    let height = next.systemLayoutSizeFitting(
      CGSize(width: width, height: UIView.layoutFittingCompressedSize.height),
      withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel
    ).height
    UIView.performWithoutAnimation {
      next.frame = CGRect(x: 0, y: box.bounds.height - height, width: width, height: height)
      next.layoutIfNeeded()
    }
    next.alpha = 0
    UIView.animate(springDuration: 0.35, bounce: 0, options: .allowUserInteraction) {
      next.alpha = 1
      old.alpha = 0
      self.window?.layoutIfNeeded()
    } completion: { _ in
      guard old !== self.content else { return }
      self.drop(old)
    }
  }

  private func drop(_ view: UIView) {
    view.removeFromSuperview()
    view.alpha = 1
    pins[ObjectIdentifier(view)] = nil
  }

  /// The content changed its own height; the glass follows on a spring.
  func resize() {
    guard window != nil else { return }
    UIView.animate(springDuration: 0.3, bounce: 0, options: .allowUserInteraction) {
      self.window?.layoutIfNeeded()
    }
  }
}

/// What the chat changed, over the composer. Easier to hit than it is tall.
private final class ReviewChip: UIButton {
  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    bounds.insetBy(dx: -4, dy: -5).contains(point)
  }
}

/// The bottom of a chat: the composer, or the decision the agent waits for.
final class ChatBarView: UIView {
  private let model = AppModel.shared
  private let store: ThreadStore
  private let bar = GlassBar()
  private let review = ReviewChip(configuration: .glass())
  /// As tall as the model's capsule under it, at every text size.
  private lazy var reviewHeight = review.heightAnchor.constraint(equalToConstant: ComposerView.control)

  var reviewDocked = false {
    didSet {
      if oldValue != reviewDocked { review.setHiddenIfChanged(reviewDocked || lastCounts == nil) }
    }
  }
  private var lastCounts: ChangesView?
  private var lastSize: UIContentSizeCategory?
  private var composer: ComposerView!
  private var panel: (key: String, view: UIView)?
  private var pendingAnswer: (request: QuestionsView, view: QuestionPanelView)?
  /// The chat's screen, to present from.
  weak var host: UIViewController? {
    didSet {
      composer.host = host
      (panel?.view as? ApprovalPanelView)?.host = host
      (panel?.view as? QuestionPanelView)?.host = host
    }
  }

  init(store: ThreadStore, onSent: @escaping () -> Void) {
    self.store = store
    super.init(frame: .zero)
    let threadId = store.id
    let model = model
    composer = ComposerView(
      draftKey: threadId, state: ComposerState(placeholder: "Message", setup: .empty),
      actions: SetupActions(
        model: { [weak self] source, picked in
          self?.perform(["type": "thread.setModel", "threadId": threadId, "sourceKey": source, "model": picked])
        },
        effort: { [weak self] effort in
          self?.perform(["type": "thread.setEffort", "threadId": threadId, "effort": effort])
        },
        tier: { [weak self] tier in
          self?.perform(["type": "thread.setTier", "threadId": threadId, "tier": tier.map { $0 as Any } ?? NSNull()])
        },
        access: { [weak self] mode in
          self?.perform(["type": "thread.setAccess", "threadId": threadId, "access": mode])
        }
      ),
      onSend: { _ in onSent() })
    composer.liveSetup = { [store] in store.meta?.setup ?? .empty }
    composer.onStop = { [weak self] in self?.perform(["type": "thread.stop", "threadId": threadId]) }
    review.isHidden = true
    review.configuration?.cornerStyle = .capsule
    review.configuration?.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 13, bottom: 0, trailing: 13)
    review.configuration?.titleLineBreakMode = .byTruncatingTail
    review.addAction(UIAction { [weak self] _ in
      guard let self else { return }
      self.host?.presentSheet(ChangesSheet(threadId: self.store.id, onComment: self.insert))
    }, for: .touchUpInside)
    let stack = UIStackView(arrangedSubviews: [review, bar])
    stack.axis = .vertical
    stack.alignment = .leading
    // The gap the composer keeps between its own rows.
    stack.spacing = 8
    addPinned(stack, insets: UIEdgeInsets(top: 0, left: 10, bottom: 6, right: 10))
    reviewHeight.priority = .required - 1
    NSLayoutConstraint.activate([reviewHeight, bar.widthAnchor.constraint(equalTo: stack.widthAnchor),
      review.widthAnchor.constraint(lessThanOrEqualTo: stack.widthAnchor)])
    registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (bar: ChatBarView, _: UITraitCollection) in
      bar.setNeedsUpdateProperties()
    }
    bar.show(composer, animated: false)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func insert(_ text: String) { composer.insert(text) }
  func quote(_ text: String) { composer.quote(text) }
  func attach(_ image: UIImage) { composer.attach(image) }
  func send() { guard panel == nil else { return }; composer.send() }

  private func perform(_ action: [String: Any]) {
    model.perform(action) { [weak self] message in self?.host?.showProblem(message) }
  }

  /// UIKit runs this again whenever the chat's state or the link changes.
  override func updateProperties() {
    super.updateProperties()
    let meta = store.meta
    let link = model.link
    let ready = link?.phase == .open && meta?.status == .ready
    let disconnected = link?.phase != .open && traitCollection.userInterfaceIdiom == .phone
    let removed = disconnected && link?.revoked == true
    bar.setHiddenIfChanged(removed)
    if removed { composer.endEditing(true) }
    let pending = PhoneQueue.shared.newChat(store.id)
    // A dropped link keeps the button where it was, resting like the row under it.
    let kept = link?.phase != .open && lastCounts != nil
    showReview((ready || kept) && meta?.approval == nil && meta?.questions == nil ? meta?.changes : nil)
    if review.isUserInteractionEnabled == kept {
      review.isUserInteractionEnabled = !kept
      UIView.animate(withDuration: 0.25, delay: kept ? 1 : 0, options: [.beginFromCurrentState, .allowUserInteraction]) {
        self.review.alpha = kept ? 0.4 : 1
      }
    }
    // A turn running in the provider's CLI or app is not this app's to stop or queue behind.
    let elsewhere = meta?.elsewhere
    let running = ready && (meta?.running ?? false) && elsewhere == nil
    composer.show(
      ComposerState(
        placeholder: disconnected ? "Message" : elsewhere.map { "Running in \($0)" } ?? (running ? "Add to the queue" : "Message"),
        setup: meta?.setup ?? pending.map { named($0.setup) } ?? .empty,
        running: running,
        enabled: ready || pending != nil,
        draftOnly: link?.phase != .open || pending != nil,
        queue: ready ? meta?.queue ?? [] : [],
        canSteer: meta?.canSteer ?? false))
    let animated = window != nil
    if removed || (ready && pendingAnswer?.request != meta?.questions) { pendingAnswer = nil }
    if ready, !store.showingSavedRows, let approval = meta?.approval {
      let key = "approval:\(approval.id)"
      guard panel?.key != key else { return }
      let view = ApprovalPanelView(threadId: store.id, request: approval)
      view.host = host
      showPanel(key, view, animated: animated)
    } else if ready, !store.showingSavedRows, let questions = meta?.questions {
      let key = "questions:\(questions.id)"
      guard panel?.key != key else { return }
      let view = pendingAnswer?.view ?? QuestionPanelView(threadId: store.id, request: questions)
      pendingAnswer = (questions, view)
      view.host = host
      view.onResize = { [weak self] in self?.bar.resize() }
      showPanel(key, view, animated: animated)
    } else if panel != nil {
      panel = nil
      bar.show(composer, animated: animated)
    }
  }

  /// A prompt on its way keeps only ids: its level by name, and a faster tier only where the
  /// model has one, so the capsule does not change once the chat is there.
  private func named(_ setup: SetupView) -> SetupView {
    var setup = setup
    let picked = model.catalog.source(setup.sourceKey)?.models.first { $0.id == setup.model }
    setup.effortLabel = picked?.efforts.first { $0.id == setup.effort }?.label
    if picked?.tiers.contains(where: { $0.id == setup.tier }) != true { setup.tier = nil }
    return setup
  }

  private var reviewWidth: CGFloat = 0

  override func layoutSubviews() {
    super.layoutSubviews()
    if bounds.width != reviewWidth { showReview(lastCounts) }
  }

  private func showReview(_ counts: ChangesView?) {
    let size = traitCollection.preferredContentSizeCategory
    guard counts != lastCounts || size != lastSize || bounds.width != reviewWidth else { return }
    reviewWidth = bounds.width
    lastCounts = counts
    lastSize = size
    review.setHiddenIfChanged(reviewDocked || counts == nil)
    guard let counts else { return }
    let font = UIFont.app(.subheadline, weight: .medium, traits: traitCollection)
    reviewHeight.constant = max(ComposerView.control, ceil(font.lineHeight) + 8)
    let title = NSMutableAttributedString(string: "Review", attributes: [.font: font, .foregroundColor: UIColor.label])
    if counts.added + counts.removed > 0 {
      let labelLength = title.length
      title.append(NSAttributedString(string: "  ", attributes: [.font: font]))
      title.append(lineCounts(added: counts.added, removed: counts.removed, font: font))
      // Keep both counts together. VoiceOver still reads them when only Review fits.
      let insets = review.configuration?.contentInsets ?? .zero
      if ceil(title.size().width) + insets.leading + insets.trailing > reviewWidth - 20 {
        title.deleteCharacters(in: NSRange(location: labelLength, length: title.length - labelLength))
      }
    }
    review.configuration?.attributedTitle = AttributedString(title)
    let files = counts.files == 1 ? "1 file" : "\(counts.files) files"
    let added = counts.added == 1 ? "1 addition" : "\(counts.added) additions"
    let removed = counts.removed == 1 ? "1 deletion" : "\(counts.removed) deletions"
    review.accessibilityLabel = "Review changes, \(files), \(added), \(removed)"
  }

  private func showPanel(_ key: String, _ view: UIView, animated: Bool) {
    composer.endEditing(true)
    panel = (key, view)
    bar.show(view, animated: animated)
  }
}
