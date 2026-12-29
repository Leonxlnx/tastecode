import UIKit

@MainActor enum ChatLife {
  private struct Work: Decodable { let risk: String }
  private struct Folder: Decodable { let path: String }
  private struct Sidebar: Decodable { let mode: String; let autoSettleDays: Int? }
  private struct Continued: Decodable {
    struct Changes: Decodable { let carried: Bool; let keptIn: String? }
    let threadId: String
    let earlierChanges: Changes?
  }
  private static let model = AppModel.shared
  private static var pending = Set<String>()

  private static func run(_ host: UIViewController, key: String, _ operation: @escaping () async throws -> Void) {
    guard ChangeUI.listLive, pending.insert(key).inserted else { return }
    Task {
      defer { pending.remove(key) }
      do { try await operation() }
      catch { host.showProblem(error.localizedDescription) }
    }
  }

  static func tools(_ host: UIViewController, threadId: String) -> UIMenu {
    UIMenu(title: "Chat Tools", image: Tabler.image("tool"), children: [
      UIAction(title: "Subagents", image: Tabler.image("users")) { [weak host] _ in
        host?.presentSheet(SubagentsScreen(threadId: threadId, subagentId: nil))
      },
      UIAction(title: "Side Chat", image: Tabler.image("message-circle")) { [weak host] _ in
        guard let host, ChangeUI.live(threadId) else { return }
        run(host, key: threadId) {
          let started = try await model.request(StartedChat.self, ["type": "changes.side", "threadId": threadId])
          let sheet = UINavigationController(rootViewController: SideChat(threadId: started.threadId))
          sheet.isModalInPresentation = true
          host.presentSheet(sheet)
        }
      },
      UIAction(title: "Restore Chat…", image: Tabler.image("restore")) { [weak host] _ in
        host?.presentSheet(UINavigationController(rootViewController: Checkpoints(threadId: threadId)))
      },
      carry(host, threadId: threadId),
    ])
  }

  private static func carry(_ host: UIViewController, threadId: String) -> UIMenu {
    let source = model.chats.chats.first { $0.id == threadId }
    let hints = projectHints(projects.map { (name: $0.name, path: $0.path) })
    let options = projects.filter { $0.path != source?.projectPath }.map { project in
      let title = project.name + (hints[project.path].map { " · \($0)" } ?? "")
      return UIAction(title: title, subtitle: project.path) { [weak host] _ in
        guard let host else { return }
        let alert = UIAlertController(title: "Continue in \(title)?",
          message: "A new chat will get this conversation as context. The earlier chat stays as it is. The new chat will ask before it makes changes.",
          preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Continue", style: .default) { _ in
          run(host, key: threadId) {
            let next = try await model.request(Continued.self, [
              "type": "changes.continue", "threadId": threadId, "path": project.path,
            ])
            let open = { AppNavigation.current?.open(.chat(next.threadId)) }
            guard let changes = next.earlierChanges else { open(); return }
            let info = changes.carried ? "The earlier changes were copied into the new checkout."
              : "The earlier changes could not be copied. They are still in \(changes.keptIn ?? "the earlier checkout")."
            let notice = UIAlertController(title: "Earlier Changes", message: info, preferredStyle: .alert)
            notice.addAction(UIAlertAction(title: "OK", style: .default) { _ in open() })
            host.present(notice, animated: true)
          }
        })
        host.present(alert, animated: true)
      }
    }
    return UIMenu(title: "Continue in Project", image: Tabler.image("folder-share"), children: options)
  }

  static func actions(_ host: UIViewController, chat: ChatView) -> [UIMenuElement] {
    guard ChangeUI.listLive else { return [] }
    let id = chat.id
    var items = [UIMenuElement]()
    if chat.wakeAt != nil {
      items.append(UIAction(title: "Wake Now", image: Tabler.image("sun")) { [weak host] _ in
        guard let host else { return }
        run(host, key: id) { _ = try await model.request(["type": "changes.wake", "threadId": id]) }
      })
    } else if !chat.archived {
      if !chat.pinned && !chat.state.isWorking && !chat.state.waitsForYou { items.append(snooze(host, id)) }
      let kept = model.area("changes.kept", as: [String].self)?.contains(id) == true
      items.append(UIAction(title: "Keep Active", image: Tabler.image("eye"), state: kept ? .on : .off) { [weak host] _ in
        guard let host else { return }
        run(host, key: id) {
          _ = try await model.request(["type": "changes.keep", "threadId": id, "keepActive": !kept])
        }
      })
    }
    items.append(carry(host, threadId: id))
    let delete = UIAction(title: "Delete Chat…", image: Tabler.image("trash"), attributes: .destructive) { [weak host] _ in
      guard let host else { return }
      run(host, key: id) {
        let work = try await model.request(Work.self, ["type": "changes.work", "threadId": id])
        guard ChangeUI.listLive else { return }
        var detail = "Its messages go from Syntax."
        switch work.risk {
        case "dirty": detail += " Its private checkout and all uncommitted changes in it will be deleted."
        case "unchecked": detail += " Its private checkout couldn’t be checked. It and any uncommitted changes in it will be deleted."
        case "clean": detail += " Its private checkout will be removed. It has no uncommitted changes."
        default: detail += " The files it changed stay as they are."
        }
        if chat.state.isWorking || chat.state.waitsForYou { detail += " The running chat will stop." }
        host.confirmChange("Delete “\(chat.title)”?", detail, "Delete") {
          run(host, key: id) {
            _ = try await model.request(["type": "changes.delete", "threadId": id, "risk": work.risk])
            if let nav = AppNavigation.current, (nav.topViewController as? ChatController)?.threadId == id {
              nav.backToList()
            }
          }
        }
      }
    }
    return [UIMenu(options: .displayInline, children: items), UIMenu(options: .displayInline, children: [delete])]
  }

  private static func snooze(_ host: UIViewController, _ id: String) -> UIMenu {
    let now = Date(), calendar = Calendar.current
    func morning(_ days: Int) -> Date {
      let day = calendar.date(byAdding: .day, value: days, to: now) ?? now
      return calendar.date(bySettingHour: 9, minute: 0, second: 0, of: day) ?? day
    }
    var choices: [(String, Date)] = []
    if calendar.component(.hour, from: now) < 5 { choices.append(("This Morning", morning(0))) }
    else {
      let later = now.addingTimeInterval(3 * 3600)
      let minutes = calendar.component(.minute, from: later)
      let seconds = calendar.component(.second, from: later)
      let rounded = later.addingTimeInterval(Double((1800 - (minutes * 60 + seconds) % 1800) % 1800))
      if calendar.isDate(now, inSameDayAs: rounded),
        calendar.component(.hour, from: rounded) * 60 + calendar.component(.minute, from: rounded) <= 1260 {
        choices.append(("Later Today", rounded))
      }
    }
    choices.append(("Tomorrow", morning(1)))
    let monday = (8 - calendar.component(.weekday, from: now)) % 7 + 1
    if monday > 1 { choices.append(("Next Week", morning(monday))) }
    func save(_ date: Date) {
      run(host, key: id) {
        _ = try await model.request(["type": "changes.snooze", "threadId": id, "wakeAt": Int(date.timeIntervalSince1970 * 1000)])
      }
    }
    var times = choices.map { title, date in
      let day = date > morning(1) ? date.formatted(.dateTime.weekday(.wide)) + " " : ""
      return UIAction(title: title, subtitle: day + date.appClock) { _ in save(date) }
    }
    times.append(UIAction(title: "Pick Date and Time…") { _ in
      let picker = UIDatePicker()
      picker.datePickerMode = .dateAndTime
      picker.minimumDate = Date().addingTimeInterval(60)
      picker.date = morning(1)
      picker.preferredDatePickerStyle = .wheels
      let page = UIViewController()
      page.title = "Snooze Until"
      page.view.addPinned(picker)
      page.navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .cancel, primaryAction: UIAction { [weak page] _ in
        page?.dismiss(animated: true)
      })
      page.navigationItem.rightBarButtonItem = UIBarButtonItem(title: "Snooze", primaryAction: UIAction { [weak page] _ in
        page?.dismiss(animated: true) { save(picker.date) }
      })
      host.presentSheet(UINavigationController(rootViewController: page), height: 330)
    })
    return UIMenu(title: "Snooze", image: Tabler.image("zzz"), children: times)
  }

  static var projects: [ProjectView] {
    let folders = Set(model.area("changes.folders", as: [String].self) ?? [])
    return model.chats.projects.filter { !folders.contains($0.path) }
  }

  static func projectActions(_ host: UIViewController, path: String) -> [UIMenuElement] {
    guard ChangeUI.listLive, let project = projects.first(where: { $0.path == path }) else { return [] }
    return [
      UIAction(title: "Rename Project…", image: Tabler.image("pencil")) { _ in
        let alert = UIAlertController(title: "Rename Project", message: path, preferredStyle: .alert)
        alert.addTextField { $0.text = project.name }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        alert.addAction(UIAlertAction(title: "Rename", style: .default) { [weak alert] _ in
          guard let name = alert?.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty else { return }
          run(host, key: path) { _ = try await model.request(["type": "changes.rename", "path": path, "name": name]) }
        })
        host.present(alert, animated: true)
      },
      UIAction(title: "Remove from Sidebar…", image: Tabler.image("folder-minus"), attributes: .destructive) { _ in
        let running = model.chats.chats.filter { $0.projectPath == path && ($0.state.isWorking || $0.state.waitsForYou) }.count
        let stops = running == 0 ? "" : "\n\(running) active \(running == 1 ? "chat" : "chats") will stop."
        host.confirmChange("Remove “\(project.name)”?", path + "\n\nNothing is deleted. Reopen the folder to see its chats again." + stops, "Remove") {
          run(host, key: path) { _ = try await model.request(["type": "changes.remove", "path": path]) }
        }
      },
    ]
  }

  static func extras(_ host: UIViewController) -> [UIMenuElement] {
    guard ChangeUI.listLive else { return [] }
    var items: [UIMenuElement] = [
      UIAction(title: "New Chat Without a Project", image: Tabler.image("folder-off")) { _ in
        run(host, key: "changes.folder") {
          let folder = try await model.request(Folder.self, ["type": "changes.folder"])
          AppNavigation.current?.open(.newChat(project: folder.path))
        }
      }
    ]
    if !projects.isEmpty {
      let hints = projectHints(projects.map { (name: $0.name, path: $0.path) })
      items.append(UIMenu(title: "Manage Projects", image: Tabler.image("folders"), children: projects.map { project in
        let title = project.name + (hints[project.path].map { " · \($0)" } ?? "")
        return UIMenu(title: title, children: projectActions(host, path: project.path))
      }))
    }
    if let settings = model.area("changes.mode", as: Sidebar.self) {
      let current = settings.mode == "inbox" ? settings.autoSettleDays ?? 0 : 0
      var choices = [(0, "Never"), (3, "After 3 Days"), (7, "After a Week"), (30, "After a Month")]
      if !choices.contains(where: { $0.0 == current }) { choices.append((current, "After \(current) Days")) }
      items.append(UIMenu(title: "Archive Quiet Chats", image: Tabler.image("archive"), children: choices.map { days, name in
        UIAction(title: name, state: current == days ? .on : .off) { _ in
          run(host, key: "changes.mode") { _ = try await model.request(["type": "changes.mode", "days": days]) }
        }
      }))
    }
    return items
  }
}
