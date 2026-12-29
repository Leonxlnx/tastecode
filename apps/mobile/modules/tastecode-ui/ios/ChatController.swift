import UIKit

/// One chat: the transcript, the composer (or the decision the agent waits
/// for) over its bottom edge, and the title's menu to rename, pin or archive it.
final class ChatController: UIViewController {
  private let model = AppModel.shared
  let threadId: String
  private let store: ThreadStore
  private let transcript: TranscriptController
  private let localChat: Bool
  private var bar: ChatBarView!
  func setReviewDocked(_ docked: Bool) { bar?.reviewDocked = docked }
  private var jumpToken = 0
  private let menuTitle = ChatMenuTitle()
  private lazy var actions = UIMenu(children: [
    UIDeferredMenuElement.uncached { [weak self] complete in
      complete(self?.titleMenu()?.children ?? [])
    }
  ])
  private let changes = UIButton(type: .system)
  private lazy var changesItem = UIBarButtonItem(customView: changes)

  init(threadId: String) {
    self.threadId = threadId
    localChat = PhoneQueue.shared.newChat(threadId) != nil
    store = AppModel.shared.thread(threadId)
    transcript = TranscriptController(model: AppModel.shared, store: store, jumpToken: 0)
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    navigationItem.largeTitleDisplayMode = .never
    // The title sits by the back button, with room for its menu and the changes.
    navigationItem.style = .editor

    if localChat {
      NotificationCenter.default.addObserver(self, selector: #selector(connectedChat(_:)), name: PhoneQueue.started, object: nil)
    }
    addChild(transcript)
    transcript.view.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(transcript.view)
    transcript.didMove(toParent: self)

    bar = ChatBarView(store: store) { [weak self] in self?.sent() }
    bar.host = self
    transcript.onDraft = { [weak self] text in self?.bar.insert(text) }
    transcript.onQuote = { [weak self] in self?.bar.quote($0) }
    changes.isPointerInteractionEnabled = true
    bar.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(bar)
    let column = view.chatColumn()
    // Let long drafts scroll before they cover the last few lines of the chat.
    let room = bar.topAnchor.constraint(greaterThanOrEqualTo: view.safeAreaLayoutGuide.topAnchor, constant: 144)
    room.priority = .init(999)
    NSLayoutConstraint.activate([
      room,
      transcript.view.leadingAnchor.constraint(equalTo: column.leadingAnchor),
      transcript.view.trailingAnchor.constraint(equalTo: column.trailingAnchor),
      transcript.view.topAnchor.constraint(equalTo: view.topAnchor),
      transcript.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
      bar.leadingAnchor.constraint(equalTo: column.leadingAnchor),
      bar.trailingAnchor.constraint(equalTo: column.trailingAnchor),
      // Above the keyboard when it is up, above the home indicator when not.
      bar.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
    ])

    registerForTraitChanges([
      UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self, FontDesignTrait.self,
    ]) { (chat: ChatController, _: UITraitCollection) in
      // The changes button's counts are set in the chosen type.
      chat.applied = nil
      chat.setNeedsUpdateProperties()
    }
    changes.addAction(UIAction { [weak self] _ in
      guard let self else { return }
      self.presentSheet(ChangesSheet(threadId: self.threadId, onComment: self.bar.insert))
    }, for: .touchUpInside)
  }

  private var opened = false
  private var appeared = false

  func prepare(in bounds: CGRect, ready: @escaping () -> Void) {
    transcript.firstPage = ready
    view.frame = bounds
    view.layoutIfNeeded()
    opened = true
    model.openThread(threadId)
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    (navigationController?.parent as? RootController)?.chatVisible(true)
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    if isMovingFromParent || navigationController?.topViewController !== self {
      (navigationController?.parent as? RootController)?.chatVisible(false)
    }
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    appeared = true
    navigationController?.setToolbarHidden(true, animated: animated)
    (navigationController as? AppNavigation)?.updateSelection()
    if !opened && !localChat {
      opened = true
      model.openThread(threadId)
    }
    if opened { model.markSeen(threadId) }
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    // Only when the chat is left: a panel over it does not close it.
    if isMovingFromParent { leave() }
  }

  /// Taken out of the stack from under another screen, it disappeared long before it was left.
  override func didMove(toParent parent: UIViewController?) {
    super.didMove(toParent: parent)
    if parent == nil { leave() }
  }

  func leave() {
    guard opened else { return }
    opened = false
    // Whatever happened while it was open was seen too.
    if appeared { model.markSeen(threadId) }
    model.closeThread(threadId)
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    // The transcript scrolls under the composer and stops short of hiding behind it.
    let covered = view.bounds.height - view.safeAreaInsets.bottom - bar.frame.minY
    transcript.bottomBar(max(0, covered))
  }

  /// What the bars were last drawn from.
  private var applied: (meta: ThreadMetaView?, open: Bool, removed: Bool)?

  /// UIKit runs this again whenever the chat's setup or the link changes, and
  /// on its own passes: the bars change only when those did.
  override func updateProperties() {
    super.updateProperties()
    let meta = store.meta
    let open = model.link?.phase == .open
    let removed = traitCollection.userInterfaceIdiom == .phone && model.link?.revoked == true
    if let applied, applied.meta == meta, applied.open == open, applied.removed == removed { return }
    defer { applied = (meta, open, removed) }
    if removed {
      var empty = UIContentUnavailableConfiguration.empty()
      empty.text = "Your chats are on your computer"
      empty.secondaryText = "This phone is no longer paired. In Syntax on your computer, open Settings › Phone and choose Pair a phone."
      var scan = UIButton.Configuration.glass()
      scan.title = "Scan New Code"
      empty.button = scan
      empty.buttonProperties.primaryAction = UIAction { [weak self] _ in
        guard let self, model.link?.revoked == true else { return }
        presentSheet(PairingController(rescan: true))
      }
      contentUnavailableConfiguration = empty
    } else if applied?.removed == true {
      contentUnavailableConfiguration = nil
    }
    // A first message on its way knows its project before the chat is there.
    let queued = localChat ? PhoneQueue.shared.newChat(threadId) : nil
    title = meta?.title ?? queued?.shortTitle ?? (open ? "" : "Chat")
    let project = meta?.projectName ?? queued?.projectName
    let path = meta?.projectPath ?? queued?.project
    let ownFolder = path.map { model.area("changes.folders", as: [String].self)?.contains($0) == true } ?? false
    menuTitle.show(title, subtitle: ownFolder || project?.isEmpty == true ? nil : project,
      menu: open ? actions : nil, in: navigationItem, traits: traitCollection)
    if applied?.open != open { transcript.refreshWorkControls() }
    if let old = applied?.meta?.approval, old.id != meta?.approval?.id, open, meta?.status == .ready,
      old.id != localDecision, view.window != nil
    {
      showAnswered()
    }
    transcript.onImageReply = nil
    if open, meta?.setup.images == true, meta?.approval == nil, meta?.questions == nil {
      transcript.onImageReply = { [weak self] image, notes in
        // A request may have come up while the person was drawing; the draft waits behind it.
        guard let self else { return }
        self.bar.attach(image)
        if let notes, !notes.isEmpty { self.bar.insert(notes) }
      }
    }
    if open, meta?.approval != nil || meta?.questions != nil,
      let counts = meta?.changes
    {
      let font = UIFont.app(.subheadline, weight: .medium, traits: traitCollection)
      let text = NSMutableAttributedString(
        string: "+\(counts.added)", attributes: [.font: font, .foregroundColor: UIColor.systemGreen])
      text.append(
        NSAttributedString(string: " −\(counts.removed)", attributes: [.font: font, .foregroundColor: UIColor.systemRed]))
      var button = UIButton.Configuration.plain()
      button.attributedTitle = AttributedString(text)
      button.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 8, bottom: 0, trailing: 8)
      changes.configuration = button
      changes.accessibilityLabel = "Changes: \(counts.files) files"
      changes.sizeToFit()
      navigationItem.rightBarButtonItem = changesItem
    } else {
      navigationItem.rightBarButtonItem = nil
    }
  }

  var localDecision: String?

  private func showAnswered() {
    UIAccessibility.post(notification: .announcement, argument: "Answered on the computer")
  }

  @objc private func connectedChat(_ note: Notification) {
    guard note.userInfo?["id"] as? String == threadId, let real = note.userInfo?["thread"] as? String,
      let nav = navigationController, let index = nav.viewControllers.firstIndex(of: self) else { return }
    var screens = nav.viewControllers
    screens[index] = ChatController(threadId: real)
    nav.setViewControllers(screens, animated: false)
    (nav as? AppNavigation)?.updateSelection()
  }

  func sendDraft() { bar?.send() }

  func stopTurn() {
    guard let meta = store.meta, meta.running, meta.elsewhere == nil, model.link?.phase == .open else { return }
    perform(["type": "thread.stop", "threadId": threadId])
  }

  private func sent() {
    jumpToken += 1
    showQueue()
  }

  func showQueue() {
    guard isViewLoaded else { return }
    transcript.followQueue()
  }

  private func titleMenu() -> UIMenu? {
    guard let meta = store.meta else { return nil }
    let id = threadId
    var links: [UIMenuElement] = []
    if !store.showingSavedRows, meta.status == .ready, model.link?.phase == .open {
      links.append(ChatLife.tools(self, threadId: id))
      var work: [UIMenuElement] = [
        UIAction(title: "Background Tasks", image: Tabler.image("list-check")) { [weak self] _ in
          let page = BackgroundWork()
          page.threadId = id
          page.insert = { [weak self] in self?.bar.insert($0) }
          self?.presentSheet(UINavigationController(rootViewController: page))
        },
        UIAction(title: "Saved Prompts", image: Tabler.image("quote")) { [weak self] _ in
          let page = SavedPrompts()
          page.insert = { [weak self] in self?.bar.insert($0) }
          self?.presentSheet(UINavigationController(rootViewController: page))
        },
      ]
      if let path = meta.projectPath {
        work.append(UIAction(title: "Parallel Runs", image: Tabler.image("columns-2")) { [weak self] _ in
          let page = RunGroups()
          page.path = path
          page.threadId = id
          self?.presentSheet(UINavigationController(rootViewController: page))
        })
      }
      links.append(UIMenu(title: "Automation", image: Tabler.image("bolt"), children: work))
      if let path = meta.projectPath {
        links.append(UIAction(title: "Terminal", image: Tabler.image("terminal")) { [weak self] _ in
          self?.presentSheet(TerminalScreen(threadId: id, projectPath: path))
        })
      }
    }
    if !store.showingSavedRows, meta.status == .ready, meta.projectPath != nil, model.link?.phase == .open {
      links.append(UIMenu(title: "Git", image: Tabler.image("git-branch"), children: [
        UIAction(title: "Commit…", image: Tabler.image("git-commit")) { [weak self] _ in self?.presentSheet(CommitScreen(threadId: id)) },
        UIAction(title: "Branch…", image: Tabler.image("git-branch")) { [weak self] _ in
          self?.presentSheet(UINavigationController(rootViewController: BranchPicker(threadId: id)))
        },
        UIAction(title: "Pull Request…", image: Tabler.image("git-pull-request")) { [weak self] _ in
          self?.presentSheet(UINavigationController(rootViewController: PullRequestScreen(threadId: id)))
        },
      ]))
    }
    if id.range(of: #"^[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,255}\z"#, options: .regularExpression) != nil {
      links.append(UIAction(title: "Copy Chat Link", image: Tabler.image("copy")) { _ in
        UIPasteboard.general.string = "tastecode://chat/\(id)"
      })
    }
    return UIMenu(children: links + [
      UIAction(title: "Rename…", image: Tabler.image("pencil")) { [weak self] _ in self?.rename(meta.title) },
      UIAction(title: meta.pinned ? "Unpin" : "Pin", image: Tabler.image(meta.pinned ? "pinned-off" : "pin")) {
        [weak self] _ in self?.perform(["type": "thread.pin", "threadId": id, "pinned": !meta.pinned])
      },
      meta.archived
        ? UIAction(title: "Restore", image: Tabler.image("restore")) { [weak self] _ in
          self?.perform(["type": "thread.restore", "threadId": id])
        }
        : UIAction(title: "Archive", image: Tabler.image("archive")) { [weak self] _ in
          self?.perform(["type": "thread.archive", "threadId": id])
        },
    ])
  }

  private func rename(_ current: String) {
    let alert = UIAlertController(title: "Rename Chat", message: nil, preferredStyle: .alert)
    alert.addTextField { field in
      field.text = current
      field.placeholder = "Title"
      field.clearButtonMode = .whileEditing
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Rename", style: .default) { [weak self, weak alert] _ in
      guard let self else { return }
      let title = alert?.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      guard !title.isEmpty else { return }
      self.perform(["type": "thread.rename", "threadId": self.threadId, "title": title])
    })
    present(alert, animated: true)
  }

  private func perform(_ action: [String: Any]) {
    model.perform(action) { [weak self] message in self?.showProblem(message) }
  }
}

/// A chat that does not exist yet: the project it will start in, and the
/// composer every chat has. Once started it gives its place to the chat.
final class NewChatController: UIViewController {
  private let model = AppModel.shared
  private let project: String?
  private let bar = GlassBar()
  private var composer: ComposerView!
  private let picker = ProjectPicker()
  private let sent = SentMessage()
  /// What was sent, shown while the chat starts.
  private var pending: String? {
    didSet { setNeedsUpdateProperties() }
  }
  private var applied: (chat: NewChatView, projects: [ProjectView], link: LinkView?, pending: String?)?

  private var appliedProject = false
  private var initialText: String?

  init(project: String?, text: String? = nil) {
    initialText = text
    self.project = project
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    title = "New Chat"
    navigationItem.largeTitleDisplayMode = .never
    model.send(["type": "newChat.open", "projectPath": project.map { $0 as Any } ?? NSNull()])

    let model = model
    composer = ComposerView(
      draftKey: "new:\(project ?? model.newChat.projectPath ?? "")",
      state: ComposerState(placeholder: "Message", setup: model.newChat.setup),
      actions: SetupActions(
        model: { source, picked in model.send(["type": "newChat.set", "sourceKey": source, "model": picked]) },
        effort: { effort in model.send(["type": "newChat.set", "effort": effort]) },
        tier: { tier in model.send(["type": "newChat.set", "tier": tier.map { $0 as Any } ?? NSNull()]) },
        access: { mode in model.send(["type": "newChat.set", "access": mode]) }
      ),
      onSend: { [weak self] send in self?.started(send.threadId.isEmpty ? send.id : send.threadId) })
    composer.host = self
    composer.liveSetup = { model.newChat.setup }
    bar.show(composer, animated: false)

    picker.onAddProject = { [weak self] in self?.addProject() }
    sent.setHiddenIfChanged(true)
    let room = UILayoutGuide()
    view.addLayoutGuide(room)
    for part in [picker, sent, bar] as [UIView] {
      part.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(part)
    }
    let column = view.chatColumn()
    NSLayoutConstraint.activate([
      bar.leadingAnchor.constraint(equalTo: column.leadingAnchor, constant: 10),
      bar.trailingAnchor.constraint(equalTo: column.trailingAnchor, constant: -10),
      bar.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -6),
      picker.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 32),
      picker.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -32),
      // In the middle of the space between the title bar and the composer.
      room.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      room.bottomAnchor.constraint(equalTo: bar.topAnchor),
      picker.centerYAnchor.constraint(equalTo: room.centerYAnchor),
      sent.leadingAnchor.constraint(equalTo: column.leadingAnchor),
      sent.trailingAnchor.constraint(equalTo: column.trailingAnchor),
      sent.topAnchor.constraint(equalTo: view.topAnchor),
      sent.bottomAnchor.constraint(equalTo: bar.topAnchor),
    ])
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    navigationController?.setToolbarHidden(true, animated: animated)
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    if let initialText {
      self.initialText = nil
      composer.insert(initialText)
    }
  }

  /// UIKit runs this again whenever the new chat's setup, the projects or the link change.
  override func updateProperties() {
    super.updateProperties()
    var chat = model.newChat
    let folders = Set(model.area("changes.folders", as: [String].self) ?? [])
    let ownFolder = chat.projectPath.map(folders.contains) == true
    // Keep the new chat's path for delivery. Its generated name is not a project
    // to choose again, nor are the private folders of other chats.
    if ownFolder { chat.projectName = "No project" }
    let projects = model.chats.projects.compactMap { project -> ProjectView? in
      guard folders.contains(project.path) else { return project }
      guard project.path == chat.projectPath else { return nil }
      var choice = project
      choice.name = "No project"
      return choice
    }
    let link = model.link
    if let applied, applied.chat == chat, applied.projects == projects, applied.link == link,
      applied.pending == pending
    {
      return
    }
    applied = (chat, projects, link, pending)
    if pending == nil, let path = chat.projectPath, project == nil || path == project || appliedProject {
      composer.draftKey = "new:\(path)"
      appliedProject = true
    }
    composer.show(
      ComposerState(
        placeholder: ownFolder ? "Message" : chat.projectName.map { "Ask anything in \($0)" } ?? "Message",
        setup: chat.setup,
        enabled: link?.phase == .open && pending == nil && chat.projectPath != nil && appliedProject))
    picker.show(chat, projects: projects, computer: link?.computerName ?? "your computer")
    picker.setHiddenIfChanged(pending != nil)
    sent.setHiddenIfChanged(pending == nil)
    if let pending { sent.show(pending) }
  }

  func sendDraft() { composer?.send() }

  private func addProject() {
    weak var presented: UIViewController?
    let browser = FolderBrowser { [model] path in
      presented?.dismiss(animated: true)
      model.send(["type": "newChat.set", "projectPath": path])
    }
    presented = browser
    present(browser, animated: true)
  }

  private func started(_ threadId: String) {
    guard let navigation = navigationController else { return }
    var stack = navigation.viewControllers
    guard let index = stack.firstIndex(of: self) else { return }
    stack[index] = ChatController(threadId: threadId)
    navigation.setViewControllers(stack, animated: false)
    (navigation as? AppNavigation)?.updateSelection()
  }
}

/// The project name, large, as the menu that changes it, and where the chat will run.
private final class ProjectPicker: UIView {
  var onAddProject: () -> Void = {}
  private let model = AppModel.shared
  private let empty = UILabel()
  private let add = UIButton(configuration: .glass())
  private let button = UIButton(type: .custom)
  private let name = UILabel()
  private let chevron = UIImageView(image: Tabler.image("chevron-down", size: 15))
  private let place = UILabel()
  private var chat = NewChatView.empty
  private var projects: [ProjectView] = []

  override init(frame: CGRect) {
    super.init(frame: frame)
    empty.text = "Add a project to start"
    empty.textAlignment = .center
    empty.numberOfLines = 0
    add.configuration?.title = "Add Project"
    add.configuration?.baseForegroundColor = .label
    add.addAction(UIAction { [weak self] _ in self?.onAddProject() }, for: .touchUpInside)

    name.textColor = .label
    name.lineBreakMode = .byTruncatingTail
    chevron.tintColor = .tertiaryLabel
    chevron.setContentHuggingPriority(.required, for: .horizontal)
    let line = UIStackView(arrangedSubviews: [name, chevron])
    line.axis = .horizontal
    line.alignment = .center
    line.spacing = 6
    line.isUserInteractionEnabled = false
    line.translatesAutoresizingMaskIntoConstraints = false
    button.addSubview(line)
    NSLayoutConstraint.activate([
      line.topAnchor.constraint(equalTo: button.topAnchor),
      line.bottomAnchor.constraint(equalTo: button.bottomAnchor),
      line.leadingAnchor.constraint(equalTo: button.leadingAnchor),
      line.trailingAnchor.constraint(equalTo: button.trailingAnchor),
    ])
    button.showsMenuAsPrimaryAction = true
    button.preferredMenuElementOrder = .fixed
    button.menu = UIMenu(children: [
      UIDeferredMenuElement.uncached { [weak self] completion in completion(self?.menu() ?? []) }
    ])
    // As tall as the name, not a button's usual minimum.
    button.setContentCompressionResistancePriority(.init(1), for: .vertical)
    place.textColor = .secondaryLabel
    place.textAlignment = .center
    place.numberOfLines = 0

    let column = UIStackView(arrangedSubviews: [empty, add, button, place])
    column.axis = .vertical
    column.alignment = .center
    column.spacing = 6
    column.setCustomSpacing(14, after: empty)
    addPinned(column)
    applyFonts()
    registerForTraitChanges([
      UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self, FontDesignTrait.self,
    ]) { (picker: ProjectPicker, _: UITraitCollection) in
      picker.applyFonts()
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  private func applyFonts() {
    let title = UIFont.app(.title2, weight: .semibold, traits: traitCollection)
    empty.font = title
    name.font = title
    place.font = .app(.subheadline, traits: traitCollection)
  }

  func show(_ chat: NewChatView, projects: [ProjectView], computer: String) {
    self.chat = chat
    self.projects = projects
    let none = projects.isEmpty
    empty.setHiddenIfChanged(!none)
    add.setHiddenIfChanged(!none)
    button.setHiddenIfChanged(none)
    place.setHiddenIfChanged(none)
    name.text = chat.projectName ?? "Choose a project"
    place.text = chat.isolate ? "In a private checkout on \(computer)" : "On \(computer)"
    button.accessibilityLabel = "Project: \(chat.projectName ?? "none")"
  }

  private func menu() -> [UIMenuElement] {
    let model = model
    let hints = projectHints(projects.map { (name: $0.name, path: $0.path) })
    let picks = projects.map { project in
      UIAction(title: project.name, subtitle: hints[project.path], state: project.path == chat.projectPath ? .on : .off) { _ in
        model.send(["type": "newChat.set", "projectPath": project.path])
      }
    }
    let isolate = !chat.isolate
    return [
      UIMenu(options: [.displayInline, .singleSelection], children: picks),
      UIMenu(options: .displayInline, children: [
        UIAction(title: "Private Checkout", image: Tabler.image("git-branch"), state: chat.isolate ? .on : .off) { _ in
          model.send(["type": "newChat.set", "isolate": isolate])
        },
        UIAction(title: "Add Project…", image: Tabler.image("folder-plus")) { [weak self] _ in self?.onAddProject() },
      ]),
    ]
  }
}

/// What was sent, while the new chat starts: the message on its quiet fill,
/// right-aligned at the bottom, and a line saying it is starting.
private final class SentMessage: UIScrollView {
  private let bubble = UIView()
  private let text = UILabel()
  private let spinner = UIActivityIndicatorView(style: .medium)
  private let starting = UILabel()

  override init(frame: CGRect) {
    super.init(frame: frame)
    alwaysBounceVertical = true
    bubble.backgroundColor = .secondarySystemBackground
    bubble.layer.cornerRadius = 20
    bubble.layer.cornerCurve = .continuous
    text.numberOfLines = 0
    bubble.addPinned(text, insets: UIEdgeInsets(top: 10, left: 15, bottom: 10, right: 15))
    spinner.transform = CGAffineTransform(scaleX: 0.7, y: 0.7)
    spinner.setAnimating(true)
    starting.text = "Starting"
    starting.textColor = .secondaryLabel
    let working = UIStackView(arrangedSubviews: [spinner, starting])
    working.axis = .horizontal
    working.spacing = 8
    // The message on the right with room on its left; the line under it on the left.
    let mine = UIView()
    bubble.translatesAutoresizingMaskIntoConstraints = false
    mine.addSubview(bubble)
    let line = UIView()
    working.translatesAutoresizingMaskIntoConstraints = false
    line.addSubview(working)
    let column = UIStackView(arrangedSubviews: [mine, line])
    column.axis = .vertical
    column.spacing = 22
    column.translatesAutoresizingMaskIntoConstraints = false
    addSubview(column)
    NSLayoutConstraint.activate([
      bubble.topAnchor.constraint(equalTo: mine.topAnchor),
      bubble.bottomAnchor.constraint(equalTo: mine.bottomAnchor),
      bubble.trailingAnchor.constraint(equalTo: mine.trailingAnchor),
      bubble.leadingAnchor.constraint(greaterThanOrEqualTo: mine.leadingAnchor, constant: 48),
      working.topAnchor.constraint(equalTo: line.topAnchor),
      working.bottomAnchor.constraint(equalTo: line.bottomAnchor),
      working.leadingAnchor.constraint(equalTo: line.leadingAnchor),
      working.trailingAnchor.constraint(lessThanOrEqualTo: line.trailingAnchor),
      column.leadingAnchor.constraint(equalTo: contentLayoutGuide.leadingAnchor, constant: 20),
      column.trailingAnchor.constraint(equalTo: contentLayoutGuide.trailingAnchor, constant: -20),
      column.widthAnchor.constraint(equalTo: frameLayoutGuide.widthAnchor, constant: -40),
      column.bottomAnchor.constraint(equalTo: contentLayoutGuide.bottomAnchor),
      column.topAnchor.constraint(greaterThanOrEqualTo: contentLayoutGuide.topAnchor, constant: 14),
      // Short, it sits at the bottom, just above the composer.
      contentLayoutGuide.heightAnchor.constraint(greaterThanOrEqualTo: frameLayoutGuide.heightAnchor),
    ])
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func show(_ message: String) {
    let paragraph = NSMutableParagraphStyle()
    paragraph.lineSpacing = 2
    text.attributedText = NSAttributedString(
      string: message,
      attributes: [
        .font: UIFont.app(.body, traits: traitCollection), .foregroundColor: UIColor.label,
        .paragraphStyle: paragraph,
      ])
    bubble.setHiddenIfChanged(message.isEmpty)
    starting.font = .app(.subheadline, traits: traitCollection)
  }
}

private extension UIView {
  func chatColumn() -> UILayoutGuide {
    let column = UILayoutGuide()
    addLayoutGuide(column)
    let fill = column.widthAnchor.constraint(equalTo: widthAnchor)
    fill.priority = .defaultHigh
    NSLayoutConstraint.activate([
      column.centerXAnchor.constraint(equalTo: centerXAnchor),
      column.topAnchor.constraint(equalTo: topAnchor),
      column.bottomAnchor.constraint(equalTo: bottomAnchor),
      column.widthAnchor.constraint(lessThanOrEqualToConstant: 760),
      column.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor),
      fill,
    ])
    return column
  }
}
