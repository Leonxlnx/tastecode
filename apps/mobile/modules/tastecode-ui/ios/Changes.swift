import UIKit

/// What the chat changed in its checkout, file by file.
final class ChangesSheet: UINavigationController {
  let threadId: String
  private let page: ChangesController
  func requestClose() { page.close() }

  init(threadId: String, startingAt path: String? = nil, onComment: ((String) -> Void)? = nil) {
    self.threadId = threadId
    page = ChangesController(threadId: threadId, onComment: onComment)
    page.initialPath = path
    super.init(rootViewController: page)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }
}

private func fileName(_ path: String) -> String {
  path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? path
}

/// "+12 −3", green and red: the one place a change's size is coloured.
func lineCounts(added: Int, removed: Int, font: UIFont) -> NSAttributedString {
  let text = NSMutableAttributedString()
  let digits = font.monospacedDigits
  if added > 0 || removed == 0 {
    text.append(NSAttributedString(string: "+\(added)", attributes: [.font: digits, .foregroundColor: UIColor.systemGreen]))
  }
  if removed > 0 {
    if text.length > 0 { text.append(NSAttributedString(string: " ", attributes: [.font: digits])) }
    text.append(NSAttributedString(string: "−\(removed)", attributes: [.font: digits, .foregroundColor: UIColor.systemRed]))
  }
  return text
}

private struct ReviewAnswer: Decodable {
  let diff: ReviewSnapshot
  let stale: Bool?
  struct Rejection: Decodable { let undo: String; let path: String }
  let rejection: Rejection?
}

private struct ReviewSnapshot: Decodable {
  let version: String
  let files: [DiffFile]
}

private final class ChangesController: UITableViewController {
  private let threadId: String
  private let onComment: ((String) -> Void)?
  private var files = [ReviewFile]()
  private var notes = [ReviewNote]()
  private var wrap = true
  private var detachedNotes = [SavedReviewNote]()
  private lazy var lease = Drafts.shared.openReview(threadId)
  private var loaded = false
  private var rejection: ReviewAnswer.Rejection?
  private var busy = false
  private var hasNotes: Bool { !notes.isEmpty || !detachedNotes.isEmpty }
  private var savedNotes: [SavedReviewNote] {
    notes.map { SavedReviewNote($0, file: files[$0.section]) } + detachedNotes
  }

  private func storeNotes() {
    Drafts.shared.saveReview(threadId, lease: lease, notes: savedNotes) { [weak self] in
      self?.showProblem("Couldn’t save your review notes. Keep this review open and try again.")
    }
  }
  private var start: IndexPath?
  private var selection: ClosedRange<Int>?
  private let cache = NSCache<NSString, DiffHighlighter.Marks>()
  private let heights = NSCache<NSIndexPath, NSNumber>()
  private var lastWidth: CGFloat = 0
  private var readingPosition: (row: IndexPath, offset: CGFloat)?
  private var font = UIFont.monospacedSystemFont(ofSize: 13, weight: .regular)
  private var inset: CGFloat { ceil(font.pointSize * 3.6) }
  var initialPath: String?
  private let viewedKey = "review.viewed.v1"

  init(threadId: String, onComment: ((String) -> Void)?) {
    self.threadId = threadId
    self.onComment = onComment
    super.init(style: .plain)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Review"
    navigationItem.largeTitleDisplayMode = .never
    navigationItem.rightBarButtonItem = UIBarButtonItem(image: Tabler.image("x", size: 22),
      primaryAction: UIAction { [weak self] _ in self?.close() })
    navigationItem.rightBarButtonItem?.accessibilityLabel = "Close"
    tableView.separatorStyle = .none
    tableView.sectionHeaderTopPadding = 0
    tableView.estimatedRowHeight = 22
    tableView.sectionHeaderHeight = UITableView.automaticDimension
    tableView.estimatedSectionHeaderHeight = 62
    tableView.register(ReviewLineCell.self, forCellReuseIdentifier: "line")
    tableView.register(UITableViewCell.self, forCellReuseIdentifier: "label")
    tableView.addGestureRecognizer(UILongPressGestureRecognizer(target: self, action: #selector(selectLines(_:))))
    cache.countLimit = 400
    cache.totalCostLimit = 1_000_000
    heights.countLimit = 1024
    registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (controller: ChangesController, _: UITraitCollection) in
      controller.resize()
    }
    contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading()
    load()
  }

  private func load(_ fields: [String: Any] = ["type": "changes.diff"]) {
    guard !busy else { return }
    guard ChangeUI.live(threadId) else {
      showProblem("Wait for the chat to reconnect.")
      return
    }
    busy = true
    start = nil
    selection = nil
    tableView.isUserInteractionEnabled = false
    navigationItem.leftBarButtonItems?.forEach { $0.isEnabled = false }
    navigationController?.isModalInPresentation = true
    toolbarItems?.forEach { $0.isEnabled = false }
    let thread = threadId
    let token = lease
    Task { [weak self] in
      guard let self else { return }
      defer {
        busy = false
        tableView.isUserInteractionEnabled = true
        navigationItem.leftBarButtonItems?.forEach { $0.isEnabled = ChangeUI.live(threadId) }
        updateTools()
      }
      do {
        let drafts = loaded ? savedNotes : try await Drafts.shared.readReview(thread, lease: token)
        var action = fields
        action["threadId"] = thread
        let data = try await AppModel.shared.request(action)
        let (result, answer, moved, lost) = try await Task.detached(priority: .userInitiated) {
          let answer = try JSONDecoder().decode(ReviewAnswer.self, from: data)
          let result = answer.diff.files.map { ReviewFile($0, thread: thread, version: answer.diff.version) }
          var moved = [ReviewNote](), lost = [SavedReviewNote]()
          for note in drafts {
            if let section = result.firstIndex(where: { $0.path == note.path }),
              let next = note.moved(to: result[section], section: section),
              !moved.contains(where: { $0.section == section && $0.range.lowerBound == next.range.lowerBound }) {
              moved.append(next)
            } else {
              lost.append(note)
            }
          }
          return (result, answer, moved, lost)
        }.value
        rejection = answer.rejection
        notes = moved
        loaded = true
        detachedNotes = lost
        show(result)
        showEarlierNotes()
        if let path = initialPath {
          initialPath = nil
          let normalized = path.replacingOccurrences(of: "\\", with: "/")
          if let section = files.firstIndex(where: { $0.path.replacingOccurrences(of: "\\", with: "/") == normalized }) {
            jump(section, animated: false)
          }
        }
        var details = [String]()
        if answer.stale == true { details.append("The files changed. Review the new lines before you decide again.") }
        if !lost.isEmpty { details.append("Some lines changed. Your notes are shown with the original lines.") }
        if !details.isEmpty {
          let alert = UIAlertController(title: "Changes Reloaded", message: details.joined(separator: "\n"), preferredStyle: .alert)
          alert.addAction(UIAlertAction(title: "OK", style: .default))
          present(alert, animated: true)
        }
        if fields["type"] as? String != "changes.diff" { AppModel.shared.send(["type": "thread.diff", "threadId": thread]) }
      } catch {
        if files.isEmpty, error.localizedDescription.contains("not a git repository") {
          empty("Not a Git Repository", "This folder has no Git history to compare with.", "git-branch")
        } else if files.isEmpty { empty("Couldn’t Load Changes", error.localizedDescription, "alert-triangle") }
        else { showProblem(error.localizedDescription) }
      }
    }
  }

  private func decisions(_ file: ReviewFile, hunk: DiffHunk? = nil) -> [UIMenuElement] {
    guard ChangeUI.live(threadId), !busy else { return [] }
    let what = hunk == nil ? "File" : "Block"
    let kept = file.kept || hunk?.decision == "accept"
    return ["accept", "reject"].map { decision in
      let reject = decision == "reject"
      return UIAction(title: (reject ? "Reject " : "Keep ") + what,
        attributes: reject ? .destructive : [], state: !reject && kept ? .on : .off) { [weak self] _ in
        self?.decide(file, hunk: hunk, reject: reject)
      }
    }
  }

  private func decide(_ file: ReviewFile, hunk: DiffHunk?, reject: Bool) {
    let what = hunk == nil ? "File" : "Block"
    var action: [String: Any] = ["type": "changes.review", "path": file.path,
      "version": file.version, "decision": reject ? "reject" : "accept"]
    action["hunkId"] = hunk?.id
    if !reject { load(action); return }
    let target = hunk.map { "the block at line \($0.newStart) in" } ?? "all changes in"
    confirmChange("Reject \(what)?", "This removes \(target) \(file.path) from the checkout.", "Reject") { [weak self] in
      self?.load(action)
    }
  }

  private func empty(_ title: String, _ detail: String, _ icon: String) {
    var config = UIContentUnavailableConfiguration.empty()
    config.image = Tabler.image(icon, size: 48)
    config.text = title
    config.secondaryText = detail
    contentUnavailableConfiguration = config
  }

  private func show(_ snapshot: [ReviewFile]) {
    readingPosition = nil
    guard !snapshot.isEmpty else {
      files = []
      navigationItem.subtitle = nil
      navigationItem.leftBarButtonItems = nil
      resize()
      if detachedNotes.isEmpty { empty("No Changes", "This checkout has no uncommitted changes.", "check") }
      else { contentUnavailableConfiguration = nil }
      return
    }
    contentUnavailableConfiguration = nil
    let viewed = UserDefaults.standard.dictionary(forKey: viewedKey) as? [String: String] ?? [:]
    files = snapshot.enumerated().map { section, source in
      var file = source
      file.viewed = viewed[file.key] == file.fingerprint
      file.folded = file.viewed
      let anchors = Set(notes.filter { $0.section == section }.map { $0.range.lowerBound })
      if !anchors.isEmpty { file.folded = false; file.expanded = true }
      file.layout(notes: anchors)
      return file
    }
    let plus = files.reduce(0) { $0 + $1.added }
    let minus = files.reduce(0) { $0 + $1.removed }
    navigationItem.subtitle = "\(files.count) \(files.count == 1 ? "file" : "files") · +\(plus) −\(minus)"
    let menu = UIMenu(children: [UIDeferredMenuElement.uncached { [weak self] done in
      guard let self else { done([]); return }
      let toggle = UIAction(title: "Wrap Lines", state: self.wrap ? .on : .off) { [weak self] _ in
        self?.wrap.toggle()
        self?.resize()
      }
      let folding = self.files.contains { !$0.folded }
      let fold = UIAction(title: folding ? "Fold All Files" : "Expand All Files") { [weak self] _ in
        guard let self else { return }
        let current = self.visibleFile
        for index in self.files.indices {
          self.files[index].folded = folding
          self.files[index].layout(notes: Set(self.notes.filter { $0.section == index }.map { $0.range.lowerBound }))
        }
        self.readingPosition = nil
        self.resize()
        self.tableView.layoutIfNeeded()
        if self.files.indices.contains(current) { self.move(to: self.tableView.rectForHeader(inSection: current).minY) }
      }
      let visible = self.visibleFile
      let items = self.files.enumerated().map { section, file in
        UIAction(title: "\(section + 1). " + fileName(file.path), subtitle: file.path,
          image: file.viewed ? Tabler.image("circle-check-filled") : nil, state: section == visible ? .on : .off) { [weak self] _ in
          self?.jump(section)
        }
      }
      let reload = UIAction(title: "Reload Changes", image: Tabler.image("refresh")) { [weak self] _ in self?.load() }
      done([fold, toggle, reload, UIMenu(options: .displayInline, children: items)])
    }])
    navigationItem.leftBarButtonItem = UIBarButtonItem(image: Tabler.image("list", size: 22), menu: menu)
    navigationItem.leftBarButtonItem?.accessibilityLabel = "Files and line wrapping"
    if let list = navigationItem.leftBarButtonItem, files.count > 1 || files.first?.hunks.count ?? 0 > 1 {
      let next = UIBarButtonItem(image: Tabler.image("chevron-down"), primaryAction: UIAction { [weak self] _ in
        self?.moveChange(forward: true)
      })
      next.accessibilityLabel = "Next change"
      let previous = UIBarButtonItem(image: Tabler.image("chevron-up"), primaryAction: UIAction { [weak self] _ in
        self?.moveChange(forward: false)
      })
      previous.accessibilityLabel = "Previous change"
      navigationItem.leftBarButtonItems = [list, previous, next]
    }
    resize()
  }

  override func updateProperties() {
    super.updateProperties()
    let live = ChangeUI.live(threadId)
    navigationItem.leftBarButtonItems?.forEach { $0.isEnabled = live && !busy }
    toolbarItems?.forEach { $0.isEnabled = live && !busy }
  }

  override func scrollViewDidScroll(_ scrollView: UIScrollView) {
    guard navigationController?.parent is PadChatsController,
      scrollView.isDragging || scrollView.isDecelerating,
      let row = tableView.indexPathsForVisibleRows?.first else { return }
    readingPosition = (row, tableView.rectForRow(at: row).minY - tableView.contentOffset.y)
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    if let header = tableView.tableHeaderView {
      let width = tableView.bounds.width
      let height = header.systemLayoutSizeFitting(CGSize(width: width, height: 0),
        withHorizontalFittingPriority: .required, verticalFittingPriority: .fittingSizeLevel).height
      if header.frame.height != height {
        header.frame.size.height = height
        tableView.tableHeaderView = header
      }
    }
    if tableView.bounds.width != lastWidth {
      lastWidth = tableView.bounds.width
      resize()
      if let (anchor, offset) = readingPosition,
        files.indices.contains(anchor.section), files[anchor.section].rows.indices.contains(anchor.row) {
        tableView.layoutIfNeeded()
        let limit = tableView.contentSize.height + tableView.adjustedContentInset.bottom - tableView.bounds.height
        tableView.contentOffset.y = max(-tableView.adjustedContentInset.top,
          min(limit, tableView.rectForRow(at: anchor).minY - offset))
      }
    }
  }

  private func resize() {
    font = UIFontMetrics(forTextStyle: .footnote).scaledFont(
      for: .monospacedSystemFont(ofSize: 13, weight: .regular), compatibleWith: traitCollection)
    heights.removeAllObjects()
    tableView.reloadData()
  }

  private var visibleFile: Int {
    let y = tableView.contentOffset.y + tableView.adjustedContentInset.top
    return files.indices.last { tableView.rectForHeader(inSection: $0).minY <= y + 1 } ?? 0
  }

  /// Jump by hunk within a file, then by file. A folded file stays folded.
  private func moveChange(forward: Bool) {
    guard !files.isEmpty, !busy else { return }
    let bottom = tableView.contentOffset.y + tableView.bounds.height - tableView.adjustedContentInset.bottom
    if forward, bottom >= tableView.contentSize.height - 1 {
      move(to: tableView.rectForHeader(inSection: 0).minY)
      return
    }
    let section = visibleFile
    let file = files[section]
    let header = tableView.rectForHeader(inSection: section)
    let top = tableView.contentOffset.y + tableView.adjustedContentInset.top
    let starts = file.rows.indices.compactMap { row -> CGFloat? in
      guard case .line(let index) = file.rows[row], file.breaks.contains(index) else { return nil }
      return tableView.rectForRow(at: IndexPath(row: row, section: section)).minY - header.height
    }
    if forward, let y = starts.first(where: { $0 > top + 2 }) { move(to: y); return }
    if !forward, let y = ([header.minY] + starts).last(where: { $0 < top - 2 }) { move(to: y); return }
    let target = (section + (forward ? 1 : files.count - 1)) % files.count
    let targetHeader = tableView.rectForHeader(inSection: target)
    if !forward, let row = files[target].rows.lastIndex(where: { row in
      if case .line(let index) = row { return files[target].breaks.contains(index) }
      return false
    }) {
      move(to: tableView.rectForRow(at: IndexPath(row: row, section: target)).minY - targetHeader.height)
    } else {
      move(to: targetHeader.minY)
    }
  }

  private func jump(_ section: Int, animated: Bool = true) {
    guard files.indices.contains(section) else { return }
    if files[section].folded {
      files[section].folded = false
      refresh(section)
    }
    tableView.layoutIfNeeded()
    move(to: tableView.rectForHeader(inSection: section).minY, animated: animated)
  }

  private func move(to position: CGFloat, animated: Bool = true) {
    let y = position - tableView.adjustedContentInset.top
    let limit = tableView.contentSize.height - tableView.bounds.height + tableView.adjustedContentInset.bottom
    tableView.setContentOffset(CGPoint(x: 0, y: max(-tableView.adjustedContentInset.top, min(y, limit))),
                               animated: animated && !UIAccessibility.isReduceMotionEnabled)
  }

  private func refresh(_ section: Int) {
    readingPosition = nil
    let anchors = Set(notes.filter { $0.section == section }.map { $0.range.lowerBound })
    files[section].layout(notes: anchors)
    heights.removeAllObjects()
    UIView.performWithoutAnimation { tableView.reloadSections(IndexSet(integer: section), with: .none) }
  }

  private func mark(_ section: Int) {
    files[section].viewed.toggle()
    let file = files[section]
    files[section].folded = file.viewed
    var viewed = UserDefaults.standard.dictionary(forKey: viewedKey) as? [String: String] ?? [:]
    viewed[file.key] = file.viewed ? file.fingerprint : nil
    if viewed.count > 1024, let victim = viewed.keys.first(where: { $0 != file.key }) { viewed[victim] = nil }
    UserDefaults.standard.set(viewed, forKey: viewedKey)
    refresh(section)
  }

  override func numberOfSections(in tableView: UITableView) -> Int { files.count }

  override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
    files[section].rows.count
  }

  override func tableView(_ tableView: UITableView, viewForHeaderInSection section: Int) -> UIView? {
    let file = files[section]
    let header = UITableViewHeaderFooterView(reuseIdentifier: nil)
    header.backgroundConfiguration = .listPlainHeaderFooter()
    header.backgroundConfiguration?.backgroundColor = .systemBackground
    var config = UIButton.Configuration.plain()
    config.image = Tabler.image(file.folded ? "chevron-right" : "chevron-down", size: 16)
    config.imagePadding = 8
    config.baseForegroundColor = .label
    config.titleAlignment = .leading
    config.titleLineBreakMode = .byWordWrapping
    let name = fileName(file.path)
    config.attributedTitle = AttributedString(name, attributes: AttributeContainer().font(
      UIFont.app(.subheadline, weight: .semibold, traits: traitCollection)))
    let directory = String(file.path.dropLast(name.count).dropLast())
    let position = files.count > 1 ? "\(section + 1) of \(files.count)" : ""
    let folder = [position, directory].filter { !$0.isEmpty }.joined(separator: " · ")
    if !folder.isEmpty {
      config.attributedSubtitle = AttributedString(folder, attributes: AttributeContainer()
        .font(UIFont.app(.caption1, traits: traitCollection)).foregroundColor(UIColor.secondaryLabel))
      config.subtitleLineBreakMode = .byTruncatingMiddle
    }
    let fold = UIButton(configuration: config)
    fold.addAction(UIAction { [weak self] _ in
      self?.files[section].folded.toggle()
      self?.refresh(section)
    }, for: .touchUpInside)
    fold.contentHorizontalAlignment = .leading
    fold.accessibilityLabel = "\(file.folded ? "Expand" : "Fold") \(file.path)"
    fold.accessibilityValue = position
    fold.accessibilityTraits.insert(.header)
    let counts = UILabel()
    if file.added + file.removed > 0 {
      counts.attributedText = lineCounts(added: file.added, removed: file.removed, font: .app(.footnote, traits: traitCollection))
    }
    counts.setContentCompressionResistancePriority(.required, for: .horizontal)
    // The name takes the room that is left, so the counts keep to one column.
    counts.setContentHuggingPriority(.required, for: .horizontal)
    fold.setContentHuggingPriority(.init(1), for: .horizontal)
    let mark = UIButton(type: .system)
    mark.setImage(Tabler.image(file.viewed ? "circle-check-filled" : "circle", size: 22), for: .normal)
    mark.tintColor = file.viewed ? .tintColor : .secondaryLabel
    mark.accessibilityLabel = file.viewed ? "Mark as Unviewed" : "Mark as Viewed"
    mark.addAction(UIAction { [weak self] _ in self?.mark(section) }, for: .touchUpInside)
    let details = UIStackView(arrangedSubviews: [fold, counts])
    details.axis = traitCollection.preferredContentSizeCategory.isAccessibilityCategory ? .vertical : .horizontal
    details.alignment = details.axis == .vertical ? .leading : .center
    let more = UIButton(type: .system)
    more.setImage(Tabler.image(file.kept ? "check" : "menu-2", size: 20), for: .normal)
    more.accessibilityLabel = "Review \(file.path)"
    more.showsMenuAsPrimaryAction = true
    more.menu = UIMenu(children: [UIDeferredMenuElement.uncached { [weak self] done in
      guard let self else { done([]); return }
      var items = self.decisions(file)
      if !items.isEmpty && !file.hunks.isEmpty {
        let blocks = file.hunks.map { hunk in
          UIMenu(title: "Line \(hunk.newStart) · +\(hunk.lines.filter { $0.kind == "addition" }.count) −\(hunk.lines.filter { $0.kind == "deletion" }.count)", children: self.decisions(file, hunk: hunk))
        }
        items.append(UIMenu(title: "Review Block", children: blocks))
      }
      done(items)
    }])
    more.widthAnchor.constraint(equalToConstant: 44).isActive = true
    more.heightAnchor.constraint(equalToConstant: 44).isActive = true
    let stack = UIStackView(arrangedSubviews: [details, mark, more])
    stack.alignment = .center
    header.contentView.addPinned(stack, insets: UIEdgeInsets(top: 4, left: 4, bottom: 4, right: 6))
    NSLayoutConstraint.activate([mark.widthAnchor.constraint(equalToConstant: 44),
      mark.heightAnchor.constraint(equalToConstant: 44), fold.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)])
    return header
  }

  override func tableView(_ tableView: UITableView, heightForRowAt path: IndexPath) -> CGFloat {
    let file = files[path.section]
    guard case .line(let i) = file.rows[path.row] else { return UITableView.automaticDimension }
    if !wrap { return ceil(font.lineHeight) + ReviewLayout.padding * 2 }
    if let hit = heights.object(forKey: path as NSIndexPath) { return CGFloat(hit.doubleValue) }
    let height = ReviewLayout.height(ReviewLayout.preview(file.lines[i].text), font: font,
      width: max(1, tableView.bounds.width - inset - 10), indent: font.pointSize, lineHeight: ceil(font.lineHeight))
    heights.setObject(NSNumber(value: Double(height)), forKey: path as NSIndexPath)
    return height
  }

  override func tableView(_ tableView: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell {
    let file = files[path.section]
    let row = file.rows[path.row]
    if case .line(let i) = row, let cell = tableView.dequeueReusableCell(withIdentifier: "line", for: path) as? ReviewLineCell {
      cell.display(file, index: i, font: font, inset: inset, wrap: wrap, cache: cache)
      return cell
    }
    let cell = tableView.dequeueReusableCell(withIdentifier: "label", for: path)
    var config = UIListContentConfiguration.cell()
    config.textProperties.font = .app(.footnote, traits: traitCollection)
    config.textProperties.numberOfLines = 0
    config.textProperties.color = .secondaryLabel
    config.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 14, leading: 16, bottom: 14, trailing: 16)
    var interactive = true
    switch row {
    case .summary(let label):
      config.text = label
      interactive = !file.lines.isEmpty
      if interactive { config.secondaryText = file.expanded ? "Hide Changes" : "Show Changes" }
    case .message(let label):
      config.text = label
      config.textProperties.alignment = .center
      config.directionalLayoutMargins.top = 2
      config.directionalLayoutMargins.bottom = 2
      interactive = false
    case .context(let range):
      let verb = file.visibleContext.contains(range.lowerBound) ? "Hide" : "Show"
      config.text = "\(verb) \(range.count) Unchanged Lines"
    case .note(let index):
      if let note = note(at: index, in: path.section) {
        config.text = note.text
        config.secondaryText = note.location(file)
        config.textProperties.color = .label
      }
    case .line: break
    }
    cell.accessibilityTraits = interactive ? .button : .staticText
    cell.selectionStyle = interactive ? .default : .none
    cell.contentConfiguration = config
    return cell
  }

  override func tableView(_ tableView: UITableView, didEndDisplaying cell: UITableViewCell, forRowAt path: IndexPath) {
    (cell as? ReviewLineCell)?.cancel()
  }

  override func tableView(_ tableView: UITableView, didSelectRowAt path: IndexPath) {
    tableView.deselectRow(at: path, animated: false)
    let section = path.section
    switch files[section].rows[path.row] {
    case .line(let i):
      edit(note(at: i, in: section) ?? ReviewNote(section: section, range: i...i, text: ""))
    case .note(let i):
      if let current = note(at: i, in: section) { edit(current) }
    case .summary:
      guard !files[section].lines.isEmpty else { return }
      files[section].expanded.toggle()
      refresh(section)
    case .context(let range):
      if !files[section].visibleContext.insert(range.lowerBound).inserted {
        files[section].visibleContext.remove(range.lowerBound)
      }
      refresh(section)
    case .message: break
    }
  }

  @objc private func selectLines(_ gesture: UILongPressGestureRecognizer) {
    let path = tableView.indexPathForRow(at: gesture.location(in: tableView))
    switch gesture.state {
    case .began, .changed:
      guard let path, case .line(let i) = files[path.section].rows[path.row] else { return }
      if gesture.state == .began { start = path }
      guard let start, start.section == path.section,
            case .line(let first) = files[path.section].rows[start.row] else { return }
      let range = min(first, i)...max(first, i)
      guard selection != range else { return }
      // Never quote folded context or span a gap between hunks.
      let rows = files[path.section].rows[min(start.row, path.row)...max(start.row, path.row)]
      var count = 0
      for row in rows {
        if case .message = row { return }
        if case .line = row { count += 1 }
      }
      guard count == range.count else { return }
      selection = range
      for visible in tableView.indexPathsForVisibleRows ?? [] where visible.section == path.section {
        if case .line(let j) = files[visible.section].rows[visible.row] {
          tableView.cellForRow(at: visible)?.contentView.backgroundColor = range.contains(j) ? UIColor.tintColor.withAlphaComponent(0.18) : .clear
        }
      }
    default:
      if gesture.state == .ended, let start, let selection {
        edit(ReviewNote(section: start.section, range: selection, text: ""))
      }
      start = nil
      selection = nil
      for cell in tableView.visibleCells where cell is ReviewLineCell { cell.contentView.backgroundColor = .clear }
    }
  }

  private func note(at index: Int, in section: Int) -> ReviewNote? {
    notes.first { $0.section == section && $0.range.lowerBound == index }
  }

  private func edit(_ draft: ReviewNote) {
    let file = files[draft.section]
    let existing = note(at: draft.range.lowerBound, in: draft.section)
    let preview = file.lines[draft.range].prefix(4).map { String(ReviewLayout.preview($0.text).prefix(100)) }.joined(separator: "\n")
    let alert = UIAlertController(title: draft.location(file), message: preview, preferredStyle: .alert)
    if onComment != nil {
      alert.addTextField { field in
        field.placeholder = "Comment"
        field.text = existing?.text
        field.returnKeyType = .done
      }
      let save = UIAlertAction(title: existing == nil ? "Add Note" : "Update Note", style: .default) { [weak self, weak alert] _ in
        guard let text = alert?.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty else { return }
        var updated = draft
        updated.text = text
        self?.save(updated)
      }
      if let field = alert.textFields?.first {
        save.isEnabled = !draft.text.isEmpty || existing != nil
        field.addAction(UIAction { [weak field, weak save] _ in
          save?.isEnabled = !(field?.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }, for: .editingChanged)
      }
      alert.addAction(save)
      alert.preferredAction = save
      if let existing {
        alert.addAction(UIAlertAction(title: "Delete Note", style: .destructive) { [weak self] _ in
          var deleted = existing
          deleted.text = ""
          self?.save(deleted)
        })
      }
    }
    var offset = 0
    for hunk in file.hunks {
      defer { offset += hunk.lines.count }
      guard draft.range.lowerBound >= offset, draft.range.upperBound < offset + hunk.lines.count else { continue }
      if ChangeUI.live(threadId) {
        for reject in [false, true] {
          alert.addAction(UIAlertAction(title: reject ? "Reject Block…" : "Keep Block", style: .default) { [weak self] _ in
            self?.decide(file, hunk: hunk, reject: reject)
          })
        }
      }
      break
    }
    alert.addAction(UIAlertAction(title: "Copy Code", style: .default) { _ in
      UIPasteboard.general.string = file.lines[draft.range].map(\.text).joined(separator: "\n")
    })
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    present(alert, animated: true)
  }

  private func save(_ note: ReviewNote) {
    notes.removeAll { $0.section == note.section && $0.range.lowerBound == note.range.lowerBound }
    if !note.text.isEmpty { notes.append(note) }
    storeNotes()
    updateTools()
    refresh(note.section)
  }

  private func showEarlierNotes() {
    guard !detachedNotes.isEmpty else {
      tableView.tableHeaderView = nil
      if files.isEmpty { empty("No Changes", "This checkout has no uncommitted changes.", "check") }
      return
    }
    let stack = UIStackView()
    stack.axis = .vertical
    stack.isLayoutMarginsRelativeArrangement = true
    stack.directionalLayoutMargins = .init(top: 12, leading: 16, bottom: 12, trailing: 16)
    for (index, note) in detachedNotes.enumerated() {
      let label = UILabel()
      label.numberOfLines = 0
      label.font = .app(.subheadline, traits: traitCollection)
      label.text = "Earlier version\n" + note.message
      stack.addArrangedSubview(label)
      let remove = UIButton(type: .system)
      remove.contentHorizontalAlignment = .leading
      remove.setTitle("Delete Note", for: .normal)
      remove.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
      remove.addAction(UIAction { [weak self] _ in
        let alert = UIAlertController(title: "Delete Note?", message: note.text, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Delete", style: .destructive) { [weak self] _ in
          guard let self else { return }
          self.detachedNotes.remove(at: index)
          self.storeNotes()
          self.showEarlierNotes()
          self.updateTools()
        })
        self?.present(alert, animated: true)
      }, for: .touchUpInside)
      stack.addArrangedSubview(remove)
    }
    tableView.tableHeaderView = stack
  }

  private func updateTools() {
    navigationController?.isModalInPresentation = hasNotes
    let add = UIBarButtonItem(title: "Add to Message", primaryAction: UIAction { [weak self] _ in
      guard let self, let onComment = self.onComment else { return }
      let attached = self.notes.sorted { ($0.section, $0.range.lowerBound) < ($1.section, $1.range.lowerBound) }
        .map { $0.message(self.files[$0.section]) }
      let message = (attached + self.detachedNotes.map(\.message)).joined(separator: "\n\n")
      let key = self.threadId, token = self.lease
      self.finish {
        onComment(message)
        Drafts.shared.flush(key, clearingReview: token)
      }
    })
    var tools: [UIBarButtonItem] = []
    if let rejection {
      tools.append(UIBarButtonItem(title: "Undo", primaryAction: UIAction { [weak self] _ in
        self?.confirmChange("Undo Rejection?", "Put the rejected changes back in \(rejection.path).", "Undo") {
          self?.load(["type": "changes.undoReview", "undo": rejection.undo])
        }
      }))
    }
    tools.append(.flexibleSpace())
    if hasNotes { tools += [add, .flexibleSpace()] }
    if !files.isEmpty {
      tools.append(UIBarButtonItem(title: "Commit", primaryAction: UIAction { [weak self] _ in
        guard let self, ChangeUI.live(self.threadId) else { return }
        self.presentSheet(CommitScreen(threadId: self.threadId))
      }))
    }
    toolbarItems = tools
    setNeedsUpdateProperties()
    navigationController?.setToolbarHidden(tools.count == 1, animated: !UIAccessibility.isReduceMotionEnabled)
  }

  private func finish(_ completion: (() -> Void)? = nil) {
    if let pad = navigationController?.parent as? PadChatsController {
      pad.closeReview()
      completion?()
    } else {
      dismiss(animated: true, completion: completion)
    }
  }

  func close() {
    guard !busy else { return }
    guard hasNotes else { finish(); return }
    let alert = UIAlertController(title: "Close Review?", message: "Keep these notes for the next time you open this review.", preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "Keep Reviewing", style: .cancel))
    alert.addAction(UIAlertAction(title: "Save and Close", style: .default) { [weak self] _ in self?.finish() })
    alert.addAction(UIAlertAction(title: "Discard", style: .destructive) { [weak self] _ in
      self?.notes = []
      self?.detachedNotes = []
      self?.storeNotes()
      self?.finish()
    })
    present(alert, animated: true)
  }
}
