import UIKit

final class RunGroups: WorkPage {
  struct Destination: Decodable {
    let folder: String
    let branch: String?
  }
  struct Run: Decodable {
    let id: String?
    let title, detail: String
    let busy, canKeep, canRemove: Bool
    let files: [String]
  }
  struct Group: Decodable {
    let id, prompt, warning, note: String
    let target: Destination?
    let runs: [Run]
  }
  struct State: Decodable {
    let enabled: Bool
    let groups: [Group]
  }
  var threadId = ""
  var path = ""
  var state: State?
  var openRun: String?
  override var poll: Bool { state?.groups.contains { $0.runs.contains(where: \.busy) } == true }
  override func read() async throws {
    title = "Parallel Runs"
    state = try await fetch(State.self, "runs", ["projectPath": path])
  }
  override func content() -> [Section] {
    guard let state, state.enabled else {
      return [Section(id: "off", rows: [noteRow("off", "Parallel runs are off on this computer.")])]
    }
    var blocks = [
      Section(
        id: "new",
        rows: [
          buttonRow("new", "New Parallel Runs") { [weak self] in
            guard let self else { return }
            let page = NewRuns()
            page.threadId = threadId
            page.path = path
            push(page)
          }
        ])
    ]
    if state.groups.isEmpty {
      blocks[0].rows.append(noteRow("about", "Give several agents the same prompt and compare their work on separate branches."))
    }
    for group in state.groups {
      var rows = [line("prompt:" + group.id, group.prompt, group.note)]
      if group.runs.contains(where: \.busy) {
        rows.append(
          buttonRow("stop:" + group.id, "Stop All", destructive: true) { [weak self] in
            self?.confirm(
              "Stop all runs?", "Interrupt the running chats in this group.", "Stop All"
            ) { [weak self] in self?.send("stopRuns", ["groupId": group.id]) }
          })
      }
      for (i, run) in group.runs.enumerated() {
        let key = "\(i):" + group.id
        guard let id = run.id else {
          rows.append(line("run:" + key, run.title, run.detail))
          continue
        }
        rows.append(
          line("run:" + key, run.title, run.detail) { [weak self] in
            self?.openRun = self?.openRun == key ? nil : key
            self?.reload()
          })
        if openRun != key { continue }
        if !run.files.isEmpty {
          rows.append(noteRow("files:" + key, run.files.joined(separator: "\n")))
        }
        rows.append(
          buttonRow("open:" + key, "Open Chat") { [weak self] in
            self?.dismiss(animated: true) { SystemEntry(id: id).open() }
          })
        if run.canKeep, let target = group.target {
          rows.append(
            buttonRow("keep:" + key, "Keep") { [weak self] in
              self?.confirm("Keep this run?", group.warning, "Keep") { [weak self] in
                var data: Input = ["groupId": group.id, "threadId": id, "folder": target.folder]
                data["branch"] = target.branch
                self?.send("keep", data)
              }
            })
        }
        if run.canRemove {
          rows.append(
            buttonRow("remove:" + key, "Remove Checkout", destructive: true) { [weak self] in
              self?.confirm(
                "Remove this checkout?",
                "Its chat closes. Uncommitted work is saved on its branch. Files Git ignores aren’t kept.",
                "Remove Checkout"
              ) { [weak self] in
                self?.send("removeCheckout", ["groupId": group.id, "threadId": id])
              }
            })
        }
      }
      blocks.append(Section(id: "group:" + group.id, rows: rows))
    }
    return blocks
  }
}

private final class NewRuns: WorkPage {
  var threadId = "", path = "", approval = "ask"
  var runs = ["", ""]
  let prompt = UITextView()

  override func viewDidLoad() {
    super.viewDidLoad()
    collectionView.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      collectionView.topAnchor.constraint(equalTo: view.topAnchor),
      collectionView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      collectionView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      collectionView.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
    ])
  }

  override func read() async throws {
    title = "New Parallel Runs"
    options = try await fetch([WorkChoice].self, "options")
  }
  override func content() -> [Section] {
    var rows = runs.enumerated().map { i, id in
      choiceRow("run\(i)", "Run \(i+1)", id, "") { [weak self] in self?.runs[i] = $0 }
    }
    if runs.count < 8 {
      rows.append(
        buttonRow("add", "Add Run") { [weak self] in
          self?.runs.append("")
          self?.reload()
        })
    }
    if runs.count > 1 {
      rows.append(
        buttonRow("remove", "Remove Last Run") { [weak self] in
          self?.runs.removeLast()
          self?.reload()
        })
    }
    rows.append(accessRow(approval, ids: runs) { [weak self] in self?.approval = $0 })
    return [
      Section(
        id: "prompt", header: "Prompt", footer: path,
        rows: [field("prompt", "Prompt", prompt, height: 144)]),
      Section(
        id: "runs", header: "Agents",
        footer:
          "Each run starts a chat in a separate checkout on its own branch. Each uses your account’s allowance.",
        rows: rows),
      Section(
        id: "start",
        rows: [
          buttonRow("start", "Start Runs") { [weak self] in
            guard let self else { return }
            withAccess(approval) { [weak self] allow in
              guard let self else { return }
              send(
                "startRuns",
                [
                  "threadId": threadId, "projectPath": path, "prompt": prompt.text ?? "",
                  "approval": approval, "confirmFullAccess": allow,
                  "runs": runs.map { ["choice": $0] },
                ], back: true)
            }
          }
        ]),
    ]
  }
}
