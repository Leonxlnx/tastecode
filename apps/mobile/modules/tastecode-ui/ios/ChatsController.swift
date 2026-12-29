import UIKit

/// The app's home: every chat on the computer, requests first, then
/// pinned ones, then one group per project that folds away. Search and
/// a new chat sit at the bottom where the thumb is.
final class ChatsController: UIViewController, UICollectionViewDelegate, UISearchResultsUpdating {
  private enum Section: Hashable {
    case group(String)
    case project(String?)
    case archived, snoozed, matches
  }

  private enum Item: Hashable {
    case chat(String)
    case match(Int, Int)
    case action(String)
    /// The rest of a project's chats, by its path.
    case more(String?)
  }

  private let model = AppModel.shared
  private var collectionView: UICollectionView!
  private var dataSource: UICollectionViewDiffableDataSource<Section, Item>!
  private let search = UISearchController(searchResultsController: nil)
  private let filterItem = UIBarButtonItem()
  private let computerTitle = ChatMenuTitle()

  private var selectedChat: String?

  func showSelection(_ id: String?) {
    selectedChat = id
    guard isViewLoaded else { return }
    for case let cell as ChatCell in collectionView.visibleCells { cell.highlightChat(id) }
  }

  private let results = SearchResults()
  private var matches: [Item: SearchResults.Hit] = [:]
  private var showSnoozed = false
  private var query = ""
  private var online: Bool { model.link?.phase == .open }
  private var live: Bool { online && model.chats.status == .ready && model.chats.error == nil }
  private var project: String?
  private var device: String?
  private var source: String?
  private var modelName: String?
  private var status: StatusFilter = .all
  private var showArchived = false
  /// Projects folded away, by path; kept on this phone across launches.
  private var folded: Set<String> = Set(
    (UserDefaults.standard.string(forKey: "foldedProjects") ?? "").split(separator: "\n").map(String.init))
  private var foldedWithoutProject = UserDefaults.standard.bool(forKey: "foldedWithoutProject")

  /// A project starts with its newest chats, as on the desktop; these show all of theirs.
  private static let firstChats = 4
  private var opened: Set<String?> = []
  /// What the row after each shortened project says.
  private var moreTitles: [String?: String] = [:]

  /// What the list shows now, by section and by chat.
  private var sections: [(section: Section, title: String, chats: [ChatView], foldable: Bool)] = []
  private var chats: [String: ChatView] = [:]

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    navigationItem.largeTitleDisplayMode = .never
    results.changed = { [weak self] in self?.reload(animated: false) }
    setUpList()
    setUpBars()
    NotificationCenter.default.addObserver(self, selector: #selector(waitingChanged), name: PhoneQueue.changed, object: nil)
    if traitCollection.userInterfaceIdiom == .pad {
      registerForTraitChanges([UITraitHorizontalSizeClass.self]) { (controller: ChatsController, _) in
        if controller.traitCollection.preferredContentSizeCategory.isAccessibilityCategory {
          controller.reconfigureAll()
        }
      }
    }
    registerForTraitChanges([
      UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self, FontDesignTrait.self,
    ]) { (controller: ChatsController, _: UITraitCollection) in
      controller.reconfigureAll()
      controller.configureComputerMenu()
    }
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    navigationController?.setToolbarHidden(false, animated: animated)
  }

  /// What the list was last built from.
  private var applied: (chats: ChatsView, link: LinkView?, seen: [String: Double])?
  /// Held rows stay where they are: a context menu lifts the row's own cell out of
  /// the list and puts it back when it closes. Moved or redrawn before then, the
  /// cell came back still dressed as the lifted preview.
  private var menuShown = false
  private var reloadAfterMenu = false
  private var redrawAfterMenu = false

  /// UIKit runs this again whenever what it reads from the model changes, and
  /// also on its own passes: the list is rebuilt only when the model changed.
  override func updateProperties() {
    super.updateProperties()
    let chats = model.chats
    let link = model.link
    let seen = model.seenChats
    if let applied, applied.chats == chats, applied.link == link, applied.seen == seen { return }
    let animate = applied?.chats.status == .ready && applied?.link?.phase == .open && live
    applied = (chats, link, seen)
    reload(animated: animate && view.window != nil)
  }

  // MARK: List

  private func setUpList() {
    var config = UICollectionLayoutListConfiguration(appearance: .plain)
    config.showsSeparators = false
    config.headerMode = .supplementary
    // The header keeps its own space above it.
    config.headerTopPadding = 0
    config.backgroundColor = .systemBackground
    config.leadingSwipeActionsConfigurationProvider = { [weak self] indexPath in self?.leadingSwipe(indexPath) }
    config.trailingSwipeActionsConfigurationProvider = { [weak self] indexPath in self?.trailingSwipe(indexPath) }
    let layout = UICollectionViewCompositionalLayout.list(using: config)
    collectionView = UICollectionView(frame: view.bounds, collectionViewLayout: layout)
    collectionView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    collectionView.backgroundColor = .systemBackground
    collectionView.delegate = self
    collectionView.keyboardDismissMode = .onDrag
    let refresh = UIRefreshControl()
    refresh.addAction(UIAction { [weak self, weak refresh] _ in
      Task {
        _ = try? await self?.model.request(["type": "refresh"])
        refresh?.endRefreshing()
      }
    }, for: .valueChanged)
    collectionView.refreshControl = refresh
    view.addSubview(collectionView)

    let cell = UICollectionView.CellRegistration<ChatCell, String> { [weak self] cell, _, id in
      guard let self, let chat = self.chats[id] else { return }
      // The controller's traits: inside its trait change, the cell's own are not updated yet.
      cell.highlightChat(self.selectedChat)
      cell.show(chat, showsProject: self.showsProject(chat), traits: self.traitCollection)
    }
    let found = UICollectionView.CellRegistration<ChatCell, Item> { [weak self] cell, _, item in
      guard let self, let hit = self.matches[item] else { return }
      cell.highlightChat(self.selectedChat)
      cell.show(self.chat(for: hit), showsProject: true, words: hit.words(traits: self.traitCollection), traits: self.traitCollection)
    }
    let result = UICollectionView.CellRegistration<UICollectionViewListCell, Item> { [weak self] cell, _, item in
      guard let self else { return }
      if case .action(let title) = item {
        var content = UIListContentConfiguration.cell()
        content.text = title
        content.textProperties.font = .app(.callout, traits: self.traitCollection)
        content.textProperties.color = self.results.loading ? .secondaryLabel : .label
        cell.contentConfiguration = content
        cell.accessibilityTraits = self.results.loading ? .staticText : .button
      } else if case .more(let path) = item {
        var content = UIListContentConfiguration.cell()
        content.text = self.moreTitles[path]
        content.textProperties.font = .app(.subheadline, traits: self.traitCollection)
        content.textProperties.color = .secondaryLabel
        // Under the chats' titles.
        content.directionalLayoutMargins = NSDirectionalEdgeInsets(
          top: 10, leading: ChatColumns.title, bottom: 10, trailing: ChatColumns.edge)
        cell.contentConfiguration = content
        cell.accessibilityTraits = .button
      }
    }
    dataSource = UICollectionViewDiffableDataSource(collectionView: collectionView) { collectionView, indexPath, item in
      if case .chat(let id) = item {
        return collectionView.dequeueConfiguredReusableCell(using: cell, for: indexPath, item: id)
      }
      if case .match = item {
        return collectionView.dequeueConfiguredReusableCell(using: found, for: indexPath, item: item)
      }
      return collectionView.dequeueConfiguredReusableCell(using: result, for: indexPath, item: item)
    }
    let header = UICollectionView.SupplementaryRegistration<GroupHeaderView>(
      elementKind: UICollectionView.elementKindSectionHeader
    ) { [weak self] header, _, indexPath in
      self?.configure(header, at: indexPath.section)
    }
    dataSource.supplementaryViewProvider = { collectionView, _, indexPath in
      collectionView.dequeueConfiguredReusableSupplementary(using: header, for: indexPath)
    }
  }

  /// A result's row: the chat as the list knows it, or what the search says of one it does not list.
  private func chat(for hit: SearchResults.Hit) -> ChatView {
    if let known = model.chats.chats.first(where: { $0.id == hit.threadId }) { return known }
    return ChatView(id: hit.threadId, title: hit.threadTitle.isEmpty ? "New chat" : hit.threadTitle, projectPath: "",
      projectName: "", state: .idle, unread: false, pinned: false, archived: false, at: 0, sourceName: "", mark: "custom")
  }

  private func isFolded(_ section: Section) -> Bool {
    guard query.isEmpty else { return false }
    if case .project(let path) = section { return path.map(folded.contains) ?? foldedWithoutProject }
    return section == .snoozed && !showSnoozed
  }

  /// Rebuilds the sections from the model and the filters, and moves the rows.
  @objc private func waitingChanged() {
    guard isViewLoaded else { return }
    reload(animated: view.window != nil)
  }

  private func reload(animated: Bool) {
    if menuShown && model.link?.paired == true && model.link?.phase != .refused {
      reloadAfterMenu = true
      return
    }
    results.update(query, project: project, online: online)
    let needle = query
    let seen = model.seenChats
    let onPhone = Dictionary(grouping: PhoneQueue.shared.items, by: \.group)
    let onComputer = QueueOverview.queues
    let folders = onPhone.isEmpty ? [] : Set(model.area("changes.folders", as: [String].self) ?? [])
    let local = onPhone.compactMap { id, prompts -> ChatView? in
      guard let first = prompts.first, first.threadId.isEmpty else { return nil }
      return ChatView(waitingHere: true, id: id, title: first.shortTitle, projectPath: first.project,
        projectName: folders.contains(first.project) ? "" : first.projectName,
        state: .idle, unread: false, pinned: false, archived: false,
        at: first.created ?? 0, sourceName: first.sourceName ?? first.source,
        mark: first.mark ?? "custom", modelName: first.modelName ?? first.model)
    }.sorted { $0.at > $1.at }
    let filtered = (local + model.chats.chats).compactMap { chat -> ChatView? in
      let read = (seen[chat.id] ?? -1) >= chat.at
      var row = chat
      let ids = Set(onComputer[chat.id]?.items.map(\.id) ?? [])
      row.queuePaused = onComputer[chat.id]?.held == true
      row.waitingCount = ids.union(onPhone[chat.id]?.map(\.id) ?? []).count
      row.unread = chat.unread && !read && !chat.state.isWorking && !chat.state.waitsForYou
      guard (project == nil || chat.projectPath == project),
        source == nil || chat.sourceName == source,
        modelName == nil || chat.modelName == modelName,
        status.includes(row, seen: read || chat.quiet == true) else { return nil }
      return row
    }
    let matching = needle.isEmpty ? filtered : filtered.filter { $0.title.localizedStandardContains(needle) }
    let active = matching.filter { !$0.archived && $0.wakeAt == nil }
    let archived = matching.filter(\.archived)
    let snoozed = matching.filter { $0.wakeAt != nil }
    var next = ChatGroup.groups(active, seen: { $0.quiet == true || (seen[$0.id] ?? -1) >= $0.at }).map {
      (section: $0.foldable ? Section.project($0.projectPath) : .group($0.title),
        title: $0.title, chats: $0.chats, foldable: $0.foldable && needle.isEmpty)
    }
    if (showArchived || !needle.isEmpty) && !archived.isEmpty {
      next.append((section: .archived, title: "Archived", chats: archived, foldable: false))
    }
    let allowed = filtering ? Set(filtered.map(\.id)) : nil
    matches.removeAll(keepingCapacity: true)
    var items: [Item] = []
    for (index, hit) in results.hits.enumerated() where allowed?.contains(hit.threadId) != false {
      let item = Item.match(results.generation, index)
      matches[item] = hit
      items.append(item)
    }
    if let action = results.action, !snoozed.isEmpty || !next.isEmpty || !items.isEmpty || (!results.loading && !results.failed) {
      items.append(.action(action))
    }
    if !items.isEmpty { next.append((.matches, "In Chats", [], false)) }
    if !snoozed.isEmpty { next.append((.snoozed, "Snoozed", snoozed, needle.isEmpty)) }
    let previous = chats
    sections = next
    chats = Dictionary(matching.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })

    var snapshot = NSDiffableDataSourceSnapshot<Section, Item>()
    let titlesBefore = moreTitles
    moreTitles.removeAll(keepingCapacity: true)
    for entry in next {
      snapshot.appendSections([entry.section])
      if entry.section == .matches {
        snapshot.appendItems(items, toSection: entry.section)
      } else if !(entry.foldable && isFolded(entry.section)) {
        var rows = entry.chats
        var more: Item?
        if case .project(let path) = entry.section, project == nil, needle.isEmpty {
          let first = shortened(rows)
          if first.count < rows.count {
            more = .more(path)
            moreTitles[path] = opened.contains(path) ? "Show Less" : "Show \(rows.count - first.count) More"
            if !opened.contains(path) { rows = first }
          }
        }
        snapshot.appendItems(rows.map { .chat($0.id) }, toSection: entry.section)
        if let more { snapshot.appendItems([more], toSection: entry.section) }
      }
    }
    let old = dataSource.snapshot()
    // Only failures can change groups without a change to the server row.
    let changed = snapshot.itemIdentifiers.filter { item in
      if case .more(let path) = item, let title = titlesBefore[path] { return title != moreTitles[path] }
      guard case .chat(let id) = item, let before = previous[id], let after = chats[id] else { return false }
      guard before != after || after.state == .failed else { return false }
      guard let section = old.sectionIdentifier(containingItem: item) else { return false }
      return before != after || section != snapshot.sectionIdentifier(containingItem: item)
    }
    snapshot.reconfigureItems(changed)
    dataSource.apply(snapshot, animatingDifferences: animated && !UIAccessibility.isReduceMotionEnabled) { [weak self] in
      guard let self else { return }
      self.showSelection(self.selectedChat)
    }
    navigationItem.subtitle = !online && !needle.isEmpty ? "Offline · Titles only"
      : (!live && !model.chats.chats.isEmpty ? "Saved copy" : nil)
    refreshHeaders()

    let folder = project.flatMap { path in model.chats.projects.first { $0.path == path }?.name }
    title = (model.link?.computers?.count ?? 0) > 1 ? model.link?.computerName : folder
    if appliedComputers != model.link?.computers || appliedKey != model.link?.cacheOwner || appliedName != title {
      configureComputerMenu()
    }
    filterItem.image = Tabler.image(filtering ? "filter-filled" : "filter", size: 22)
    setNeedsUpdateContentUnavailableConfiguration()
  }

  private func reconfigureAll() {
    if menuShown {
      redrawAfterMenu = true
      return
    }
    var snapshot = dataSource.snapshot()
    snapshot.reconfigureItems(snapshot.itemIdentifiers)
    dataSource.apply(snapshot, animatingDifferences: false)
    refreshHeaders()
  }

  /// Headers carry a count and a fold: the ones on screen take the new values
  /// in place, so a fold animates instead of the section being rebuilt.
  private func refreshHeaders() {
    let kind = UICollectionView.elementKindSectionHeader
    for indexPath in collectionView.indexPathsForVisibleSupplementaryElements(ofKind: kind) {
      guard let header = collectionView.supplementaryView(forElementKind: kind, at: indexPath) as? GroupHeaderView
      else { continue }
      configure(header, at: indexPath.section)
    }
  }

  private func configure(_ header: GroupHeaderView, at index: Int) {
    guard index < sections.count else { return }
    let entry = sections[index]
    let section = entry.section
    header.onToggle = entry.foldable ? { [weak self] in self?.toggleFold(section) } : nil
    header.newChat = nil
    header.projectMenu = nil
    if case .project(let path) = section {
      if query.isEmpty {
        let label = path == nil ? "New chat without a project" : "New chat in \(entry.title)"
        header.newChat = (label, { [weak self] in
          if let path { self?.newChat(in: path) } else { self?.newChatWithoutProject() }
        })
      }
      if let path {
        header.projectMenu = { [weak self] in
          guard let self, self.live else { return nil }
          let terminal = UIAction(title: "Terminal", image: Tabler.image("terminal")) { [weak self] _ in
            self?.presentSheet(TerminalScreen(threadId: nil, projectPath: path))
          }
          return UIMenu(options: .displayInline, children: [terminal] + ChatLife.projectActions(self, path: path))
        }
      }
    }
    header.show(
      title: entry.title, count: section == .matches ? matches.count : entry.chats.count,
      folded: entry.foldable && isFolded(section), traits: traitCollection)
  }

  /// In a group that is not its project's: pinned, archived or needing you.
  private func showsProject(_ chat: ChatView) -> Bool {
    chat.wakeAt != nil || chat.pinned || chat.archived || chat.state.waitsForYou || (chat.state == .failed && !model.seen(chat))
  }

  /// The newest chats, and any other that is working, waiting, unread or open.
  private func shortened(_ chats: [ChatView]) -> [ChatView] {
    chats.enumerated().filter { index, chat in
      index < Self.firstChats || chat.id == selectedChat || chat.unread || chat.state.isWorking
        || (chat.waitingCount ?? 0) > 0 || chat.queuePaused == true
    }.map(\.element)
  }

  private func toggleMore(_ path: String?) {
    let closing = opened.remove(path) != nil
    if !closing { opened.insert(path) }
    reload(animated: !closing)
    // The rows above are gone: stay with the project instead of the ones after it.
    guard closing, let row = dataSource.indexPath(for: .more(path)) else { return }
    collectionView.layoutIfNeeded()
    if !collectionView.indexPathsForVisibleItems.contains(row) {
      collectionView.scrollToItem(at: row, at: .centeredVertically, animated: false)
    }
  }

  private func toggleFold(_ section: Section) {
    if section == .snoozed {
      showSnoozed.toggle()
      reload(animated: true)
      return
    }
    guard case .project(let path) = section else { return }
    guard let name = path else {
      foldedWithoutProject.toggle()
      UserDefaults.standard.set(foldedWithoutProject, forKey: "foldedWithoutProject")
      reload(animated: true)
      return
    }
    if folded.contains(name) { folded.remove(name) } else { folded.insert(name) }
    UserDefaults.standard.set(folded.sorted().joined(separator: "\n"), forKey: "foldedProjects")
    reload(animated: true)
  }

  // MARK: Rows

  /// A heading pushed out by the next one goes on under the title bar, where the bar's blur
  /// leaves headings sharp: it fades out on the way, or its name would sit on the clock.
  func scrollViewDidScroll(_ scrollView: UIScrollView) {
    fadeHeadings()
  }

  private func fadeHeadings() {
    let top = collectionView.contentOffset.y + collectionView.adjustedContentInset.top
    for heading in collectionView.visibleSupplementaryViews(ofKind: UICollectionView.elementKindSectionHeader) {
      let hidden = top - heading.frame.minY
      let alpha = hidden <= 1 ? 1 : max(0, 1 - (hidden - 1) / 24)
      if heading.alpha != alpha { heading.alpha = alpha }
    }
  }

  func collectionView(_ collectionView: UICollectionView, willDisplaySupplementaryView view: UICollectionReusableView,
    forElementKind elementKind: String, at indexPath: IndexPath) {
    view.alpha = 1
    fadeHeadings()
  }

  func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
    collectionView.deselectItem(at: indexPath, animated: false)
    guard let item = dataSource.itemIdentifier(for: indexPath) else { return }
    let id: String
    switch item {
    case .chat(let chat): id = chat
    case .match:
      guard let hit = matches[item] else { return }
      id = hit.threadId
    case .action:
      results.load()
      reload(animated: false)
      return
    case .more(let path):
      toggleMore(path)
      return
    }
    ((navigationController as? AppNavigation) ?? AppNavigation.current)?.open(.chat(id))
  }

  private func chat(at indexPath: IndexPath) -> ChatView? {
    guard case .chat(let id) = dataSource.itemIdentifier(for: indexPath) else { return nil }
    return chats[id]?.waitingHere == true ? nil : chats[id]
  }

  private func leadingSwipe(_ indexPath: IndexPath) -> UISwipeActionsConfiguration? {
    guard live, let chat = chat(at: indexPath) else { return nil }
    let pin = UIContextualAction(style: .normal, title: chat.pinned ? "Unpin" : "Pin") { [weak self] _, _, done in
      self?.togglePin(chat)
      done(true)
    }
    pin.image = Tabler.image(chat.pinned ? "pinned-off" : "pin-filled")
    pin.backgroundColor = .systemOrange
    return UISwipeActionsConfiguration(actions: [pin])
  }

  private func trailingSwipe(_ indexPath: IndexPath) -> UISwipeActionsConfiguration? {
    guard live, let chat = chat(at: indexPath) else { return nil }
    let action = UIContextualAction(style: .normal, title: chat.archived ? "Restore" : "Archive") {
      [weak self] _, _, done in
      if chat.archived { self?.restore(chat) } else { self?.archive(chat) }
      done(true)
    }
    action.image = Tabler.image(chat.archived ? "restore" : "archive-filled")
    action.backgroundColor = .systemIndigo
    let configuration = UISwipeActionsConfiguration(actions: [action])
    configuration.performsFirstActionWithFullSwipe = true
    return configuration
  }

  func collectionView(
    _ collectionView: UICollectionView, contextMenuConfigurationForItemsAt indexPaths: [IndexPath], point: CGPoint
  ) -> UIContextMenuConfiguration? {
    guard live, let indexPath = indexPaths.first, let chat = chat(at: indexPath) else { return nil }
    return UIContextMenuConfiguration(identifier: indexPath as NSIndexPath, previewProvider: nil) { [weak self] _ in
      guard let self else { return nil }
      return UIMenu(title: chat.requestPreview ?? "", children: [
        UIAction(title: chat.pinned ? "Unpin" : "Pin", image: Tabler.image(chat.pinned ? "pinned-off" : "pin")) {
          _ in self.togglePin(chat)
        },
        UIAction(title: "Rename…", image: Tabler.image("pencil")) { _ in self.rename(chat) },
        chat.archived
          ? UIAction(title: "Restore", image: Tabler.image("restore")) { _ in self.restore(chat) }
          : UIAction(title: "Archive", image: Tabler.image("archive")) { _ in self.archive(chat) },
      ] + ChatLife.actions(self, chat: chat))
    }
  }

  /// Held, a row lifts as a rounded piece of the list.
  func collectionView(
    _ collectionView: UICollectionView, contextMenuConfiguration configuration: UIContextMenuConfiguration,
    highlightPreviewForItemAt indexPath: IndexPath
  ) -> UITargetedPreview? {
    guard let cell = collectionView.cellForItem(at: indexPath) else { return nil }
    let parameters = UIPreviewParameters()
    parameters.visiblePath = UIBezierPath(roundedRect: cell.bounds.insetBy(dx: 10, dy: 0), cornerRadius: 16)
    parameters.backgroundColor = .secondarySystemBackground
    return UITargetedPreview(view: cell, parameters: parameters)
  }

  func collectionView(
    _ collectionView: UICollectionView, willDisplayContextMenu configuration: UIContextMenuConfiguration,
    animator: (any UIContextMenuInteractionAnimating)?
  ) {
    menuShown = true
  }

  /// The list catches up once the lifted cell is back in it.
  func collectionView(
    _ collectionView: UICollectionView, willEndContextMenuInteraction configuration: UIContextMenuConfiguration,
    animator: (any UIContextMenuInteractionAnimating)?
  ) {
    let settle = { [weak self] in
      guard let self else { return }
      self.menuShown = false
      if self.reloadAfterMenu {
        self.reloadAfterMenu = false
        self.reload(animated: self.view.window != nil)
      }
      if self.redrawAfterMenu {
        self.redrawAfterMenu = false
        self.reconfigureAll()
      }
    }
    if let animator { animator.addCompletion(settle) } else { settle() }
  }

  /// Closing, the lifted row fades where it is rather than sliding back on its platter.
  func collectionView(
    _ collectionView: UICollectionView, contextMenuConfiguration configuration: UIContextMenuConfiguration,
    dismissalPreviewForItemAt indexPath: IndexPath
  ) -> UITargetedPreview? {
    nil
  }

  private func togglePin(_ chat: ChatView) {
    perform(["type": "thread.pin", "threadId": chat.id, "pinned": !chat.pinned])
    UISelectionFeedbackGenerator().selectionChanged()
  }

  private func archive(_ chat: ChatView) {
    perform(["type": "thread.archive", "threadId": chat.id])
  }

  private func restore(_ chat: ChatView) {
    perform(["type": "thread.restore", "threadId": chat.id])
  }

  private func rename(_ chat: ChatView) {
    let alert = UIAlertController(title: "Rename Chat", message: nil, preferredStyle: .alert)
    alert.addTextField { field in
      field.text = chat.title
      field.placeholder = "Title"
      field.returnKeyType = .done
      field.clearButtonMode = .whileEditing
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Rename", style: .default) { [weak self, weak alert] _ in
      let title = alert?.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      guard !title.isEmpty, title != chat.title else { return }
      self?.perform(["type": "thread.rename", "threadId": chat.id, "title": title])
    })
    present(alert, animated: true)
  }

  private func perform(_ action: [String: Any]) {
    model.perform(action) { [weak self] message in self?.showProblem(message) }
  }

  // MARK: Bars

  private func setUpBars() {
    let settings = UIBarButtonItem(image: Tabler.image("settings", size: 22), primaryAction: UIAction { [weak self] _ in
      self?.presentSheet(UINavigationController(rootViewController: SettingsController()), height: 560)
    })
    settings.accessibilityLabel = "Settings"
    navigationItem.leftBarButtonItem = settings

    filterItem.image = Tabler.image("filter", size: 22)
    filterItem.accessibilityLabel = "Filter"
    filterItem.menu = UIMenu(children: [
      UIDeferredMenuElement.uncached { [weak self] completion in completion(self?.filterMenu() ?? []) }
    ])
    navigationItem.rightBarButtonItem = filterItem

    search.searchResultsUpdater = self
    search.obscuresBackgroundDuringPresentation = false
    search.hidesNavigationBarDuringPresentation = false
    search.searchBar.placeholder = "Search chats"
    navigationItem.searchController = search
    navigationItem.hidesSearchBarWhenScrolling = false
    navigationItem.searchBarPlacementAllowsToolbarIntegration = true

    let compose = UIBarButtonItem(image: Tabler.image("edit", size: 22), primaryAction: UIAction { [weak self] _ in
      guard let self else { return }
      self.newChat(in: self.project)
    })
    compose.accessibilityLabel = "New Chat"
    toolbarItems = [navigationItem.searchBarPlacementBarButtonItem, .fixedSpace(0), compose]
  }

  private func newChat(in path: String?) {
    ((navigationController as? AppNavigation) ?? AppNavigation.current)?.open(.newChat(project: path))
  }

  private struct ChatFolder: Decodable { let path: String }
  private var creatingFolder = false

  private func newChatWithoutProject() {
    // Only the computer can make a fresh folder. Offline, offer the regular New Chat draft.
    guard live else { newChat(in: nil); return }
    guard !creatingFolder else { return }
    creatingFolder = true
    let owner = model.link?.cacheOwner
    Task {
      defer { creatingFolder = false }
      do {
        let folder = try await model.request(ChatFolder.self, ["type": "changes.folder"])
        guard view.window != nil, owner == model.link?.cacheOwner else { return }
        newChat(in: folder.path)
      } catch {
        if view.window != nil, owner == model.link?.cacheOwner { showProblem(error.localizedDescription) }
      }
    }
  }

  func updateSearchResults(for searchController: UISearchController) {
    let next = (searchController.searchBar.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard next != query else { return }
    query = next
    reload(animated: false)
  }

  private var filtering: Bool {
    project != nil || device != nil || source != nil || modelName != nil || status != .all
  }

  private func clearFilters() {
    project = nil
    device = nil
    source = nil
    modelName = nil
    status = .all
    reload(animated: true)
  }

  /// The values the chats carry for one field, each once, in name order.
  private func distinct(_ field: (ChatView) -> String?) -> [String] {
    Set(model.chats.chats.compactMap(field)).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
  }

  /// One choice of several, as a submenu that names the current one.
  private func picker<Value: Equatable>(
    _ title: String, icon: String, current: Value, options: [(String, Value)], set: @escaping (Value) -> Void
  ) -> UIMenu {
    let children = options.map { option in
      UIAction(title: option.0, state: option.1 == current ? .on : .off) { [weak self] _ in
        set(option.1)
        self?.reload(animated: true)
      }
    }
    let menu = UIMenu(title: title, image: Tabler.image(icon), options: .singleSelection, children: children)
    menu.subtitle = options.first { $0.1 == current }?.0
    return menu
  }

  private var appliedComputers: [LinkView.Computer]?
  private var appliedKey: String?
  private var appliedName: String?

  private func configureComputerMenu() {
    appliedComputers = model.link?.computers
    appliedKey = model.link?.cacheOwner
    appliedName = title
    let computers = model.link?.computers ?? []
    let switches = computers.map { computer in
      UIAction(title: computer.name, state: computer.key == model.link?.cacheOwner ? .on : .off) { [weak self] _ in
        guard let self, computer.key != self.model.link?.cacheOwner else { return }
        self.model.send(["type": "computer.switch", "key": computer.key])
      }
    }
    guard computers.count > 1 else { navigationItem.titleView = nil; return }
    // Keep both the computer's name and the suffix that distinguishes similar names.
    let menu = UIMenu(title: "Switch Computer", options: .singleSelection, children: switches)
    computerTitle.show(title, menu: menu, in: navigationItem, traits: traitCollection)
  }

  private func filterMenu() -> [UIMenuElement] {
    let projects = [("All Projects", String?.none)] + ChatLife.projects.map { ($0.name, Optional($0.path)) }
    let agents = [("All Agents", String?.none)] + distinct { $0.sourceName }.map { ($0, Optional($0)) }
    let models = [("All Models", String?.none)] + distinct { $0.modelName }.map { ($0, Optional($0)) }
    let filters = UIMenu(options: .displayInline, children: [
      picker("Project", icon: "folder", current: project, options: projects) { [weak self] in self?.project = $0 },
      picker("Agent", icon: "terminal-2", current: source, options: agents) { [weak self] in self?.source = $0 },
      picker("Model", icon: "cpu", current: modelName, options: models) { [weak self] in self?.modelName = $0 },
      picker("Status", icon: "circle-dashed", current: status, options: StatusFilter.allCases.map { ($0.title, $0) }) {
        [weak self] in self?.status = $0
      },
    ])
    let waiting = QueueOverview.count
    var view: [UIMenuElement] = [
      UIAction(title: waiting == 0 ? "Queue" : "Queue · \(waiting)", image: Tabler.image("list")) { [weak self] _ in
        self?.presentSheet(UINavigationController(rootViewController: QueueOverview()))
      },
      UIAction(title: "Show Archived", image: Tabler.image("archive"), state: showArchived ? .on : .off) {
        [weak self] _ in
        guard let self else { return }
        self.showArchived.toggle()
        self.reload(animated: true)
      }
    ]
    if filtering {
      view.append(UIAction(title: "Clear Filters", image: Tabler.image("x")) { [weak self] _ in self?.clearFilters() })
    }
    let add = UIAction(title: "Add Project…", image: Tabler.image("folder-plus")) { [weak self] _ in self?.addProject() }
    add.attributes = online ? [] : .disabled
    return [
      filters, UIMenu(options: .displayInline, children: view), UIMenu(options: .displayInline, children: [add] + ChatLife.extras(self)),
    ]
  }

  private func addProject() {
    weak var presented: UIViewController?
    let browser = FolderBrowser { [weak self] path in
      presented?.dismiss(animated: true)
      self?.project = path
      self?.reload(animated: true)
    }
    presented = browser
    present(browser, animated: true)
  }

  // MARK: Empty states

  override func updateContentUnavailableConfiguration(using state: UIContentUnavailableConfigurationState) {
    let empty = sections.isEmpty
    guard empty else {
      contentUnavailableConfiguration = nil
      return
    }
    let status = model.chats.status
    if results.loading {
      var config = UIContentUnavailableConfiguration.loading()
      config.text = "Searching chats…"
      contentUnavailableConfiguration = config
    } else if results.failed {
      contentUnavailableConfiguration = emptyState(
        "Couldn’t search chats", "Check the connection and try again.",
        action: ("Try Again", { [weak self] in self?.results.load(); self?.reload(animated: false) }))
    } else if !query.isEmpty {
      var config = UIContentUnavailableConfiguration.empty()
      config.image = Tabler.image("search", size: 48)
      config.text = "No Results for “\(query)”"
      config.secondaryText = "Check the spelling or try a new search."
      contentUnavailableConfiguration = config
    } else if let link = model.link, link.phase == .waiting || link.phase == .refused, status != .ready {
      contentUnavailableConfiguration = emptyState(
        "Can't reach \(link.computerName ?? "your computer")", link.error ?? "",
        action: link.phase == .waiting
          ? ("Try Again", { [weak self] in self?.model.send(["type": "reconnect"]) })
          : ("Pair Again", { [weak self] in self?.presentSheet(PairingController(rescan: true)) }))
    } else if status == .error || model.chats.error != nil {
      contentUnavailableConfiguration = emptyState(
        "Couldn’t load chats", model.chats.error ?? "Check the connection and try again.",
        action: ("Try Again", { [weak self] in self?.model.send(["type": "refresh"]) }))
    } else if status == .idle || status == .loading {
      contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading()
    } else if filtering {
      contentUnavailableConfiguration = emptyState(
        "No matching chats", "No chat matches these filters.",
        action: ("Clear Filters", { [weak self] in self?.clearFilters() }))
    } else if model.chats.projects.isEmpty {
      contentUnavailableConfiguration = emptyState(
        "No projects yet", "Add a folder on your computer to start chatting in it.",
        action: ("Add Project", { [weak self] in self?.addProject() }))
    } else {
      contentUnavailableConfiguration = emptyState(
        "No chats yet", "Start one here or on your computer. It shows up in both places.")
    }
  }

  private func emptyState(
    _ text: String, _ detail: String, action: (title: String, run: () -> Void)? = nil
  ) -> UIContentUnavailableConfiguration {
    var config = UIContentUnavailableConfiguration.empty()
    config.text = text
    config.secondaryText = detail
    guard let action else { return config }
    var button = UIButton.Configuration.glass()
    button.title = action.title
    config.button = button
    config.buttonProperties.primaryAction = UIAction { _ in action.run() }
    return config
  }
}

extension UIViewController {
  /// A page that slides up over this one. Given a height, it opens at that
  /// height with a grabber to pull it up to the whole screen.
  func presentSheet(_ sheet: UIViewController, height: CGFloat? = nil) {
    if let review = sheet as? ChangesSheet, let pad = AppNavigation.current?.parent as? PadChatsController {
      pad.openReview(review)
      return
    }
    if traitCollection.userInterfaceIdiom == .pad, traitCollection.horizontalSizeClass == .regular,
      let window = view.window, let stack = sheet as? UINavigationController
    {
      let code = stack is TerminalScreen || stack.viewControllers.first is PullRequestScreen
      sheet.modalPresentationStyle = .formSheet
      sheet.preferredContentSize = CGSize(
        width: min(code ? 1000 : 700, window.bounds.width - 64),
        height: min(1120, window.bounds.height - 96))
    } else if let height, let presentation = sheet.sheetPresentationController {
      // The sheet's own glass shows while it sits below the top.
      sheet.view.backgroundColor = .clear
      presentation.detents = [.custom(identifier: .opening) { _ in height }, .large()]
      presentation.prefersGrabberVisible = true
    }
    present(sheet, animated: true)
  }

  /// Pulls this sheet up to the whole screen.
  func expandSheet() {
    guard let presentation = sheetPresentationController, presentation.selectedDetentIdentifier != .large else { return }
    presentation.animateChanges { presentation.selectedDetentIdentifier = .large }
  }

  /// A failure the person should read, as an alert with one OK.
  func showProblem(_ message: String) {
    let alert = UIAlertController(title: "Something went wrong", message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "OK", style: .cancel))
    present(alert, animated: true)
  }
}

private enum ChatColumns {
  static let edge: CGFloat = 20
  static let mark: CGFloat = 18
  static let title = edge + mark + 12
}

/// The name and the plus are separate controls, including for VoiceOver.
/// Keeping the context menu on the name lets a press on the plus start only a chat.
final class GroupHeaderView: UICollectionReusableView {
  var onToggle: (() -> Void)?
  var newChat: (label: String, action: () -> Void)?
  var projectMenu: (() -> UIMenuElement?)?
  private let heading = UIButton(type: .custom)
  private let create = UIButton(type: .custom)
  private let name = UILabel()
  private let count = UILabel()
  private let foldedMark = UIImageView()
  private let plus = UIImageView()
  private var plusCenter: NSLayoutConstraint!
  private var plusEdge: NSLayoutConstraint!

  override init(frame: CGRect) {
    super.init(frame: frame)
    heading.addInteraction(UIContextMenuInteraction(delegate: self))
    heading.addAction(UIAction { [weak self] _ in self?.onToggle?() }, for: .touchUpInside)
    create.addAction(UIAction { [weak self] _ in self?.newChat?.action() }, for: .touchUpInside)
    create.isPointerInteractionEnabled = true
    plus.tintColor = .secondaryLabel
    count.textColor = .tertiaryLabel
    count.setContentCompressionResistancePriority(.required, for: .horizontal)
    foldedMark.tintColor = .tertiaryLabel
    foldedMark.setContentCompressionResistancePriority(.required, for: .horizontal)
    let row = UIStackView(arrangedSubviews: [name, count, foldedMark])
    row.alignment = .firstBaseline
    row.spacing = 6
    row.isUserInteractionEnabled = false
    let buttons = UIStackView(arrangedSubviews: [heading, create])
    addSubview(buttons)
    heading.addSubview(row)
    create.addSubview(plus)
    for view in [row, buttons, plus] { view.translatesAutoresizingMaskIntoConstraints = false }
    plusCenter = plus.centerYAnchor.constraint(equalTo: name.firstBaselineAnchor)
    plusEdge = plus.trailingAnchor.constraint(equalTo: create.trailingAnchor)
    let target = create.widthAnchor.constraint(equalToConstant: 44)
    target.priority = .init(999)
    NSLayoutConstraint.activate([
      buttons.leadingAnchor.constraint(equalTo: leadingAnchor),
      buttons.trailingAnchor.constraint(equalTo: trailingAnchor),
      buttons.topAnchor.constraint(equalTo: topAnchor),
      buttons.bottomAnchor.constraint(equalTo: bottomAnchor),
      buttons.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
      target, plusCenter, plusEdge,
      row.leadingAnchor.constraint(equalTo: heading.leadingAnchor, constant: ChatColumns.edge),
      row.trailingAnchor.constraint(lessThanOrEqualTo: heading.trailingAnchor, constant: -8),
      row.topAnchor.constraint(equalTo: heading.topAnchor, constant: 17),
      row.bottomAnchor.constraint(equalTo: heading.bottomAnchor, constant: -8),
    ])
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func show(title: String, count value: Int, folded: Bool, traits: UITraitCollection) {
    let foldable = onToggle != nil
    name.text = title
    // This heading sticks to the top. Leave room for the rows at the largest sizes.
    name.numberOfLines = traits.preferredContentSizeCategory.isAccessibilityCategory ? 2 : 1
    name.font = .app(.headline, traits: traits)
    count.text = value > 0 ? "\(value)" : nil
    count.font = .app(.subheadline, traits: traits).monospacedDigits
    let middle = name.font.xHeight / 2
    let size = min(32, name.font.pointSize + 5)
    plus.image = Tabler.image("plus", size: size, fixed: true)
    plusCenter.constant = -middle
    // Tabler's plus ends at 19 on a 24-point grid. Line up the round stroke cap with the times.
    plusEdge.constant = -ChatColumns.edge + size * (5 - Tabler.stroke / 2) / 24
    create.setHiddenIfChanged(newChat == nil)
    create.accessibilityLabel = newChat?.label
    let side = min(22, name.font.pointSize - 2)
    foldedMark.image = Tabler.image("chevron-right", size: side, fixed: true)
      .imageFlippedForRightToLeftLayoutDirection().withBaselineOffset(fromBottom: side / 2 - middle)
    foldedMark.setHiddenIfChanged(!folded)
    heading.isUserInteractionEnabled = foldable || projectMenu != nil
    let spoken = "\(title), \(value) " + (value == 1 ? "chat" : "chats")
    isAccessibilityElement = !foldable
    accessibilityTraits = foldable ? [] : .header
    accessibilityLabel = foldable ? nil : spoken
    heading.accessibilityLabel = spoken
    heading.accessibilityValue = foldable ? (folded ? "Folded" : "Open") : nil
    heading.accessibilityTraits = foldable ? [.header, .button] : .header
  }

  func terminalMenu() -> UIMenuElement? { projectMenu?() }
}

/// One chat: its provider's mark in a column, the title and time on one line,
/// the model, project and state under it.
final class ChatCell: UICollectionViewListCell {
  private let mark = ProviderMarkView()
  private let title = UILabel()
  private let time = UILabel()
  private let pin = UIImageView(image: Tabler.image("pin-filled", size: 13))
  private let spinner = UIActivityIndicatorView(style: .medium)
  /// Holds the spinner's width beside the title, and no height: lined up by its own edge, the
  /// spinner made a working row taller than the rest. It centres on the title instead.
  private let busy = UIView()
  private let unread = UIView()
  private let wake = UILabel()
  /// What a search found in the chat, in place of its model and state.
  private let words = UILabel()
  private let top = UIStackView()
  private let line = UIStackView()
  private let detail = UILabel()
  /// What the chat is doing, kept whole while the line before it shortens.
  private let state = UILabel()
  private var chat: ChatView?
  private var clock: Timer?
  private var selectedChat: String?

  func highlightChat(_ id: String?) {
    guard selectedChat != id else { return }
    selectedChat = id
    setNeedsUpdateConfiguration()
  }

  override init(frame: CGRect) {
    super.init(frame: frame)
    addInteraction(UIPointerInteraction(delegate: nil))
    title.lineBreakMode = .byTruncatingTail
    detail.lineBreakMode = .byTruncatingTail
    detail.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
    state.setContentCompressionResistancePriority(.required, for: .horizontal)
    state.setContentHuggingPriority(.required, for: .horizontal)
    pin.tintColor = .tertiaryLabel
    spinner.transform = CGAffineTransform(scaleX: 0.7, y: 0.7)
    spinner.hidesWhenStopped = true
    spinner.translatesAutoresizingMaskIntoConstraints = false
    busy.addSubview(spinner)
    NSLayoutConstraint.activate([
      busy.widthAnchor.constraint(equalToConstant: 20),
      busy.heightAnchor.constraint(equalToConstant: 0),
      spinner.centerXAnchor.constraint(equalTo: busy.centerXAnchor),
    ])
    unread.backgroundColor = .systemBlue
    unread.layer.cornerRadius = 3.5
    unread.widthAnchor.constraint(equalToConstant: 7).isActive = true
    unread.heightAnchor.constraint(equalToConstant: 7).isActive = true
    wake.textColor = .secondaryLabel
    wake.numberOfLines = 0
    words.numberOfLines = 3
    words.isHidden = true
    time.setContentCompressionResistancePriority(.required, for: .horizontal)
    time.setContentHuggingPriority(.required, for: .horizontal)
    title.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)

    let trailing = UIStackView(arrangedSubviews: [unread, pin, time, busy])
    trailing.axis = .horizontal
    trailing.alignment = .center
    trailing.spacing = 5
    top.addArrangedSubview(title)
    top.addArrangedSubview(trailing)
    top.axis = .horizontal
    top.alignment = .firstBaseline
    top.spacing = 8
    line.addArrangedSubview(detail)
    line.addArrangedSubview(state)
    line.addArrangedSubview(UIView())
    line.axis = .horizontal
    line.alignment = .firstBaseline
    line.spacing = 0
    let text = UIStackView(arrangedSubviews: [top, words, line, wake])
    text.axis = .vertical
    text.spacing = 3
    [mark, text].forEach {
      $0.translatesAutoresizingMaskIntoConstraints = false
      contentView.addSubview($0)
    }
    NSLayoutConstraint.activate([
      mark.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: ChatColumns.edge),
      mark.widthAnchor.constraint(equalToConstant: ChatColumns.mark),
      mark.heightAnchor.constraint(equalToConstant: 15),
      // Centred on the title's first line.
      mark.centerYAnchor.constraint(equalTo: title.centerYAnchor),
      spinner.centerYAnchor.constraint(equalTo: title.centerYAnchor),
      text.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: ChatColumns.title),
      text.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -ChatColumns.edge),
      text.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 10),
      text.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -10),
    ])
    accessibilityTraits = .button
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func prepareForReuse() {
    super.prepareForReuse()
    clock?.invalidate()
    clock = nil
  }

  /// No highlight of its own: a press dims the row and lets go at once.
  override func updateConfiguration(using state: UICellConfigurationState) {
    var background = UIBackgroundConfiguration.clear()
    if let selectedChat, selectedChat == chat?.id {
      background.backgroundColor = .secondarySystemFill
      background.cornerRadius = 14
      background.backgroundInsets = NSDirectionalEdgeInsets(top: 0, leading: 10, bottom: 0, trailing: 10)
      accessibilityTraits = [.button, .selected]
    } else {
      accessibilityTraits = .button
    }
    backgroundConfiguration = background
    let pressed = state.isHighlighted || state.isSelected
    UIView.animate(withDuration: pressed ? 0.06 : 0.2) {
      self.contentView.alpha = pressed ? 0.5 : 1
    }
  }

  func show(_ chat: ChatView, showsProject: Bool, words found: NSAttributedString? = nil, traits: UITraitCollection) {
    self.chat = chat
    setNeedsUpdateConfiguration()
    let large = traits.preferredContentSizeCategory.isAccessibilityCategory
    let largeSidebar = large && traits.userInterfaceIdiom == .pad && traits.horizontalSizeClass == .regular
    for stack in [top, line] {
      stack.axis = large ? .vertical : .horizontal
      stack.alignment = large ? .leading : .firstBaseline
    }
    title.numberOfLines = large ? 0 : 1
    detail.numberOfLines = large ? 0 : 1
    unread.setHiddenIfChanged(!chat.unread)
    wake.font = .app(.footnote, traits: traits)
    wake.text = chat.wakeAt.map { "Wakes " + Date(timeIntervalSince1970: $0 / 1000).appTime }
    wake.setHiddenIfChanged(chat.wakeAt == nil)
    mark.mark = chat.mark
    mark.tintColor = chat.unread ? .secondaryLabel : .tertiaryLabel
    title.text = chat.title + ((chat.waitingCount ?? 0) > (chat.waitingHere == true ? 1 : 0) ? " · \(chat.waitingCount ?? 0)" : "")
    title.font = .app(.callout, weight: chat.unread ? .semibold : .regular, traits: traits)
    words.attributedText = found
    words.numberOfLines = large ? 0 : 3
    words.setHiddenIfChanged(found == nil)
    let line = Self.detail(chat, showsProject: showsProject, traits: traits)
    detail.attributedText = line.main
    detail.setHiddenIfChanged(largeSidebar && !showsProject || chat.projectPath.isEmpty)
    state.attributedText = line.state
    state.accessibilityLabel = line.spokenState
    state.setHiddenIfChanged(line.state == nil)
    pin.setHiddenIfChanged(!chat.pinned || chat.state.isWorking)
    if chat.state.isWorking && chat.queuePaused != true {
      spinner.setAnimating(true)
      busy.setHiddenIfChanged(false)
      time.setHiddenIfChanged(true)
      clock?.invalidate()
      clock = nil
    } else {
      spinner.setAnimating(false)
      busy.setHiddenIfChanged(true)
      time.setHiddenIfChanged(largeSidebar)
      time.font = .app(.footnote, traits: traits).monospacedDigits
      time.textColor = chat.unread ? .label : .tertiaryLabel
      startClock()
    }
    isAccessibilityElement = true
    updateTime()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    clock?.invalidate()
    clock = nil
    updateTime()
    startClock()
  }

  private func startClock() {
    guard window != nil, clock == nil, chat != nil, !time.isHidden else { return }
    clock = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { [weak self] timer in
      MainActor.assumeIsolated {
        guard let self else { timer.invalidate(); return }
        self.updateTime()
      }
    }
  }

  private func updateTime() {
    guard let chat else { return }
    time.text = chat.waitingHere == true ? "Waiting" : chat.at == 0 ? nil : shortTime(chat.date)
    let count = chat.waitingCount ?? 0
    let waiting = count > 0 ? "\(count) \(count == 1 ? "message" : "messages") waiting" : nil
    let line = [chat.title, waiting, chat.unread ? "Unread" : nil, words.attributedText?.string, detail.attributedText?.string,
      state.accessibilityLabel, wake.text, time.isHidden || chat.waitingHere == true ? nil : time.text]
    accessibilityLabel = line.compactMap { $0 }.joined(separator: ", ")
  }

  /// The model, then the project where the group does not name it; then the state.
  private static func detail(
    _ chat: ChatView, showsProject: Bool, traits: UITraitCollection
  ) -> (main: NSAttributedString, state: NSAttributedString?, spokenState: String?) {
    let font = UIFont.app(.footnote, traits: traits)
    let quiet: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: UIColor.secondaryLabel]
    let model = chat.modelName ?? chat.sourceName
    let result = NSMutableAttributedString(
      string: showsProject && !chat.projectName.isEmpty ? "\(model) · \(chat.projectName)" : model, attributes: quiet)
    let state: (String, UIColor)? = {
      switch chat.state {
      case .approval: return ("Approval", .systemBlue)
      case .input: return ("Question", .systemBlue)
      case .failed: return ("Failed", .systemRed)
      case .starting, .working, .queued: return (chat.queuePaused == true ? "Paused" : "Working", .secondaryLabel)
      case .idle: return chat.branch.map { ($0, .tertiaryLabel) }
      }
    }()
    guard let (text, color) = state else { return (result, nil, nil) }
    let line = NSMutableAttributedString(string: traits.preferredContentSizeCategory.isAccessibilityCategory ? "" : " · ", attributes: quiet)
    line.append(NSAttributedString(string: text, attributes: [.font: font, .foregroundColor: color]))
    return (result, line, text)
  }
}

extension UIFont {
  /// The same face with figures of one width, so times and counts do not jitter.
  var monospacedDigits: UIFont {
    let descriptor = fontDescriptor.addingAttributes([
      .featureSettings: [
        [UIFontDescriptor.FeatureKey.type: kNumberSpacingType, UIFontDescriptor.FeatureKey.selector: kMonospacedNumbersSelector]
      ]
    ])
    return UIFont(descriptor: descriptor, size: pointSize)
  }
}

extension UISheetPresentationController.Detent.Identifier {
  /// The height a sheet opens at before it is pulled up.
  static let opening = Self("opening")
}
