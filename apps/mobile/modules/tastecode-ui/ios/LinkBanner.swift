import UIKit

/// The link's trouble on a small piece of glass under the top bar, over every
/// screen: it appears once the computer has been out of reach for a moment,
/// counts down to the next attempt, and a tap tries again at once. When the
/// link comes back it says so briefly and goes.
final class LinkBanner: UIView {
  private enum Mood: Equatable { case hidden, connecting, waiting, refused, connected }

  /// How long the link may be down before the banner shows, so a drop that
  /// heals by itself never flashes it.
  private static let grace: TimeInterval = 1.2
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
  private let retry = UIImageView(image: Tabler.image("refresh", size: 16))

  private var mood = Mood.hidden
  /// Whether the link has been open since launch: the first attempt of a cold
  /// start is not trouble yet, the chats show it loading.
  private var everOpen = false
  private var troubleSince: Date?
  private var showTimer: Timer?
  private var hideTimer: Timer?
  private var clock: Timer?

  override init(frame: CGRect) {
    super.init(frame: frame)
    isHidden = true
    glass.cornerConfiguration = .capsule()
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
    detail.textColor = .secondaryLabel
    retry.tintColor = .secondaryLabel
    retry.contentMode = .center
    for label in [title, detail] {
      label.numberOfLines = 1
      label.setContentCompressionResistancePriority(.required, for: .horizontal)
    }
    detail.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)

    row.axis = .horizontal
    row.alignment = .center
    row.spacing = 8
    row.setCustomSpacing(6, after: title)
    row.setCustomSpacing(10, after: detail)
    for view in [lead, title, detail, retry] { row.addArrangedSubview(view) }
    glass.contentView.addPinned(row, insets: UIEdgeInsets(top: 10, left: 12, bottom: 10, right: 16))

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
    guard let link, link.paired else {
      reset()
      return
    }
    switch link.phase {
    case .open:
      everOpen = true
      troubleSince = nil
      showTimer?.invalidate()
      showTimer = nil
      if mood != .hidden && mood != .connected { settle(.connected) }
    case .waiting: trouble(.waiting)
    case .refused: trouble(.refused)
    case .connecting, .idle:
      // Before the first open the chats show their own loading; a tap on the
      // banner keeps it, showing the attempt.
      if everOpen || mood != .hidden { trouble(.connecting) }
    }
  }

  /// Shows trouble at once when the banner is already up, otherwise once it has lasted the grace.
  private func trouble(_ next: Mood) {
    hideTimer?.invalidate()
    hideTimer = nil
    if mood != .hidden && mood != .connected {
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
    everOpen = false
    troubleSince = nil
    for timer in [showTimer, hideTimer, clock] { timer?.invalidate() }
    showTimer = nil
    hideTimer = nil
    clock = nil
    if mood != .hidden { settle(.hidden) }
  }

  // MARK: Showing it

  private func settle(_ next: Mood) {
    let was = mood
    mood = next
    clock?.invalidate()
    clock = nil
    if next == .waiting {
      clock = Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
        MainActor.assumeIsolated { self?.fill(animated: true) }
      }
    }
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
    var detail: String?
    var retry = false
  }

  private var shown: Content?

  private func content() -> Content? {
    switch mood {
    case .hidden: return nil
    case .connecting: return Content(spinning: true, title: "Connecting…")
    case .connected: return Content(icon: "check", title: "Connected")
    case .refused: return Content(icon: "alert-circle", title: "Not paired", detail: "Pair again in Settings")
    case .waiting:
      let left = (model.link?.retryAt).map { $0 / 1000 - Date().timeIntervalSince1970 } ?? 0
      // Once the countdown runs out an attempt is under way until it opens or fails again.
      guard left > 0.05 else {
        return Content(spinning: true, title: "Not connected", detail: "Retrying…")
      }
      return Content(
        icon: "wifi-off", title: "Not connected", detail: "Retrying in \(Int(left.rounded(.up)))s", retry: true)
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
      self.detail.text = next.detail
    }
    let reshape = previous?.title != next.title || (previous?.detail == nil) != (next.detail == nil)
      || previous?.retry != next.retry || previous?.spinning != next.spinning
    guard animated, window != nil, reshape else {
      // A countdown step changes only digits of one width; nothing moves.
      apply()
      detail.setHiddenIfChanged(next.detail == nil)
      retry.setHiddenIfChanged(!next.retry)
      accessibility()
      return
    }
    UIView.transition(with: row, duration: 0.22, options: [.transitionCrossDissolve, .allowUserInteraction]) {
      apply()
    }
    UIView.animate(springDuration: 0.4, bounce: 0.15, options: [.allowUserInteraction, .beginFromCurrentState]) {
      self.detail.setHiddenIfChanged(next.detail == nil)
      self.retry.setHiddenIfChanged(!next.retry)
      self.retry.alpha = next.retry ? 1 : 0
      self.superview?.layoutIfNeeded()
    }
    accessibility()
  }

  private func accessibility() {
    accessibilityLabel = [title.text, detail.text].compactMap { $0 }.joined(separator: ", ")
    accessibilityHint = mood == .waiting ? "Tries to connect again now." : nil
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
    }
  }

  private func disappear() {
    isUserInteractionEnabled = false
    shown = nil
    let still = UIAccessibility.isReduceMotionEnabled
    UIView.animate(springDuration: 0.34, bounce: 0, options: [.beginFromCurrentState]) {
      self.glass.effect = nil
      self.row.alpha = 0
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
    detail.font = UIFont.app(.subheadline, traits: traitCollection).monospacedDigits
  }

  @objc private func tapped() {
    switch mood {
    case .waiting:
      UIImpactFeedbackGenerator(style: .light).impactOccurred()
      model.send(["type": "reconnect"])
    case .connected:
      settle(.hidden)
    case .hidden, .connecting, .refused:
      break
    }
  }
}
