import UIKit

private struct RequestDetail: Decodable {
  struct Note: Decodable { let author, text: String; let path: String? }
  struct State: Decodable { let name, state: String }
  struct Choice: Decodable { let id, title: String }
  struct LocalCheckout: Decodable {
    let path, branch, headOid, version: String
    let changes: Int
  }
  let localCheckout: LocalCheckout?
  let item: GitRequestItem
  let body, head, base: String
  let status: String?
  let changedFiles: Int
  let checks, reviewers: [State]
  let comments: [Note]
  let choices: [Choice]
  let deletesBranch, incomplete: Bool

  func request(_ verb: String) -> [String: Any] {
    var fields = item.target.fields
    fields["type"] = "git." + verb
    fields["head"] = head
    fields["base"] = base
    fields["baseName"] = item.baseName
    return fields
  }
}

final class PullRequestScreen: GitForm {
  private var threadId: String?
  private var target: GitTarget?
  private var creating = false
  private var checkout: GitCheckout?
  private var detail: RequestDetail?
  private lazy var subject = editor("Title", height: 66)
  private lazy var body = editor("What it changes and why", height: 168)
  private lazy var comment = editor("Comment")
  private let draft = UISwitch()
  private var reviewers: [String]?

  init(threadId: String, create: Bool = false) {
    self.threadId = threadId
    creating = create
    super.init(nibName: nil, bundle: nil)
    title = "Pull Request"
  }

  init(target: GitTarget) {
    self.target = target
    super.init(nibName: nil, bundle: nil)
    title = "Pull Request #\(target.number)"
  }
  required init?(coder: NSCoder) { fatalError() }

  override func loadGit() async throws {
    if target == nil, let threadId {
      let repo = try await model.request(GitCheckout.self, ["type": "git.checkout", "threadId": threadId])
      if checkout?.branch != repo.branch || checkout?.create == nil {
        subject.text = repo.title
        body.text = repo.body
      }
      checkout = repo
      if !creating || repo.create == nil { target = repo.pullRequest }
    }
    guard let target else { return }
    title = "Pull Request #\(target.number)"
    var request = target.fields
    request["type"] = "git.detail"
    let data = try await model.request(request)
    detail = try await Task.detached { try JSONDecoder().decode(RequestDetail.self, from: data) }.value
    reviewers = nil
  }

  private func createSections(_ repo: GitCheckout, _ threadId: String) -> [Section] {
    var rows = [line("branch", repo.branch ?? "Not on a branch", checkoutName(repo.path))]
    guard let base = repo.create, let branch = repo.branch else {
      rows.append(noteRow("why", repo.notice ?? (repo.push ? "Push the branch first." : "Start a new branch to open a pull request.")))
      rows.append(buttonRow("next", repo.push ? "Commit and Push…" : "Branch…") { [weak self] in
        if repo.push { self?.presentSheet(CommitScreen(threadId: threadId)) }
        else { self?.push(BranchPicker(threadId: threadId)) }
      })
      rows.append(buttonRow("all", "All Pull Requests") { [weak self] in self?.push(PullRequests()) })
      return [Section(id: "checkout", rows: rows)]
    }
    let route = "\(branch) into \(base.name)"
    return [
      Section(id: "checkout", rows: rows + [noteRow("into", route)]),
      Section(id: "subject", header: "Title", rows: [fieldRow("title", subject)]),
      Section(id: "body", header: "What it changes and why", rows: [
        fieldRow("description", body), toggleRow("draft", "As a Draft", toggle: draft),
        buttonRow("create", "Create Pull Request") { [weak self] in
          self?.confirm("Create Pull Request", route) { self?.create(threadId, repo.key) }
        },
      ]),
    ]
  }

  private func create(_ threadId: String, _ key: String) {
    run("Creating…") { [self] in
      let made = try await model.request(GitTarget.self, ["type": "git.create", "threadId": threadId,
        "key": key, "title": subject.text ?? "", "body": body.text ?? "", "draft": draft.isOn])
      target = made
      result = "Opened pull request #\(made.number)"
    }
  }

  override func gitSections() -> [Section] {
    guard let d = detail else {
      if let checkout, let threadId { return createSections(checkout, threadId) }
      return []
    }
    let item = d.item
    var top = [line("title", item.title, "\(item.state) · \(item.target.name) · \(item.author)"),
               line("route", "\(item.branch) into \(item.baseName)", String(d.head.prefix(7)))]
    if let status = d.status { top.append(noteRow("status", status)) }
    if let local = d.localCheckout {
      top.append(buttonRow("checkoutPull", "Check Out Pull Request…") { [weak self] in
        self?.confirmCheckout(d, local)
      })
    }
    if let threadId, checkout?.create != nil, !item.open {
      top.append(buttonRow("createNew", "Create Pull Request") { [weak self] in
        self?.push(PullRequestScreen(threadId: threadId, create: true))
      })
    }
    top.append(line("files", "Files", "\(d.changedFiles) changed") { [weak self] in self?.push(RequestFiles(d)) })
    top.append(line("commits", "Commits", "View on GitHub") {
      if let url = URL(string: "https://github.com/\(item.repository)/pull/\(item.number)/commits") {
        UIApplication.shared.open(url)
      }
    })
    var sections = [Section(id: "summary", rows: top)]
    let actions = d.choices.filter { $0.id != "comment" && $0.id != "reviewers" }.map { choice in
      buttonRow("action-" + choice.id, choice.title, destructive: choice.id == "close") { [weak self] in
        self?.ask(choice, d)
      }
    }
    if !actions.isEmpty { sections.append(Section(id: "actions", rows: actions)) }
    let checks = d.checks.enumerated().map { i, c in line("check\(i)", c.name, c.state.capitalized) }
    sections.append(Section(id: "checks", header: "Checks", rows: checks.isEmpty ? [noteRow("none", "No checks.")] : checks))
    var people = d.reviewers.enumerated().map { i, r in line("person\(i)", r.name, r.state.capitalized) }
    if d.choices.contains(where: { $0.id == "reviewers" }) {
      people.append(buttonRow("manage", reviewers == nil ? "Change Reviewers…" : "Done") { [weak self] in
        self?.toggleReviewers(d)
      })
      if let reviewers {
        let requested = Set(d.reviewers.filter { $0.state == "requested" }.map(\.name))
        let names = requested.union(reviewers).subtracting([item.author]).sorted()
        for (i, name) in names.enumerated() {
          let remove = requested.contains(name)
          people.append(line("reviewer\(i)", name, checked: remove) { [weak self] in
            self?.confirm(remove ? "Remove Reviewer" : "Request Review", "\(name) · \(item.target.name)") {
              self?.act("reviewers", d, text: name, remove: remove)
            }
          })
        }
        if names.isEmpty { people.append(noteRow("emptyReviewers", "No reviewers available.")) }
      }
    }
    if people.isEmpty { people.append(noteRow("noPeople", "No reviewers.")) }
    sections.append(Section(id: "reviewers", header: "Reviewers", rows: people))
    sections.append(Section(id: "body", header: "Description", rows: [line("body", d.body.isEmpty ? "No description." : d.body)]))
    var comments = d.comments.enumerated().map { i, c in
      line("comment\(i)", [c.author, c.path].compactMap { $0 }.joined(separator: " · "), c.text)
    }
    if d.incomplete { comments.append(noteRow("missing", "Some review comments are unavailable.")) }
    if d.choices.contains(where: { $0.id == "comment" }) {
      comments.append(fieldRow("draftComment", comment))
      comments.append(buttonRow("post", "Post Comment") { [weak self] in
        self?.confirm("Post Comment", item.target.name) {
          self?.act("comment", d, text: self?.comment.text ?? "")
        }
      })
    }
    sections.append(Section(id: "comments", header: "Comments", rows: comments))
    return sections
  }

  private func confirmCheckout(_ detail: RequestDetail, _ local: RequestDetail.LocalCheckout, expanded: Bool = false) {
    let name = local.path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? local.path
    let title = "Switch \(name) from \(local.branch) to \(detail.item.branch)?"
    var message = local.changes == 0 ? "No local changes."
      : "Local changes in \(local.changes) \(local.changes == 1 ? "file" : "files") may carry over."
    if expanded {
      message += "\n\n\(local.path)\n\(local.branch) (\(local.headOid.prefix(7))) → \(detail.item.branch) (\(detail.head.prefix(7)))"
    }
    let alert = UIAlertController(title: title, message: message, preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "Switch", style: .default) { [weak self] _ in self?.checkOut(detail, local) })
    if !expanded {
      alert.addAction(UIAlertAction(title: "Details", style: .default) { [weak self] _ in
        self?.confirmCheckout(detail, local, expanded: true)
      })
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    present(alert, animated: true)
  }

  private func checkOut(_ d: RequestDetail, _ local: RequestDetail.LocalCheckout) {
    struct Answer: Decodable { let branch: String }
    run("Checking out…") { [self] in
      var request = d.request("checkoutPull")
      request["path"] = local.path
      request["branch"] = local.branch
      request["headOid"] = local.headOid
      request["version"] = local.version
      let answer = try await model.request(Answer.self, request)
      result = "Checked out \(answer.branch)"
    }
  }

  private func toggleReviewers(_ d: RequestDetail) {
    if reviewers != nil { reviewers = nil; reload(); return }
    run("Loading reviewers…", refresh: false) { [self] in
      reviewers = try await model.request([String].self, d.request("reviewers"))
    }
  }

  private func ask(_ choice: RequestDetail.Choice, _ d: RequestDetail) {
    let item = d.item
    var text = "\(item.target.name)\n\(item.branch) into \(item.baseName)"
    if choice.id == "update" { text = "\(item.target.name)\n\(item.baseName) into \(item.branch)" }
    if choice.title.contains("Merge") && choice.id != "disable" && d.deletesBranch {
      text += "\nIts branch is deleted afterwards."
    }
    confirm(choice.title, text, destructive: choice.id == "close") { [weak self] in self?.act(choice.id, d) }
  }

  private func act(_ id: String, _ d: RequestDetail, text: String = "", remove: Bool = false) {
    struct Answer: Decodable { let message: String }
    run("Updating…") { [self] in
      var request = d.request("action")
      request["choice"] = id
      request["text"] = text
      request["remove"] = remove
      let answer = try await model.request(Answer.self, request)
      result = answer.message
      if id == "comment" { comment.text = "" }
    }
  }
}

private final class RequestFiles: GitForm {
  private struct Page: Decodable {
    struct Entry: Decodable {
      let path, status: String
      let previousPath: String?
      let added, removed: Int
      let hunks: [DiffHunk]
    }
    let files: [Entry]
    let more: Bool
  }
  private let detail: RequestDetail
  private var files = [Page.Entry]()
  private var page = 0
  private var more = false

  init(_ detail: RequestDetail) {
    self.detail = detail
    super.init(nibName: nil, bundle: nil)
    title = "Files"
  }
  required init?(coder: NSCoder) { fatalError() }

  override func loadGit() async throws {
    if page == 0 { try await read(1) }
  }

  override func viewDidLoad() {
    super.viewDidLoad()
    navigationItem.rightBarButtonItem = nil
  }

  private func read(_ number: Int) async throws {
    var request = detail.request("files")
    request["page"] = number
    let data = try await model.request(request)
    let answer = try await Task.detached { try JSONDecoder().decode(Page.self, from: data) }.value
    files += answer.files
    more = answer.more
    page = number
  }

  override func gitSections() -> [Section] {
    var rows = files.enumerated().map { i, file in
      let status = file.previousPath.map { "From \($0)" } ?? file.status.capitalized
      let counts = "\(status) · +\(file.added) −\(file.removed)"
      if file.hunks.isEmpty { return line("file\(i)", file.path, counts + " · No patch available") }
      return line("file\(i)", file.path, counts) { [weak self] in
        guard let self else { return }
        let diff = DiffFile(path: file.path, previousPath: file.previousPath, status: file.status, binary: false, hunks: file.hunks)
        let head = detail.head
        run("Opening…", refresh: false) { [self] in
          let review = await Task.detached { ReviewFile(diff, thread: head, version: head) }.value
          self.push(RequestPatch(review))
        }
      }
    }
    if more {
      rows.append(buttonRow("more", "Load More") { [weak self] in
        guard let self else { return }
        run("Loading…", refresh: false) { [self] in try await self.read(self.page + 1) }
      })
    }
    if rows.isEmpty { rows.append(noteRow("empty", "No changed files.")) }
    return [Section(id: "files", rows: rows)]
  }
}

/// GitHub patches are read-only. Reuse the review cells without checkout actions or chat notes.
private final class RequestPatch: UITableViewController {
  private let file: ReviewFile
  private let cache = NSCache<NSString, DiffHighlighter.Marks>()
  private var font: UIFont { UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .monospacedSystemFont(ofSize: 13, weight: .regular)) }
  private var inset: CGFloat { ceil(font.pointSize * 3.6) }

  init(_ file: ReviewFile) {
    self.file = file
    super.init(style: .plain)
    title = file.path
  }
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    tableView.register(ReviewLineCell.self, forCellReuseIdentifier: "line")
    tableView.separatorStyle = .none
    tableView.allowsSelection = true
    registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (page: RequestPatch, _: UITraitCollection) in
      page.tableView.reloadData()
    }
  }

  override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { file.lines.count }

  override func tableView(_ tableView: UITableView, heightForRowAt path: IndexPath) -> CGFloat {
    ReviewLayout.height(ReviewLayout.preview(file.lines[path.row].text), font: font,
      width: max(1, tableView.bounds.width - inset - 10), indent: font.pointSize, lineHeight: ceil(font.lineHeight))
  }

  override func tableView(_ tableView: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell {
    let cell = tableView.dequeueReusableCell(withIdentifier: "line", for: path) as! ReviewLineCell
    cell.display(file, index: path.row, font: font, inset: inset, wrap: true, cache: cache)
    cell.accessibilityHint = "Tap to copy the full line."
    return cell
  }

  override func tableView(_ tableView: UITableView, didSelectRowAt path: IndexPath) {
    tableView.deselectRow(at: path, animated: true)
    UIPasteboard.general.string = file.lines[path.row].text
    UIAccessibility.post(notification: .announcement, argument: "Copied")
  }
}
