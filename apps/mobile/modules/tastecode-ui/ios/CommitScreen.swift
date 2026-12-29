import UIKit

final class CommitScreen: UINavigationController {
  init(threadId: String) {
    super.init(rootViewController: CommitPage(threadId: threadId))
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }
}

struct GitTarget: Decodable {
  let repository: String
  let number: Int
  var fields: [String: Any] { ["repository": repository, "number": number] }
  var name: String { "\(repository) #\(number)" }
}

struct GitCheckout: Decodable {
  struct File: Decodable {
    let path, status: String
    let previousPath: String?
    var selected: Bool
  }
  struct Last: Decodable {
    let message: String
    let undo: String?
  }
  let last: Last?
  struct Base: Decodable {
    let repository: String
    let base: String?
    var name: String { repository + (base.map { ":\($0)" } ?? "") }
  }
  let path, key: String
  let headOid: String?
  var branchLabel: String {
    let name = branch ?? "Not on a branch"
    guard let headOid, !headOid.isEmpty else { return name }
    return name + " · " + headOid.prefix(7)
  }
  let branch, notice, destination, version: String?
  let working, push: Bool
  let repository: String?
  let ahead: Int
  let pullRequest: GitTarget?
  let create: Base?
  let branches: [String]?
  let title, body: String?
  var files: [File]?
}

/// Git reads only while connected. Keep the last result visible if a follow-up read fails.
class GitForm: FormController {
  func checkoutName(_ path: String) -> String {
    let projects = model.chats.projects
    let name = projects.first { $0.path == path }?.name
      ?? path.split { $0 == "/" || $0 == "\\" }.last.map(String.init) ?? path
    let hints = projectHints(projects.map { ($0.name, $0.path) })
    return hints[path].map { name + " · …/" + $0 } ?? name
  }

  var result: String?
  private var failure: String?
  private var busy = false
  private var loaded = false
  private var connected: Bool { model.link?.phase == .open }

  override func viewDidLoad() {
    super.viewDidLoad()
    collectionView.keyboardDismissMode = .interactive
    if navigationController?.viewControllers.first === self {
      navigationItem.leftBarButtonItem = closeItem()
    }
    let refresh = UIBarButtonItem(image: Tabler.image("refresh"), primaryAction: UIAction { [weak self] _ in
      self?.refreshGit()
    })
    refresh.accessibilityLabel = "Refresh"
    navigationItem.rightBarButtonItem = refresh
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    refreshGit()
  }

  override func updateProperties() {
    if !connected { loaded = false }
    super.updateProperties()
  }

  func loadGit() async throws {}
  func gitSections() -> [Section] { [] }

  func refreshGit() {
    run("Loading…", refresh: false) { [self] in
      loaded = false
      try await loadGit()
      loaded = true
    }
  }

  func run(_ label: String, refresh: Bool = true, _ perform: @escaping () async throws -> Void) {
    guard !busy, connected else { return }
    busy = true
    failure = nil
    result = nil
    view.endEditing(true)
    collectionView.isUserInteractionEnabled = false
    navigationItem.rightBarButtonItems?.forEach { $0.isEnabled = false }
    navigationItem.subtitle = label
    Task {
      do { try await perform() }
      catch { failure = error.localizedDescription }
      if refresh {
        loaded = false
        do {
          try await loadGit()
          loaded = true
        } catch { failure = [failure, error.localizedDescription].compactMap { $0 }.joined(separator: "\n") }
      }
      navigationItem.subtitle = nil
      busy = false
      collectionView.isUserInteractionEnabled = true
      navigationItem.rightBarButtonItems?.forEach { $0.isEnabled = true }
      reload()
      if let feedback = failure ?? result {
        collectionView.setContentOffset(CGPoint(x: 0, y: -collectionView.adjustedContentInset.top), animated: false)
        UIAccessibility.post(notification: .announcement, argument: feedback)
      }
    }
  }

  override func sections() -> [Section] {
    guard connected else {
      return [Section(id: "offline", rows: [noteRow("offline", "Reconnect to your computer, then refresh.")])]
    }
    var rows = [Row]()
    if let result { rows.append(noteRow("result", result)) }
    if let failure { rows.append(noteRow("failure", failure)) }
    if !loaded && !busy {
      rows.append(buttonRow("retry", "Refresh") { [weak self] in self?.refreshGit() })
    }
    return (rows.isEmpty ? [] : [Section(id: "feedback", rows: rows)]) + (loaded ? gitSections() : [])
  }

  func confirm(_ action: String, _ detail: String, destructive: Bool = false, go: @escaping () -> Void) {
    confirmChange(action + "?", detail, action, destructive: destructive, run: go)
  }

  func editor(_ label: String, height: CGFloat = 100) -> UITextView {
    let field = UITextView()
    field.backgroundColor = .clear
    field.accessibilityLabel = label
    field.font = .app(.body, traits: traitCollection)
    field.adjustsFontForContentSizeCategory = true
    field.heightAnchor.constraint(equalToConstant: height).isActive = true
    return field
  }

  func fieldRow(_ id: String, _ field: UITextView) -> Row {
    viewRow(id, field, insets: .init(top: 4, leading: 12, bottom: 4, trailing: 12))
  }

  func line(_ id: String, _ text: String, _ detail: String? = nil, checked: Bool? = nil,
            action: (() -> Void)? = nil) -> Row {
    Row(id: id, key: "\(text)|\(detail ?? "")|\(String(describing: checked))|\(action != nil)", configure: { cell, traits in
      var content = UIListContentConfiguration.subtitleCell()
      content.text = text
      content.textProperties.font = .app(.body, traits: traits)
      content.textProperties.numberOfLines = 0
      content.secondaryText = detail
      content.secondaryTextProperties.numberOfLines = 0
      content.secondaryTextProperties.font = .app(.subheadline, traits: traits)
      content.secondaryTextProperties.color = .secondaryLabel
      if let checked {
        content.image = Tabler.image(checked ? "circle-check-filled" : "circle")
        content.imageProperties.tintColor = checked ? .tintColor : .secondaryLabel
      }
      cell.contentConfiguration = content
      cell.accessibilityTraits = action == nil ? .staticText : .button
      cell.accessibilityValue = checked.map { $0 ? "Selected" : "Not selected" }
      if action != nil && checked == nil { cell.accessories = [.disclosureIndicator()] }
    }, action: action)
  }
}

private final class CommitPage: GitForm, UITextViewDelegate {
  private let threadId: String
  private lazy var message = editor("Commit message", height: traitCollection.userInterfaceIdiom == .phone ? 64 : 100)
  private var info: GitCheckout?
  private var undo: (hash: String, message: String)?
  private var hasMessage = false
  private var draft: (key: String, lease: UUID)?

  private func saveMessage() {
    guard let draft, Drafts.shared.owns(draft.key, draft.lease) else { return }
    Drafts.shared.save(draft.key, .init(text: message.text ?? "", images: [], commitFiles: selection))
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    if let draft { Drafts.shared.flush(draft.key) }
  }
  private var selection: [String] { info?.files?.filter(\.selected).map(\.path) ?? [] }

  init(threadId: String) {
    self.threadId = threadId
    super.init(nibName: nil, bundle: nil)
    title = "Commit"
  }
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    message.delegate = self
    if traitCollection.userInterfaceIdiom == .phone {
      message.backgroundColor = .tertiarySystemFill
      message.layer.cornerRadius = 14
      message.textContainerInset = .init(top: 10, left: 8, bottom: 10, right: 8)
    }
  }

  func textViewDidBeginEditing(_ textView: UITextView) {
    guard traitCollection.userInterfaceIdiom == .phone else { return }
    // Leave the message label in view and make room for the first file above the keyboard.
    let y = textView.convert(textView.bounds, to: collectionView).minY
    let offset = max(0, y - 42) - collectionView.adjustedContentInset.top
    collectionView.setContentOffset(CGPoint(x: 0, y: offset), animated: !UIAccessibility.isReduceMotionEnabled)
  }

  func textViewDidChange(_ textView: UITextView) {
    saveMessage()
    let filled = !textView.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    if filled != hasMessage {
      hasMessage = filled
      reload()
    }
  }

  override func loadGit() async throws {
    var request: [String: Any] = ["type": "git.status", "threadId": threadId]
    if info != nil { request["files"] = selection }
    let data = try await model.request(request)
    var fresh = try await Task.detached { try JSONDecoder().decode(GitCheckout.self, from: data) }.value
    let key = DraftFile.commit(fresh.path, fresh.branch)
    if draft?.key != key {
      if let draft { Drafts.shared.flush(draft.key) }
      let lease = Drafts.shared.claim(key)
      draft = (key, lease)
      let saved: Drafts.Snapshot = await withCheckedContinuation { result in
        Drafts.shared.read(key) { result.resume(returning: $0) }
      }
      guard Drafts.shared.owns(key, lease) else { throw CancellationError() }
      message.text = saved.text
      // Never expand a saved message to cover newly changed files. Older
      // drafts have no selection, so let the person pick the files again.
      if !saved.text.isEmpty, var files = fresh.files {
        let selected = Set(saved.commitFiles ?? [])
        for i in files.indices { files[i].selected = selected.contains(files[i].path) }
        fresh.files = files
      }
    }
    if let last = fresh.last, let hash = last.undo, hash == fresh.headOid {
      undo = (hash, last.message)
    } else { undo = nil }
    hasMessage = !message.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    info = fresh
  }

  override func gitSections() -> [Section] {
    guard let info, let files = info.files else { return [] }
    var sections = [Section(id: "checkout", rows: [
      line("branch", info.branchLabel, checkoutName(info.path)) { [weak self] in
        guard let self else { return }
        push(BranchPicker(threadId: threadId))
      }
    ])]
    var next = [Row]()
    if let undo, !info.working {
      next.append(buttonRow("undo", "Undo Commit") { [weak self] in
        self?.confirm("Undo Commit", "Take back \(undo.hash.prefix(7)) on \(info.branch ?? info.path). Keep its changes here.", destructive: true) {
          self?.undoCommit(undo.hash, undo.message)
        }
      })
    }
    if !info.working, info.push, let destination = info.destination {
      next.append(buttonRow("push", "Push to \(destination)") { [weak self] in self?.askPush(info, commit: false) })
    }
    if info.create != nil && info.pullRequest != nil {
      next.append(buttonRow("newPR", "Create Pull Request") { [weak self] in
        guard let self else { return }
        push(PullRequestScreen(threadId: threadId, create: true))
      })
    }
    if info.create != nil || info.pullRequest != nil {
      let label = info.pullRequest.map { "Pull Request #\($0.number)" } ?? "Create Pull Request"
      next.append(buttonRow("pr", label) { [weak self] in
        guard let self else { return }
        push(PullRequestScreen(threadId: threadId))
      })
    }
    if let notice = info.notice { next.append(noteRow("notice", notice)) }
    let filesFirst = !files.isEmpty
    if !filesFirst && !next.isEmpty { sections.append(Section(id: "next", rows: next)) }
    if files.isEmpty {
      sections.append(Section(id: "empty", rows: [noteRow("clean", "No changes to commit.")]))
      return sections
    }
    let count = selection.count
    var actions = [fieldRow("message", message)]
    if let draft, Drafts.shared.failures.contains(draft.key) {
      actions.append(noteRow("saveError", "Message not saved. Keep Syntax open and check available storage."))
    }
    if info.working {
      actions.append(noteRow("wait", "Wait until the chat finishes its turn."))
    } else {
      // Keep the file rows still when the last selection is cleared.
      func fileAction(_ id: String, _ title: String, action: @escaping () -> Void) -> Row {
        guard count == 0 else { return buttonRow(id, title, action: action) }
        return Row(id: id, key: "disabled|" + title, configure: { cell, traits in
          var content = UIListContentConfiguration.cell()
          content.text = title
          content.textProperties.numberOfLines = 0
          content.textProperties.font = .app(.body, traits: traits)
          content.textProperties.color = .secondaryLabel
          cell.contentConfiguration = content
          cell.accessibilityValue = "Unavailable. Select a file first."
        })
      }
      if !hasMessage || traitCollection.userInterfaceIdiom != .phone {
        actions.append(fileAction("draft", "Write It for Me") { [weak self] in self?.generateMessage() })
      } else {
        next.append(fileAction("draft", "Write It for Me") { [weak self] in self?.generateMessage() })
      }
      if hasMessage {
        let title = count == files.count
          ? "Commit \(count.formatted()) \(count == 1 ? "file" : "files")"
          : "Commit \(count.formatted()) of \(files.count.formatted())"
        actions.append(fileAction("commit", title) { [weak self] in self?.commit(push: false) })
        if info.destination != nil {
          actions.append(fileAction("both", "Commit and Push") { [weak self] in self?.askPush(info, commit: true) })
        }
      }
    }
    sections.append(Section(id: "write", header: "Commit message", rows: actions))
    var rows = [buttonRow("all", count == files.count ? "Deselect All" : "Select All") { [weak self] in
      guard let self else { return }
      for i in files.indices { self.info?.files?[i].selected = count != files.count }
      if hasMessage { saveMessage() }
      reload()
    }]
    for (i, file) in files.enumerated() {
      rows.append(line("file\(i)", file.path, file.previousPath.map { "Renamed from \($0)" } ?? file.status.capitalized,
                       checked: file.selected) { [weak self] in
        guard let self else { return }
        self.info?.files?[i].selected.toggle()
        if hasMessage { saveMessage() }
        reload()
      })
    }
    sections.append(Section(id: "files", header: "\(count) of \(files.count) selected", rows: rows))
    if filesFirst && !next.isEmpty { sections.append(Section(id: "next", rows: next)) }
    return sections
  }

  private func request(_ verb: String) -> [String: Any] {
    ["type": "git." + verb, "threadId": threadId, "version": info?.version ?? "", "files": selection]
  }

  private func generateMessage() {
    struct Draft: Decodable { let message: String }
    run("Drafting…") { [self] in
      let answer = try await model.request(Draft.self, request("draft"))
      message.text = answer.message
      saveMessage()
    }
  }

  private func askPush(_ info: GitCheckout, commit: Bool) {
    guard let branch = info.branch, let destination = info.destination else { return }
    let count = info.ahead + (commit ? 1 : 0)
    let what = info.ahead > 0 ? "\(count) \(count == 1 ? "commit" : "commits") from " : ""
    let repo = destination.hasPrefix("origin/") ? info.repository.map { " (\($0))" } ?? "" : ""
    confirm(commit ? "Commit and Push" : "Push", "Push \(what)\(branch) to \(destination)\(repo).") { [weak self] in
      guard let self else { return }
      if commit { self.commit(push: true) }
      else { run("Pushing…") { try await self.send(info) } }
    }
  }

  private func commit(push: Bool) {
    struct Made: Decodable { let commit: String; let branch: String? }
    guard let before = info else { return }
    run("Committing…") { [self] in
      var action = request("commit")
      action["message"] = message.text
      let made = try await model.request(Made.self, action)
      message.text = ""
      saveMessage()
      result = "Committed \(made.commit.prefix(7))" + (made.branch.map { " to \($0)" } ?? "")
      if push {
        navigationItem.subtitle = "Pushing…"
        try await loadGit()
        guard let after = info, after.path == before.path, after.branch == before.branch,
              after.destination == before.destination, after.repository == before.repository, after.push else {
          result = (result ?? "") + ". The checkout changed. Check it before pushing."
          return
        }
        try await send(after)
      }
    }
  }

  private func send(_ info: GitCheckout) async throws {
    struct Sent: Decodable { let branch, remote: String }
    let sent = try await model.request(Sent.self, ["type": "git.push", "threadId": threadId,
      "key": info.key, "destination": info.destination ?? ""])
    undo = nil
    result = "Pushed \(sent.branch) to \(sent.remote)"
  }

  private func undoCommit(_ hash: String, _ text: String) {
    run("Undoing…") { [self] in
      var action = request("undo")
      action["commit"] = hash
      _ = try await model.request(action)
      undo = nil
      if message.text.isEmpty { message.text = text; saveMessage() }
      result = "Commit undone. Its changes are here again."
    }
  }
}
