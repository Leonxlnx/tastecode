import UIKit

final class BackgroundWork: WorkPage {
  struct Entry: Decodable {
    let id, title, detail: String
    let running: Bool?
  }
  struct State: Decodable {
    let tasks, turns, checks: [Entry]
    let until: WorkLine?
  }
  var threadId = ""
  var insert: ((String) -> Void)?
  var state: State?
  override var poll: Bool { true }
  override func read() async throws {
    title = "Background Tasks"
    state = try await fetch(State.self, "work", ["threadId": threadId])
    options = try await fetch([WorkChoice].self, "options").filter { $0.check }
  }
  override func content() -> [Section] {
    guard let state else { return [] }
    let id = threadId
    var rows: [Row] = []
    for (i, t) in state.tasks.enumerated() {
      rows.append(line("task\(i)", t.title, t.detail))
      rows.append(
        buttonRow("stop\(i)", "Stop", destructive: true) { [weak self] in
          self?.send("stopTask", ["threadId": id, "taskId": t.id])
        })
    }
    if rows.isEmpty { rows.append(noteRow("none", "Nothing running.")) }
    var blocks = [Section(id: "tasks", header: "Commands and servers", rows: rows)]
    if let until = state.until {
      blocks.append(
        Section(
          id: "until", header: "Until this passes",
          rows: [
            line("command", until.title, until.detail),
            buttonRow("stopUntil", "Stop", destructive: true) { [weak self] in
              self?.send("stopUntil", ["threadId": id])
            },
          ]))
    } else {
      blocks.append(
        Section(
          id: "until",
          rows: [buttonRow("until", "Work Until a Command Passes") { [weak self] in self?.until() }]
        ))
    }
    if !options.isEmpty && !state.turns.isEmpty {
      blocks.append(
        Section(
          id: "turns", header: "Have the changes checked",
          footer: "The agent reads the changes. Your chat gets the result only if you send it.",
          rows: state.turns.map { turn in
            line("turn:" + turn.id, turn.title, turn.detail) { [weak self] in
              guard let self else { return }
              choose("Who Checks the Changes", options.map { ($0.id, $0.label) }, "") {
                [weak self] choice in
                self?.send("check", ["threadId": id, "turnId": turn.id, "choice": choice])
              }
            }
          }))
    }
    for check in state.checks {
      var result = [line("check:" + check.id, check.title, check.detail)]
      if check.running == true {
        result.append(
          buttonRow("stop:" + check.id, "Stop", destructive: true) { [weak self] in
            self?.send("stopCheck", ["threadId": id, "itemId": check.id])
          })
      } else if let insert, !check.detail.isEmpty {
        result.append(
          buttonRow("use:" + check.id, "Use in Chat") { [weak self] in
            self?.dismiss(animated: true) { insert(check.detail) }
          })
      }
      blocks.append(Section(id: "result:" + check.id, header: "Check", rows: result))
    }
    return blocks
  }
  private func until() {
    let alert = UIAlertController(
      title: "Until This Passes",
      message:
        "Run this command on your computer after each round. The agent keeps working until it passes or reaches the round limit.",
      preferredStyle: .alert)
    alert.addTextField { field in
      field.placeholder = "Command"
      field.autocapitalizationType = .none
      field.autocorrectionType = .no
      field.smartQuotesType = .no
      field.smartDashesType = .no
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(
      UIAlertAction(title: "Start", style: .default) { [weak self, weak alert] _ in
        guard let self, let text = alert?.textFields?.first?.text else { return }
        send("until", ["threadId": threadId, "command": text])
      })
    present(alert, animated: true)
  }
}
