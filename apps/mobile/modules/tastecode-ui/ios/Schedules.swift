import UIKit

struct ScheduleItem: Decodable {
  var id: String?
  var name = "", prompt = "", projectPath = "", approval = "ask"
  var choice = "", modelLabel = "", kind = "daily", detail = ""
  var time: String? = "09:00"
  var date: String?
  var days: [Int]? = [1, 2, 3, 4, 5]
  var state, summary, status: String?
  var paused = false
  var steps: [Step] = []
  struct Step: Decodable {
    var index: Int?
    var name = "", prompt = "", choice = ""
    var modelLabel: String?
    var ask = false
  }
}

final class Schedules: LiveSettings {
  private var list: [ScheduleItem] = []
  private var expanded: String?
  override func viewDidLoad() {
    super.viewDidLoad()
    addButton("New Schedule") { [weak self] in self?.edit(ScheduleItem()) }
  }
  override func read() async throws {
    title = "Schedules"
    list = try await fetch([ScheduleItem].self, "schedules")
  }
  private func edit(_ item: ScheduleItem) {
    let editor = ScheduleEditor()
    editor.item = item
    push(editor)
  }
  override func content() -> [Section] {
    if list.isEmpty {
      return [Section(id: "empty", rows: [noteRow("empty", "Tap + to start a chat at a set time.")])]
    }
    var blocks: [Section] = []
    for item in list {
      guard let id = item.id else { continue }
      let input = ["id": id]
      var rows = [
        line("schedule:" + id, item.name, [item.summary ?? item.modelLabel, item.status].compactMap { $0 }.joined(separator: " · ")) { [weak self] in
          self?.expanded = self?.expanded == id ? nil : id
          self?.reload()
        }
      ]
      if expanded == id {
        rows.append(noteRow("runs:" + id, item.detail))
        rows.append(line("prompt:" + id, item.projectPath, item.prompt))
        for (index, step) in item.steps.enumerated() {
          rows.append(
            line("step\(index):" + id, step.name + (step.ask ? " (asks first)" : ""),
              [step.modelLabel, step.prompt].compactMap { $0 }.joined(separator: "\n")))
        }
        if item.kind == "webhook" { rows.append(noteRow("web:" + id, ScheduleEditor.address)) }
        if let state = item.state {
          if state != "running" {
            rows.append(
              buttonRow("go:" + id, state == "asking" ? "Go On" : "Try Again") { [weak self] in
                self?.send("continue", input)
              })
          }
          rows.append(
            buttonRow("end:" + id, "End Run", destructive: true) { [weak self] in
              self?.confirm("End run?", "The remaining steps will not run.", "End Run") {
                [weak self] in self?.send("end", input)
              }
            })
        } else {
          rows.append(buttonRow("run:" + id, "Run Now") { [weak self] in self?.send("run", input) })
        }
        rows.append(
          buttonRow("pause:" + id, item.paused ? "Resume" : "Pause") { [weak self] in
            self?.send("pause", ["id": id, "paused": !item.paused])
          })
        rows.append(buttonRow("edit:" + id, "Edit") { [weak self] in self?.edit(item) })
        rows.append(
          buttonRow("remove:" + id, "Remove", destructive: true) { [weak self] in
            self?.confirm("Remove \(item.name)?", "The chats it started stay.", "Remove") {
              [weak self] in self?.send("removeSchedule", input)
            }
          })
      }
      blocks.append(Section(id: "item:" + id, rows: rows))
    }
    return blocks
  }
}
