import ExpoModulesCore
import UIKit

/// Only app copy goes through here. Desktop commands such as “Pair a phone” keep their names.
@MainActor func deviceCopy(_ text: String) -> String {
  guard UIDevice.current.userInterfaceIdiom == .pad else { return text }
  return text.replacingOccurrences(of: "iPhone", with: "iPad")
    .replacingOccurrences(of: "this phone", with: "this iPad")
    .replacingOccurrences(of: "This phone", with: "This iPad")
    .replacingOccurrences(of: "your phone", with: "your iPad")
    .replacingOccurrences(of: "Phone no longer paired", with: "iPad no longer paired")
    .replacingOccurrences(of: "already paired a phone", with: "already paired a device")
}

/// The whole interface, as one native view the React root fills the screen
/// with. It holds the app's root view controller, so the screens are UIKit
/// controllers with real navigation, not views inside a SwiftUI host.
final class TasteAppView: ExpoView {
  private let root = RootController()

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    backgroundColor = .systemBackground
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    // The app's tint is the text's colour, sheets and alerts included.
    window?.tintColor = .label
    root.appWindow = window
    guard window != nil, root.parent == nil, let parent = owningController else { return }
    parent.addChild(root)
    root.view.frame = bounds
    root.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    addSubview(root.view)
    root.didMove(toParent: parent)
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    root.view.frame = bounds
  }

  /// The React Native controller this view sits in.
  private var owningController: UIViewController? {
    var responder: UIResponder? = next
    while let current = responder {
      if let controller = current as? UIViewController { return controller }
      responder = current.next
    }
    return nil
  }
}

/// Picks the screen for the link's state, pairing or the chats, and applies
/// the appearance chosen in Settings to the whole window.
final class RootController: UIViewController {
  private let model = AppModel.shared
  private var current: UIViewController?
  private var shown: Screen?
  private var shownKey: String?
  /// Says when the computer is out of reach, over every screen of the chats.
  private let banner = LinkBanner()
  func chatVisible(_ visible: Bool) {
    banner.chatVisible = visible
  }
  private var bannerTop: NSLayoutConstraint!
  private var bannerCenter: NSLayoutConstraint!
  private var bannerWidth: NSLayoutConstraint!
  /// The window the app is in, which carries the appearance.
  weak var appWindow: UIWindow? {
    didSet { applyAppearance() }
  }

  private enum Screen: Equatable { case blank, pairing, revoked, chats }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    view.tintColor = .label
    banner.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(banner)
    bannerTop = banner.topAnchor.constraint(equalTo: view.topAnchor)
    if traitCollection.userInterfaceIdiom == .pad {
      bannerCenter = banner.centerXAnchor.constraint(equalTo: view.leftAnchor)
      bannerWidth = banner.widthAnchor.constraint(lessThanOrEqualToConstant: 320)
    } else {
      bannerCenter = banner.centerXAnchor.constraint(equalTo: view.centerXAnchor)
      bannerWidth = banner.widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -32)
    }
    NSLayoutConstraint.activate([bannerTop, bannerCenter, bannerWidth])
    // The list starts with a heading, which the banner would cover. A chat keeps its place:
    // its newest rows are at the other end.
    banner.makeRoom = { height in
      // The list itself, not its place in a stack: on iPad it moves between the two columns.
      guard let list = AppNavigation.current?.chats else { return }
      list.additionalSafeAreaInsets.top = height
      list.viewIfLoaded?.layoutIfNeeded()
    }
    NotificationCenter.default.addObserver(
      self, selector: #selector(defaultsChanged), name: UserDefaults.didChangeNotification, object: nil)
  }

  /// UIKit runs this again whenever the model's link changes.
  override func updateProperties() {
    super.updateProperties()
    let screen: Screen = model.link.map { link in
      guard link.paired else { return .pairing }
      return link.revoked == true ? .revoked : .chats
    } ?? .blank
    let key = model.link?.cacheOwner
    guard screen != shown || key != shownKey else { return }
    let justPaired = shown == .pairing && screen == .chats && model.link?.phase != .idle
    if key != shownKey, shown == .chats {
      if screen == .chats { AppNavigation.current?.leaveAll() }
      dismiss(animated: false)
    }
    shownKey = key
    shown = screen
    switch screen {
    case .blank: show(nil)
    case .pairing: show(PairingController())
    case .revoked:
      let page = UIViewController()
      var empty = UIContentUnavailableConfiguration.empty()
      empty.text = deviceCopy("Phone no longer paired")
      empty.secondaryText = deviceCopy("Open Settings › Phone in Syntax on your computer to pair again.")
      empty.button.title = "Pair Again"
      empty.buttonProperties.primaryAction = UIAction { [weak self] _ in
        self?.presentSheet(PairingController(rescan: true))
      }
      if let other = model.link?.computers?.first(where: { $0.key != key }) {
        empty.secondaryButton.title = "Switch to \(other.name)"
        empty.secondaryButtonProperties.primaryAction = UIAction { [weak self] _ in
          self?.model.send(["type": "computer.switch", "key": other.key])
        }
      }
      page.contentUnavailableConfiguration = empty
      if presentedViewController != nil { dismiss(animated: false) }
      show(page)
    case .chats:
      show(traitCollection.userInterfaceIdiom == .pad ? PadChatsController() : AppNavigation())
      if justPaired { offerNotifications() }
    }
  }

  private func offerNotifications() {
    let defaults = UserDefaults.standard
    guard !defaults.bool(forKey: "offeredChatNotifications"),
      !defaults.bool(forKey: ChatAlerts.needs), !defaults.bool(forKey: ChatAlerts.finished) else { return }
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
      guard let self, self.shown == .chats, self.presentedViewController == nil,
        self.view.window != nil, UIApplication.shared.applicationState == .active else { return }
      let alert = UIAlertController(title: "Get chat notifications?",
        message: "Choose when Syntax should tell you a chat needs you or has finished.", preferredStyle: .alert)
      alert.addAction(UIAlertAction(title: "Not Now", style: .cancel))
      alert.addAction(UIAlertAction(title: "Choose Notifications", style: .default) { [weak self] _ in
        self?.presentSheet(UINavigationController(rootViewController: NotificationsController()))
      })
      self.present(alert, animated: true)
      defaults.set(true, forKey: "offeredChatNotifications")
    }
  }

  private func show(_ next: UIViewController?) {
    if let current {
      if shown != .chats { AppNavigation.current?.leaveAll() }
      current.willMove(toParent: nil)
      current.view.removeFromSuperview()
      current.removeFromParent()
    }
    current = next
    guard let next else { return }
    addChild(next)
    next.view.frame = view.bounds
    next.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.insertSubview(next.view, belowSubview: banner)
    next.didMove(toParent: self)
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    placeBanner()
  }

  /// Just under the top bar of whatever screen is up, clear of its title and buttons.
  func placeBanner() {
    var top = view.safeAreaInsets.top
    let detail = (current as? PadChatsController)?.detail
    // The list reserves space for the banner. Keep it inside that column, clear of the chat.
    let sidebar = detail?.wide == true ? detail?.chats.navigationController : nil
    if traitCollection.userInterfaceIdiom == .pad {
      let width = sidebar?.view.bounds.width ?? view.bounds.width
      if width > 32, bannerCenter.constant != width / 2 {
        bannerCenter.constant = width / 2
        bannerWidth.constant = width - 32
      }
    }
    if let navigation = sidebar ?? detail ?? (current as? UINavigationController), !navigation.isNavigationBarHidden {
      top = max(top, navigation.navigationBar.convert(navigation.navigationBar.bounds, to: view).maxY)
    }
    let constant = top + 2
    if bannerTop.constant != constant { bannerTop.constant = constant }
  }

  @objc private func defaultsChanged() {
    applyAppearance()
  }

  /// Text size, weight and typeface as traits, so every screen's fonts follow
  /// them. On the window, not this controller: sheets are presented from the
  /// React root above it and would not see its traits.
  private func applyAppearance() {
    guard let window = appWindow else { return }
    let appearance = AppearanceChoice.current
    if let size = appearance.contentSize {
      window.traitOverrides.preferredContentSizeCategory = size
    } else {
      window.traitOverrides.remove(UITraitPreferredContentSizeCategory.self)
    }
    if appearance.bold {
      window.traitOverrides.legibilityWeight = .bold
    } else {
      window.traitOverrides.remove(UITraitLegibilityWeight.self)
    }
    window.traitOverrides[FontDesignTrait.self] = appearance.font
  }
}
