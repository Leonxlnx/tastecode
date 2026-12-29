import UIKit

final class BranchPicker: GitForm {
  private let threadId: String
  private var info: GitCheckout?

  init(threadId: String) {
    self.threadId = threadId
    super.init(nibName: nil, bundle: nil)
    title = "Branch"
  }
  required init?(coder: NSCoder) { fatalError() }

  override func loadGit() async throws {
    info = try await model.request(GitCheckout.self, ["type": "git.branches", "threadId": threadId])
  }

  override func gitSections() -> [Section] {
    guard let info else { return [] }
    let count = info.files?.count ?? 0
    var rows = [line("current", info.branchLabel, checkoutName(info.path))]
    if count > 0 {
      rows.append(noteRow("changed", "\(count) \(count == 1 ? "file has" : "files have") uncommitted changes."))
    }
    if info.working {
      rows.append(noteRow("wait", "Wait until the chat finishes its turn."))
      return [Section(id: "checkout", rows: rows)]
    }
    rows.append(buttonRow("new", "New Branch…") { [weak self] in self?.newBranch() })
    let branches = (info.branches ?? []).filter { $0 != info.branch }.enumerated().map { index, name in
      buttonRow("branch\(index)", name) { [weak self] in
        if count == 0 { self?.change(name, create: false) }
        else {
          self?.confirm("Switch Branch", "Switch \(info.path) to \(name)? Your uncommitted changes come along. Git will stop if it would overwrite them.") {
            self?.change(name, create: false)
          }
        }
      }
    }
    var sections = [Section(id: "checkout", header: "Current branch", rows: rows)]
    if !branches.isEmpty { sections.append(Section(id: "branches", header: "Switch to", rows: branches)) }
    return sections
  }

  private func newBranch() {
    let alert = UIAlertController(title: "New Branch", message: "Your changes come along.", preferredStyle: .alert)
    alert.addTextField {
      $0.placeholder = "Branch name"
      $0.autocapitalizationType = .none
      $0.autocorrectionType = .no
      $0.smartDashesType = .no
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Create", style: .default) { [weak self, weak alert] _ in
      guard let name = alert?.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines) else { return }
      self?.change(name, create: true)
    })
    present(alert, animated: true)
  }

  private func change(_ branch: String, create: Bool) {
    run(create ? "Creating…" : "Switching…") { [self] in
      _ = try await model.request(["type": "git.branch", "threadId": threadId, "version": info?.version ?? "",
                                   "create": create, "branch": branch])
      result = create ? "Started \(branch). Your changes came along." : "Switched to \(branch)."
    }
  }
}
