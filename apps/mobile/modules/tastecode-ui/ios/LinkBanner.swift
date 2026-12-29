import UIKit

/// Brief drops stay quiet. A longer one opens the same checks as Settings.
final class LinkBanner: UIView {
  private enum Mood: Equatable { case hidden, connecting, waiting, refused, connected }

  /// How long the link may be down before the banner shows, so a drop that
  /// heals by itself never flashes it.
  private static let grace: TimeInterval = 3
  /// How long "Connected" stays before the banner goes.
  private static let linger: TimeInterval = 1.4

  private let model = AppModel.shared
  private let glass = UIVisualEffectView(effect: nil)
  private let row = UIStackView()
  private let lead = UIView()
  private let icon = UIImageView()
  private let spinner = UIActivityIndicatorView(style: .medium)
  private let title = UILabel()
  private let detail = UILabel()
  private let disclosure = UIImageView(image: Tabler.image("chevron-right", size: 16))

  /// The height the list under it should give up, in step with the banner's own move.
  var makeRoom: (CGFloat) -> Void = { _ in }

  var chatVisible = false {
    didSet { if oldValue != chatVisible { follow(model.link) } }
  }
  private var mood = Mood.hidden

  private var troubleSince: Date?
  private var showTimer: Timer?
  private var hideTimer: Timer?

  override init(frame: CGRect) {
    super.init(frame: frame)
    isHidden = true
    glass.layer.cornerRadius = 24
    glass.layer.cornerCurve = .continuous
    glass.clipsToBounds = true
    addPinned(glass)

    icon.contentMode = .center
    spinner.hidesWhenStopped = true
    for view in [icon, spinner] {
      view.translatesAutoresizingMaskIntoConstraints = false
      lead.addSubview(view)
      NSLayoutConstraint.activate([
        view.centerXAnchor.constraint(equalTo: lead.centerXAnchor),
        view.centerYAnchor.constraint(equalTo: lead.centerYAnchor),
      ])
    }
    spinner.transform = CGAffineTransform(scaleX: 0.8, y: 0.8)
    NSLayoutConstraint.activate([
      lead.widthAnchor.constraint(equalToConstant: 20), lead.heightAnchor.constraint(equalToConstant: 20),
    ])
    title.textColor = .label
    disclosure.tintColor = .secondaryLabel
    disclosure.contentMode = .center
    title.numberOfLines = 0

    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 8
    row.setCustomSpacing(6, after: title)
    for view in [lead, title, disclosure] { row.addArrangedSubview(view) }
    glass.contentView.addPinned(row, insets: UIEdgeInsets(top: 12, left: 14, bottom: 12, right: 16))

    addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped)))
    isAccessibilityElement = true
    accessibilityTraits = .button
    applyFonts()
    registerForTraitChanges([
      UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self, FontDesignTrait.self,
    ]) { (banner: LinkBanner, _: UITraitCollection) in
      banner.applyFonts()
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  /// UIKit runs this again whenever the model's link changes.
  override func updateProperties() {
    super.updateProperties()
    follow(model.link)
  }

  override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
    // A little more than the glass, so it is easy to hit.
    bounds.insetBy(dx: -4, dy: -8).contains(point)
  }

  // MARK: Following the link

  private func follow(_ link: LinkView?) {
    guard !chatVisible, let link, link.paired, link.revoked != true else {
      reset()
      return
    }
    switch link.phase {
    case .open:

      troubleSince = nil
      showTimer?.invalidate()
      showTimer = nil
      if mood != .hidden && mood != .connected { settle(.connected) }
    case .waiting: trouble(.waiting)
    case .refused: trouble(.refused)
    case .connecting, .idle:
      trouble(.connecting)
    }
  }

  /// Shows trouble at once when the banner is already up, otherwise once it has lasted the grace.
  private func trouble(_ next: Mood) {
    if mood == .connected { settle(.hidden) }
    hideTimer?.invalidate()
    hideTimer = nil
    if mood != .hidden {
      settle(next)
      return
    }
    let since = troubleSince ?? Date()
    troubleSince = since
    let wait = Self.grace - Date().timeIntervalSince(since)
    if wait <= 0 {
      settle(next)
      return
    }
    guard showTimer == nil else { return }
    showTimer = Timer.scheduledTimer(withTimeInterval: wait, repeats: false) { [weak self] _ in
      MainActor.assumeIsolated {
        guard let self else { return }
        self.showTimer = nil
        self.follow(self.model.link)
      }
    }
  }

  private func reset() {

    troubleSince = nil
    for timer in [showTimer, hideTimer] { timer?.invalidate() }
    showTimer = nil
    hideTimer = nil
    if mood != .hidden { settle(.hidden) }
  }

  // MARK: Showing it

  private func settle(_ next: Mood) {
    let was = mood
    mood = next
    if next == .connected {
      hideTimer?.invalidate()
      hideTimer = Timer.scheduledTimer(withTimeInterval: Self.linger, repeats: false) { [weak self] _ in
        MainActor.assumeIsolated {
          guard let self, self.mood == .connected else { return }
          self.hideTimer = nil
          self.settle(.hidden)
        }
      }
    }
    if was == .hidden && next != .hidden {
      fill(animated: false)
      appear()
      UIAccessibility.post(notification: .announcement, argument: title.text)
    } else if next == .hidden {
      disappear()
    } else {
      fill(animated: true)
    }
  }

  private struct Content: Equatable {
    var icon: String?
    var spinning = false
    var title: String
    var disclosure = false
  }

  private var shown: Content?

  private func content() -> Content? {
    switch mood {
    case .hidden: return nil
    case .connecting, .waiting: return Content(spinning: true, title: "Reconnecting…", disclosure: true)
    case .connected: return Content(icon: "check", title: "Connected")
    case .refused:
      return Content(
        icon: mood == .refused ? "alert-circle" : "wifi-off",
        title: model.link?.issue?.title ?? "Couldn’t connect", disclosure: true)
    }
  }

  private func fill(animated: Bool) {
    guard let next = content(), next != shown else { return }
    let previous = shown
    shown = next
    let apply = {
      if let name = next.icon { self.icon.image = Tabler.image(name, size: 18) }
      self.icon.tintColor = next.icon == "alert-circle" ? .systemRed : .label
      self.icon.alpha = next.spinning ? 0 : 1
      self.spinner.setAnimating(next.spinning)
      self.title.text = next.title
    }
    let reshape = previous?.title != next.title
      || previous?.disclosure != next.disclosure || previous?.spinning != next.spinning
    guard animated, window != nil, reshape, !UIAccessibility.isReduceMotionEnabled else {
      disclosure.alpha = next.disclosure ? 1 : 0
      apply()
      disclosure.setHiddenIfChanged(!next.disclosure)
      accessibility()
      return
    }
    UIView.transition(with: row, duration: 0.22, options: [.transitionCrossDissolve, .allowUserInteraction]) {
      apply()
    }
    UIView.animate(springDuration: 0.4, bounce: 0.15, options: [.allowUserInteraction, .beginFromCurrentState]) {
      self.disclosure.setHiddenIfChanged(!next.disclosure)
      self.disclosure.alpha = next.disclosure ? 1 : 0
      self.superview?.layoutIfNeeded()
    }
    accessibility()
  }

  private func accessibility() {
    accessibilityLabel = title.text
    accessibilityHint = mood == .connected ? "Dismisses this message." : "Opens Check Connection."
  }

  /// The glass condenses in place, the way iOS brings in its own.
  private func appear() {
    isHidden = false
    isUserInteractionEnabled = true
    superview?.bringSubviewToFront(self)
    superview?.setNeedsLayout()
    superview?.layoutIfNeeded()
    let still = UIAccessibility.isReduceMotionEnabled
    glass.effect = nil
    row.alpha = 0
    if !still { transform = CGAffineTransform(translationX: 0, y: -14).scaledBy(x: 0.9, y: 0.9) }
    UIView.animate(springDuration: 0.5, bounce: 0.28, options: [.allowUserInteraction, .beginFromCurrentState]) {
      self.glass.effect = Self.material()
      self.row.alpha = 1
      self.transform = .identity
      self.makeRoom(self.bounds.height + 6)
    }
  }

  private func disappear() {
    isUserInteractionEnabled = false
    shown = nil
    let still = UIAccessibility.isReduceMotionEnabled
    UIView.animate(springDuration: 0.34, bounce: 0, options: [.beginFromCurrentState]) {
      self.glass.effect = nil
      self.row.alpha = 0
      self.makeRoom(0)
      if !still { self.transform = CGAffineTransform(translationX: 0, y: -10).scaledBy(x: 0.94, y: 0.94) }
    } completion: { _ in
      guard self.mood == .hidden else { return }
      self.setHiddenIfChanged(true)
      self.transform = .identity
    }
  }

  private static func material() -> UIGlassEffect {
    let effect = UIGlassEffect(style: .regular)
    effect.isInteractive = true
    return effect
  }

  private func applyFonts() {
    title.font = .app(.subheadline, weight: .semibold, traits: traitCollection)
  }

  @objc private func tapped() {
    guard mood != .hidden else { return }
    if mood == .connected { settle(.hidden); return }
    guard let presenter = window?.rootViewController, presenter.presentedViewController == nil else { return }
    presenter.presentSheet(UINavigationController(rootViewController: ConnectionHelp()))
  }
}
