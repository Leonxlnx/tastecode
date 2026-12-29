import UIKit

/// One button owns both lines and the gap between them. A separate subtitle
/// lets the navigation bar take a tap in the gap as a scroll to the top.
final class ChatMenuTitle: UIButton {
  private let name = UILabel()
  private let detail = UILabel()
  private let arrow = UIImageView()
  private var arrowCenter: NSLayoutConstraint!
  // The bar clips its title view to rounded corners, even without a background.
  private let inset: CGFloat = 6
  private let gap: CGFloat = 4

  override init(frame: CGRect) {
    super.init(frame: frame)
    showsMenuAsPrimaryAction = true
    isAccessibilityElement = true
    name.lineBreakMode = .byTruncatingMiddle
    detail.lineBreakMode = .byTruncatingMiddle
    detail.textColor = .secondaryLabel
    arrow.tintColor = .label
    arrow.setContentCompressionResistancePriority(.required, for: .horizontal)
    let lines = UIStackView(arrangedSubviews: [name, detail])
    lines.axis = .vertical
    lines.alignment = .leading
    lines.isUserInteractionEnabled = false
    lines.translatesAutoresizingMaskIntoConstraints = false
    arrow.translatesAutoresizingMaskIntoConstraints = false
    addSubview(lines)
    addSubview(arrow)
    arrowCenter = arrow.centerYAnchor.constraint(equalTo: name.firstBaselineAnchor)
    NSLayoutConstraint.activate([
      lines.centerYAnchor.constraint(equalTo: centerYAnchor),
      lines.leadingAnchor.constraint(equalTo: leadingAnchor, constant: inset),
      lines.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -inset),
      arrow.leadingAnchor.constraint(equalTo: name.trailingAnchor, constant: gap),
      arrow.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -inset),
      arrowCenter,
    ])
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override var intrinsicContentSize: CGSize {
    // Reserve the arrow even offline. The project can be wider than the whole first line.
    let first = name.intrinsicContentSize.width + gap + arrow.intrinsicContentSize.width
    return CGSize(width: ceil(max(first, detail.intrinsicContentSize.width)) + 2 * inset, height: 44)
  }

  func show(_ title: String?, subtitle: String? = nil, menu: UIMenu?,
    in item: UINavigationItem, traits: UITraitCollection) {
    guard let title, !title.isEmpty else { item.titleView = nil; return }
    // Keep taking taps offline. Disabling interaction passes them to the bar.
    if self.menu !== menu { self.menu = menu }
    let available = menu != nil
    arrow.alpha = available ? 1 : 0
    accessibilityTraits = available ? .button : [.header, .staticText]
    accessibilityLabel = available ? title + ", Actions Menu" : title
    accessibilityValue = subtitle
    // Both lines have to fit in the bar even at accessibility sizes.
    let heading = UIFont.app(.callout, weight: .semibold, traits: traits)
    let caption = UIFont.app(.caption1, weight: .medium, traits: traits)
    let font = heading.withSize(min(heading.pointSize, subtitle == nil ? 24 : 18))
    let small = caption.withSize(min(caption.pointSize, 13))
    guard item.titleView !== self || name.text != title || detail.text != subtitle
      || name.font != font || detail.font != small else { return }
    name.text = title
    name.font = font
    detail.text = subtitle
    detail.font = small
    detail.setHiddenIfChanged(subtitle == nil)
    arrow.image = UIImage(systemName: "chevron.down", withConfiguration:
      UIImage.SymbolConfiguration(pointSize: font.pointSize * 0.69, weight: .semibold))
    arrowCenter.constant = -font.xHeight / 2
    invalidateIntrinsicContentSize()
    // The bar measures a title view only when it is given one. A rename can change its width.
    if item.titleView === self { item.titleView = nil }
    bounds.size = intrinsicContentSize
    item.titleView = self
  }
}

final class AppNavigation: UINavigationController {
  static weak var current: AppNavigation?
  let chats = ChatsController()
  private(set) var wide = false
  private var preparing: ChatController?

  private func cancelOpening() {
    preparing?.leave()
    preparing = nil
  }

  init() {
    super.init(rootViewController: chats)
    Self.current = self
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func open(_ route: Route, showQueue: Bool = false) {
    cancelOpening()
    // Keep the search results, but give the chat the space the keyboard occupied.
    if wide { chats.navigationItem.searchController?.searchBar.searchTextField.resignFirstResponder() }
    let next: UIViewController
    switch route {
    case .chat(let id):
      // One screen per chat: its store reports to a single transcript, so a second screen of the
      // same chat would leave the first one standing still.
      if let shown = viewControllers.first(where: { ($0 as? ChatController)?.threadId == id }) {
        if shown !== topViewController { popToViewController(shown, animated: true) }
        if showQueue { (shown as? ChatController)?.showQueue() }
        updateSelection()
        return
      }
      let chat = ChatController(threadId: id)
      // Keep just one incoming screen. Leave the current screen in place while
      // the layout queue measures the first page, including a locally saved one.
      if view.window != nil, PhoneQueue.shared.newChat(id) == nil {
        preparing = chat
        let owner = AppModel.shared.link?.cacheOwner
        let display = { [weak self, weak chat] in
          guard let self, let chat, self.preparing === chat else { return }
          guard owner == AppModel.shared.link?.cacheOwner, self.view.window != nil,
            self === AppNavigation.current else { self.cancelOpening(); return }
          self.preparing = nil
          self.showScreen(chat)
          if showQueue { chat.showQueue() }
        }
        chat.prepare(in: view.bounds, ready: display)
        // A slow first connection still needs to show its loading or retry UI.
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.18, execute: display)
        return
      }
      next = chat
    case .newChat(let project, let text):
      next = NewChatController(project: project, text: text)
    }
    showScreen(next)
  }

  private func showScreen(_ next: UIViewController) {
    if wide {
      setViewControllers([next], animated: false)
      updateSelection()
    } else if next is NewChatController, viewControllers.contains(where: { $0 is NewChatController }) {
      // They share one draft; the new screen takes it over with the project it was opened for.
      setViewControllers(viewControllers.filter { !($0 is NewChatController) } + [next], animated: true)
    } else {
      pushViewController(next, animated: true)
    }
  }

  /// The whole stack is going away, which its screens are not told about one by one.
  func leaveAll() {
    cancelOpening()
    for case let chat as ChatController in viewControllers { chat.leave() }
  }

  // Only the list changes parent. The chat, keyboard and transcript stay in this stack.
  func setWide(_ next: Bool, sidebar: UINavigationController) {
    guard next != wide else { return }
    wide = next
    let detail = viewControllers.filter { $0 !== chats && !($0 is EmptyChatController) }
    if next {
      setViewControllers(detail.isEmpty ? [EmptyChatController()] : detail, animated: false)
      sidebar.setViewControllers([chats], animated: false)
    } else {
      sidebar.setViewControllers([], animated: false)
      setViewControllers([chats] + detail, animated: false)
    }
    updateSelection()
  }

  func updateSelection() {
    guard traitCollection.userInterfaceIdiom == .pad else { return }
    let id = (topViewController as? ChatController)?.threadId
    (parent as? PadChatsController)?.selectChat(id)
    chats.showSelection(wide ? id : nil)
  }

  func backToList() {
    cancelOpening()
    if wide {
      setViewControllers([EmptyChatController()], animated: false)
      updateSelection()
    } else {
      popToRootViewController(animated: !UIAccessibility.isReduceMotionEnabled)
    }
  }
}

private final class EmptyChatController: UIViewController {
  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    var empty = UIContentUnavailableConfiguration.empty()
    empty.text = "Select a chat"
    empty.button.title = "New Chat"
    empty.buttonProperties.primaryAction = UIAction { _ in AppNavigation.current?.open(.newChat(project: nil)) }
    contentUnavailableConfiguration = empty
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    navigationController?.setToolbarHidden(true, animated: false)
  }
}

/// A permanent sidebar at regular width. Both columns use standard navigation bars.
final class PadChatsController: UIViewController {
  let detail = AppNavigation()
  private let sidebar = UINavigationController()
  private let rule = UIView()
  private let backdrop = UIButton(type: .custom)
  private let divider = UIView()
  private var review: ChangesSheet?

  func selectChat(_ id: String?) {
    guard let review, review.threadId != id else { return }
    closeReview()
  }

  func openReview(_ sheet: ChangesSheet) {
    guard review == nil, (detail.topViewController as? ChatController)?.threadId == sheet.threadId else { return }
    view.endEditing(true)
    review = sheet
    addChild(sheet)
    sheet.view.backgroundColor = .systemBackground
    sheet.view.clipsToBounds = true
    sheet.view.layer.cornerCurve = .continuous
    view.addSubview(sheet.view)
    sheet.didMove(toParent: self)
    view.setNeedsLayout()
    UIAccessibility.post(notification: .screenChanged, argument: sheet.navigationBar)
  }

  func closeReview() {
    guard let review else { return }
    review.willMove(toParent: nil)
    review.view.removeFromSuperview()
    review.removeFromParent()
    self.review = nil
    (detail.topViewController as? ChatController)?.setReviewDocked(false)
    backdrop.isHidden = true
    divider.isHidden = true
    view.setNeedsLayout()
    UIAccessibility.post(notification: .layoutChanged, argument: detail.navigationBar)
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    rule.backgroundColor = .separator
    // Search belongs to the sidebar. The chat still needs to present its own sheets.
    sidebar.definesPresentationContext = true
    for child in [sidebar, detail] {
      addChild(child)
      view.addSubview(child.view)
      child.didMove(toParent: self)
    }
    view.addSubview(rule)
    backdrop.backgroundColor = UIColor.black.withAlphaComponent(0.28)
    backdrop.isAccessibilityElement = false
    backdrop.isHidden = true
    backdrop.addAction(UIAction { [weak self] _ in self?.review?.requestClose() }, for: .touchUpInside)
    view.addSubview(backdrop)
    divider.backgroundColor = .separator
    divider.isHidden = true
    view.addSubview(divider)
    registerForTraitChanges([UITraitHorizontalSizeClass.self, UITraitPreferredContentSizeCategory.self]) { (host: PadChatsController, _) in
      host.view.setNeedsLayout()
    }
  }

  override func viewWillLayoutSubviews() {
    super.viewWillLayoutSubviews()
    let wide = traitCollection.horizontalSizeClass == .regular
    if wide != detail.wide, let transition = detail.transitionCoordinator, transition.isInteractive {
      transition.animate(alongsideTransition: nil) { [weak self] _ in self?.view.setNeedsLayout() }
      return
    }
    let bounds = view.bounds
    let large = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
    let dock = review != nil && wide && bounds.width >= (large ? 1340 : 1100)
    let listWidth = large ? min(480, floor(bounds.width * 0.45))
      : dock ? 300 : min(360, max(300, floor(bounds.width * 0.32)))
    let width = wide ? listWidth : 0
    let inspector = dock ? floor((bounds.width - width) * 0.51) : 0
    sidebar.view.isHidden = !wide
    rule.isHidden = !wide
    if wide {
      sidebar.view.frame = CGRect(x: 0, y: 0, width: width, height: view.bounds.height)
      rule.frame = CGRect(x: width, y: 0, width: 1 / max(1, traitCollection.displayScale), height: view.bounds.height)
    }
    detail.view.frame = CGRect(x: width, y: 0, width: bounds.width - width - inspector, height: bounds.height)
    detail.setWide(wide, sidebar: sidebar)
    (parent as? RootController)?.placeBanner()
    guard let review else { return }
    (detail.topViewController as? ChatController)?.setReviewDocked(dock)
    backdrop.frame = bounds
    backdrop.isHidden = dock
    divider.isHidden = !dock
    review.view.accessibilityViewIsModal = !dock
    review.view.layer.cornerRadius = dock ? 0 : 26
    if dock {
      let edge = bounds.width - inspector
      divider.frame = CGRect(x: edge - 0.5, y: 0, width: 0.5, height: bounds.height)
      review.view.frame = CGRect(x: edge, y: 0, width: inspector, height: bounds.height)
    } else {
      let room = view.safeAreaLayoutGuide.layoutFrame.insetBy(dx: wide ? 28 : 8, dy: wide ? 24 : 8)
      let panel = min(room.width, 1000)
      review.view.frame = CGRect(x: room.midX - panel / 2, y: room.minY, width: panel, height: room.height)
    }
  }

  override var keyCommands: [UIKeyCommand]? {
    func command(_ title: String, _ key: String, _ action: Selector) -> UIKeyCommand {
      let item = UIKeyCommand(input: key, modifierFlags: .command, action: action)
      item.discoverabilityTitle = title
      return item
    }
    if !backdrop.isHidden {
      let escape = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(back))
      escape.discoverabilityTitle = "Close Review"
      return [escape, command("Close Review", "[", #selector(back))]
    }
    return [
      command("New Chat", "n", #selector(newChat)),
      command("Search", "f", #selector(search)),
      command("Send", "\r", #selector(send)),
      command("Stop", ".", #selector(stop)),
      command("Back", "[", #selector(back)),
    ]
  }

  @objc private func newChat() { detail.open(.newChat(project: nil)) }
  @objc private func back() {
    if let review { review.requestClose() } else { detail.backToList() }
  }
  @objc private func search() {
    if !detail.wide { detail.popToRootViewController(animated: false) }
    guard let search = detail.chats.navigationItem.searchController else { return }
    search.isActive = true
    search.searchBar.becomeFirstResponder()
  }

  @objc private func send() {
    guard backdrop.isHidden else { return }
    guard detail.chats.navigationItem.searchController?.searchBar.searchTextField.isFirstResponder != true else { return }
    (detail.topViewController as? ChatController)?.sendDraft()
    (detail.topViewController as? NewChatController)?.sendDraft()
  }

  @objc private func stop() { (detail.topViewController as? ChatController)?.stopTurn() }
}
