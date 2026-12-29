import UIKit

final class Checkpoints: UITableViewController {
  private struct Point: Decodable {
    let id: Int
    let label: String
    let createdAt: Double
    var name: String { label.isEmpty ? "Before this turn" : "Before “\(label)”" }
    var time: String { Date(timeIntervalSince1970: createdAt / 1000).appTime }
  }
  private struct Points: Decodable { let checkpoints: [Point]; let canUndo: Bool }
  private struct Since: Decodable { let files: [String]; let version: String }
  private let id: String
  private var points = [Point]()
  private var busy = false

  init(threadId: String) {
    id = threadId
    super.init(style: .plain)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Restore Chat"
    navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak self] _ in
      self?.dismiss(animated: true)
    })
    tableView.register(UITableViewCell.self, forCellReuseIdentifier: "point")
    tableView.separatorStyle = .none
    contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading()
    request(["type": "changes.checkpoints"])
  }

  override func updateProperties() {
    super.updateProperties()
    let enabled = !busy && ChangeUI.live(id)
    tableView.allowsSelection = enabled
    navigationItem.rightBarButtonItem?.isEnabled = enabled
  }

  private func request(_ fields: [String: Any]) {
    guard !busy else { return }
    guard ChangeUI.live(id) else {
      if let method = fields["type"] as? String, method == "changes.restore" || method == "changes.undoRestore" {
        showProblem("Nothing was sent. Reconnect and try again.")
      }
      return
    }
    busy = true
    navigationItem.rightBarButtonItem?.isEnabled = false
    tableView.allowsSelection = false
    navigationController?.isModalInPresentation = true
    navigationItem.leftBarButtonItem?.isEnabled = false
    Task {
      defer {
        busy = false
        setNeedsUpdateProperties()
        navigationItem.leftBarButtonItem?.isEnabled = true
        navigationController?.isModalInPresentation = false
      }
      do {
        let model = AppModel.shared
        var action = fields
        action["threadId"] = id
        if let pointId = fields["checkpointId"] as? Int, fields["type"] as? String == "changes.since",
          let point = points.first(where: { $0.id == pointId }) {
          let data = try await model.request(action)
          let since = try await Task.detached { try JSONDecoder().decode(Since.self, from: data) }.value
          guard ChangeUI.live(id) else { return }
          let detail = since.files.isEmpty ? "No files are marked for restore. Your files will stay as they are."
            : "These files go back to how they were:\n" + since.files.joined(separator: "\n")
          confirmChange(fields["stale"] as? Bool == true ? "The files changed. Restore this version?" : "Restore to this point?",
            "\(point.name)\n\(point.time)\nWhat came after it leaves the chat. \(detail)\n\nYou can undo it afterwards.", "Restore") { [weak self] in
            self?.request(["type": "changes.restore", "checkpointId": point.id, "files": since.files, "version": since.version])
          }
          return
        }
        if fields["type"] as? String != "changes.checkpoints" { _ = try await model.request(action) }
        let data = try await model.request(["type": "changes.checkpoints", "threadId": id])
        let result = try await Task.detached { try JSONDecoder().decode(Points.self, from: data) }.value
        points = result.checkpoints.sorted { $0.createdAt > $1.createdAt }
        navigationItem.rightBarButtonItem = result.canUndo ? UIBarButtonItem(title: "Undo Restore", primaryAction:
          UIAction { [weak self] _ in
            self?.confirmChange("Undo Restore?", "Put the files and conversation back as they were before the restore.", "Undo") {
              self?.request(["type": "changes.undoRestore"])
            }
          }) : nil
        var empty = UIContentUnavailableConfiguration.empty()
        empty.text = "No Restore Points"
        contentUnavailableConfiguration = points.isEmpty ? empty : nil
        tableView.reloadData()
      } catch {
        contentUnavailableConfiguration = nil
        if fields["type"] as? String == "changes.restore", let point = fields["checkpointId"] as? Int,
          error.localizedDescription.contains("The files changed.") {
          Task { @MainActor in
            self.request(["type": "changes.since", "checkpointId": point, "stale": true])
          }
        } else {
          showProblem(error.localizedDescription)
        }
      }
    }
  }

  override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { points.count }
  override func tableView(_ tableView: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell {
    let cell = tableView.dequeueReusableCell(withIdentifier: "point", for: path)
    let point = points[path.row]
    var config = UIListContentConfiguration.subtitleCell()
    config.text = point.name
    config.textProperties.numberOfLines = 0
    config.textProperties.font = .app(.body, traits: traitCollection)
    config.secondaryText = point.time
    config.secondaryTextProperties.color = .secondaryLabel
    cell.contentConfiguration = config
    cell.accessibilityTraits = .button
    return cell
  }
  override func tableView(_ tableView: UITableView, didSelectRowAt path: IndexPath) {
    tableView.deselectRow(at: path, animated: true)
    request(["type": "changes.since", "checkpointId": points[path.row].id])
  }
}
