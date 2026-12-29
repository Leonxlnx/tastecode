import UIKit

struct SharedPreferences: Decodable {
  let whileWorking, limitDisplay, notify: String?
  let bullets, thinking: Bool?
}

extension FormController {
  var workPreferences: SharedPreferences? {
    model.link?.phase == .open ? model.area("preferences", as: SharedPreferences.self) : nil
  }
}

/// A pending switch keeps the user's choice until the computer replies.
class LiveSettings: WorkPage {
  override func sections() -> [Section] {
    let sections = super.sections()
    let unavailable = ["loading", "failed", "offline"].contains(sections.first?.id ?? "")
    if let save = navigationItem.rightBarButtonItem, save.title == "Save" || save.accessibilityIdentifier == "settings.add" {
      let enabled = !unavailable && !busy
      if save.isEnabled != enabled { save.isEnabled = enabled }
    }
    guard !live, model.link?.paired == true, model.link?.phase != .refused else { return sections }
    let name = model.link?.computerName ?? "your computer"
    return [Section(id: "offline", rows: [
      noteRow("offline", "Connect to " + name + " to change these settings."),
      mainButton("reconnect", "Reconnect") { [weak self] in self?.model.send(["type": "reconnect"]) },
    ])]
  }

  override func updateProperties() {
    _ = workPreferences
    super.updateProperties()
  }

  func addButton(_ label: String, action: @escaping () -> Void) {
    let button = UIBarButtonItem(image: Tabler.image("plus"), primaryAction: UIAction { [weak self] _ in
      guard let self, live, !busy else { return }
      action()
    })
    button.accessibilityLabel = label
    button.accessibilityIdentifier = "settings.add"
    navigationItem.rightBarButtonItem = button
  }

  private var writing = false
  func change(_ verb: String, _ input: Input, success: ((Data) -> Void)? = nil) {
    guard live, !writing, !busy else { reload(force: true); return }
    writing = true
    collectionView.isUserInteractionEnabled = false
    Task {
      defer {
        writing = false
        collectionView.isUserInteractionEnabled = true
      }
      do {
        guard live else { throw ActionError(message: "Connect to your computer first.") }
        let data = try await model.request(input.merging(["type": "automation." + verb]) { _, new in new })
        guard live else { return }
        success?(data)
        refresh()
      } catch {
        reload(force: true)
        if verb == "serverCancel" { refresh() }
        showProblem(error.localizedDescription)
      }
    }
  }

  func setting(_ id: String, _ title: String, _ on: Bool, verb: String, input: Input, details: (() -> Void)? = nil) -> Row {
    let control = UISwitch()
    control.isOn = on
    control.accessibilityLabel = title
    if let details {
      control.accessibilityCustomActions = [
        UIAccessibilityCustomAction(name: "Show Details", actionHandler: { _ in details(); return true })
      ]
    }
    control.addAction(UIAction { [weak self, weak control] _ in
      guard let self, let control else { return }
      change(verb, input.merging(["on": control.isOn]) { _, new in new })
    }, for: .valueChanged)
    var result = toggleRow(id, title, toggle: control)
    result.key += String(on)
    return result
  }
}

final class ComputerOnlySettings: FormController {
  static let ids = Set(["window", "import", "browser", "host", "access"])
  override func sections() -> [Section] {
    title = "Only on Your Computer"
    return [Section(id: "desktop", header: "Open Settings on Your Computer", rows: [
      row("window", "Tab buttons, shortcuts and welcome steps"),
      row("import", "Import chats and folders"),
      row("browser", "Browser extensions, permissions and data"),
      row("host", "Hosting, shared checks and workflows"),
      row("access", "Computer use, program paths and launch commands"),
    ])]
  }
}

final class GeneralSettings: LiveSettings {
  struct Sidebar: Decodable {
    let mode: String
    let autoSettleDays: Int?
    var days: Int { mode == "inbox" ? autoSettleDays ?? 0 : 0 }
    var label: String { days == 0 ? "Never" : days == 1 ? "After a day" : "After \(days) days" }
  }
  private var sidebar: Sidebar?
  private var stopping = false
  private func stopEverything() {
    struct Report: Decodable { let message: String }
    guard !stopping else { return }
    stopping = true
    reload()
    Task {
      defer {
        stopping = false
        reload()
      }
      do {
        let report = try await fetch(Report.self, "panic")
        let alert = UIAlertController(
          title: "Stop Everything", message: report.message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        present(alert, animated: true)
      } catch { showProblem(error.localizedDescription) }
    }
  }

  override func read() async throws {
    sidebar = try await fetch(Sidebar.self, "sidebar")
  }
  private func behaviour() -> [Row] {
    guard let settings = workPreferences else {
      return [noteRow("send", "Update Syntax on your computer to share Send, bullet lists, thinking and notifications.")]
    }
    let busy = settings.whileWorking ?? "queue"
    let notify = settings.notify ?? "all"
    let levels = [("all", "Every Time"), ("needs-you", "Needs You"), ("off", "Never")]
    return [
      row("send", "Send during a turn", value: busy == "now" ? "Interrupt" : "Queue", disclosure: true) { [weak self] in
        self?.choose("Send a Message", [("queue", "Waits"), ("now", "Interrupts")], busy) { [weak self] choice in
          self?.change("preference", ["field": "whileWorking", "value": choice])
        }
      },
      setting("format", "Bullet lists as you type", settings.bullets ?? true, verb: "preference", input: ["field": "bullets"]),
      setting("thinking", "Show thinking", settings.thinking ?? true, verb: "preference", input: ["field": "thinking"]),
      row("computerAlerts", "Computer alerts", value: levels.first { $0.0 == notify }?.1, disclosure: true) { [weak self] in
        self?.choose("Tell Me When a Chat Stops", levels, notify) { [weak self] choice in
          self?.change("preference", ["field": "notify", "value": choice])
        }
      },
    ]
  }

  override func content() -> [Section] {
    guard let sidebar else { return [] }
    return [
      Section(id: "chats", header: "Chats", footer: "A new message brings an archived chat back.", rows: behaviour() + [
        row("archive", "Archive quiet chats", value: sidebar.label, disclosure: true) { [weak self] in
          var choices = [("0", "Never"), ("3", "After 3 Days"), ("7", "After a Week"), ("30", "After a Month")]
          if !choices.contains(where: { $0.0 == String(sidebar.days) }) {
            choices.append((String(sidebar.days), sidebar.label))
          }
          self?.choose("Archive Quiet Chats", choices, String(sidebar.days)) { [weak self] value in
            if let days = Int(value) { self?.change("archive", ["days": days]) }
          }
        }
      ]),
      Section(id: "desktop", rows: [
        row("desktop", "Only on your computer", disclosure: true) { [weak self] in
          self?.push(ComputerOnlySettings())
        }
      ]),
      Section(
        id: "panic",
        rows: [
          buttonRow("panic", stopping ? "Stopping…" : "Stop Everything", destructive: true) {
            [weak self] in
            guard let self, !stopping else { return }
            confirm(
              "Stop everything?",
              "Interrupt all chats and sub-agents, clear every queued message and stop all “until” commands. Future schedules stay on.",
              "Stop Everything"
            ) { [weak self] in self?.stopEverything() }
          }
        ]),
    ]
  }
}

final class ProjectSettings: LiveSettings {
  override func viewDidLoad() {
    super.viewDidLoad()
    let add = UIBarButtonItem(image: Tabler.image("plus"), primaryAction: UIAction { [weak self] _ in
      guard let self, live, ChangeUI.listLive else { return }
      present(FolderBrowser { [weak self] _ in self?.dismiss(animated: true); self?.reload() }, animated: true)
    })
    add.accessibilityLabel = "Add Project"
    navigationItem.rightBarButtonItem = add
  }

  override func updateProperties() {
    _ = model.chats.projects
    navigationItem.rightBarButtonItem?.isEnabled = live && ChangeUI.listLive
    super.updateProperties()
  }

  override func content() -> [Section] {
    guard ChangeUI.listLive else { return [Section(id: "waiting", rows: [noteRow("wait", model.chats.error ?? "Waiting for projects…")])] }
    let projects = ChatLife.projects
    let hints = projectHints(projects.map { (name: $0.name, path: $0.path) })
    let rows = projects.map { project in
      row(project.path, project.name, icon: project.pinned ? "pin" : nil,
        value: hints[project.path], disclosure: true) { [weak self] in
        let page = ProjectDetails()
        page.path = project.path
        page.title = project.name
        self?.push(page)
      }
    }
    return [Section(id: "projects", rows: rows.isEmpty ? [noteRow("add", "Tap + to add a project from your computer.")] : rows)]
  }
}

private final class ProjectDetails: LiveSettings {
  var path = ""
  override func updateProperties() {
    _ = model.chats.projects
    super.updateProperties()
  }
  override func content() -> [Section] {
    guard ChangeUI.listLive, let project = ChatLife.projects.first(where: { $0.path == path }) else {
      return [Section(id: "missing", rows: [noteRow("gone", "This project is no longer available.")])]
    }
    title = project.name
    return [
      Section(id: "project", rows: [
        row("name", "Name", value: project.name, disclosure: true) { [weak self] in self?.rename(project.name) },
        line("folder", "Folder", path),
        setting("pin", "Pinned", project.pinned, verb: "pinProject", input: ["path": path]),
      ]),
      Section(id: "remove", rows: [
        row("remove", "Remove from Sidebar", icon: "trash") { [weak self] in
          guard let self else { return }
          let count = model.chats.chats.filter { $0.projectPath == self.path && ($0.state.isWorking || $0.state.waitsForYou) }.count
          let stop = count == 0 ? "" : "\n\(count) active \(count == 1 ? "chat" : "chats") will stop."
          confirm("Remove “\(project.name)”?", path + "\n\nNothing is deleted. Reopen the folder to see its chats again." + stop, "Remove") { [weak self] in
            self?.write(nil)
          }
        }
      ]),
    ]
  }

  private func rename(_ name: String) {
    let alert = UIAlertController(title: "Rename Project", message: nil, preferredStyle: .alert)
    alert.addTextField { $0.text = name }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Rename", style: .default) { [weak self, weak alert] _ in
      guard let next = alert?.textFields?.first?.text?.trimmingCharacters(in: .whitespacesAndNewlines), !next.isEmpty else { return }
      self?.write(next)
    })
    present(alert, animated: true)
  }

  private func write(_ name: String?) {
    guard live, ChangeUI.listLive, collectionView.isUserInteractionEnabled else { return }
    collectionView.isUserInteractionEnabled = false
    Task {
      defer { collectionView.isUserInteractionEnabled = true }
      do {
        guard live else { return }
        var input: Input = ["type": name == nil ? "changes.remove" : "changes.rename", "path": path]
        input["name"] = name
        _ = try await model.request(input)
        if name == nil && navigationController?.topViewController === self {
          navigationController?.popViewController(animated: true)
        } else { reload() }
      } catch { showProblem(error.localizedDescription) }
    }
  }
}

final class GitHubSettings: LiveSettings {
  private struct Account: Decodable { let login: String; let active, ok: Bool }
  private struct Directory: Decodable { let available, editable: Bool; let accounts: [Account] }
  private struct Progress: Decodable { let step: String; let code: String? }
  private var directory: Directory?
  private var progress: Progress?
  private var selected: String?
  private var check = false
  private var signing: Bool { progress?.step == "starting" || progress?.step == "code" }
  override var poll: Bool { signing }
  override var watch: Bool { false }

  override func read() async throws {
    defer { check = false }
    if signing {
      progress = try await fetch(Progress.self, "githubProgress")
      if signing { return }
    }
    directory = try await fetch(Directory.self, "github", ["refresh": check])
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if signing && live && (isMovingFromParent || navigationController?.isBeingDismissed == true) {
      Task { _ = try? await model.request(["type": "automation.githubCancel"]) }
    }
  }

  private func codeRow(_ code: String) -> Row {
    let label = UILabel()
    label.text = code
    label.font = .monospacedSystemFont(ofSize: UIFontMetrics.default.scaledValue(for: 34), weight: .semibold)
    label.adjustsFontSizeToFitWidth = true
    label.minimumScaleFactor = 0.45
    label.textAlignment = .center
    label.accessibilityLabel = "Device code, " + code.map(String.init).joined(separator: " ")
    var config = UIButton.Configuration.plain()
    config.title = "Copy"
    config.image = Tabler.image("copy", size: 18)
    config.imagePadding = 6
    config.baseForegroundColor = .label
    let copy = UIButton(configuration: config)
    copy.accessibilityLabel = "Copy device code"
    copy.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    copy.addAction(UIAction { [weak copy] _ in
      UIPasteboard.general.setItems([["public.utf8-plain-text": code]],
        options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(600)])
      copy?.configuration?.title = "Copied"
      copy?.configuration?.image = Tabler.image("check", size: 18)
      UIAccessibility.post(notification: .announcement, argument: "Code copied")
    }, for: .touchUpInside)
    let stack = UIStackView(arrangedSubviews: [label, copy])
    stack.axis = .vertical
    stack.spacing = 4
    return viewRow("code", stack, insets: .init(top: 28, leading: 20, bottom: 4, trailing: 20),
      version: code + traitCollection.preferredContentSizeCategory.rawValue)
  }

  override func content() -> [Section] {
    guard let directory else { return [] }
    var rows = [Row]()
    for account in directory.accounts where !signing {
      let name = account.login
      let status = !account.ok ? "Sign in again" : account.active ? "Active" : nil
      if !directory.editable {
        rows.append(row("user:" + name, name, value: status))
        continue
      }
      rows.append(row("user:" + name, name, value: status, disclosure: selected != name) { [weak self] in
        self?.selected = self?.selected == name ? nil : name
        self?.reload()
      })
      guard selected == name else { continue }
      if !account.active && account.ok {
        rows.append(mainButton("switch:" + name, "Use " + name) { [weak self] in
          self?.confirm("Use " + name + "?", "This changes the active GitHub account on your computer.", "Switch") { [weak self] in
            self?.change("githubSwitch", ["login": name])
          }
        })
      }
      rows.append(buttonRow("logout:" + name, "Sign Out") { [weak self] in
        self?.confirm("Sign out of " + name + "?", "This removes the GitHub CLI sign-in on your computer.", "Sign Out") { [weak self] in
          self?.change("githubLogout", ["login": name])
        }
      })
    }
    if !directory.available { rows.append(noteRow("missing", "Install the GitHub CLI on your computer.")) }
    else if !directory.editable { rows.append(noteRow("old", "Update Syntax on your computer to manage GitHub sign-ins.")) }
    else if signing {
      if let code = progress?.code {
        rows.append(codeRow(code))
        rows.append(mainButton("open", "Open GitHub") {
          if let url = URL(string: "https://github.com/login/device") { UIApplication.shared.open(url) }
        })
      } else { rows.append(noteRow("starting", "Waiting for a device code…")) }
      rows.append(buttonRow("cancel", "Cancel Sign-in") { [weak self] in
        self?.change("githubCancel", [:]) { [weak self] _ in self?.progress = nil }
      })
    } else {
      if progress?.step == "failed" { rows.append(noteRow("error", "Sign-in ended. Try again for a new code.")) }
      rows.append(mainButton("account", directory.accounts.isEmpty ? "Sign In to GitHub" : "Add GitHub Account") { [weak self] in
        self?.change("githubLogin", [:]) { [weak self] data in
          self?.progress = try? JSONDecoder().decode(Progress.self, from: data)
          self?.reload()
        }
      })
    }
    if signing { return [Section(id: "login", footer: "Waiting for GitHub", rows: rows)] }
    rows.append(row("check", "Check Again", icon: "refresh") { [weak self] in self?.check = true; self?.refresh() })
    return [
      Section(id: "account", header: "On Your Computer", rows: rows),
      Section(id: "filters", footer: "Use the filter menu to show drafts or only requests from your projects.", rows: [
        row("requests", "Pull Requests", disclosure: true) { [weak self] in self?.push(PullRequests()) }
      ]),
    ]
  }
}

final class ToolSettings: LiveSettings {
  struct Source: Decodable { let id, title: String }
  struct Entry: Decodable {
    let id, title, detail, scope: String
    let on, canChange, login, cancel, logout, hide, restore, remove, edit: Bool?
    let tools: [String]?
    let headers: Int?
    let waiting: Bool?
  }
  struct Inventory: Decodable {
    let available: Bool
    let add, reload, install, loading: Bool?
    let items: [Entry]
    let errors: [String]
  }

  var skills = false
  private var sources: [Source] = []
  private var source = ""
  private var project = ""
  private var observedProjects: [String]?
  override func updateProperties() {
    let paths = ChatLife.projects.map(\.path)
    let previous = observedProjects
    observedProjects = paths
    super.updateProperties()
    if let previous, paths != previous, !paths.contains(project) { refresh() }
  }
  private var inventory: Inventory?
  private var detailID: String?
  private var scope: Input { ["source": source, "projectPath": project] }

  override func read() async throws {
    let oldSelection = (source, project)
    sources = try await fetch([Source].self, "sources")
    if detailID != nil && (!sources.contains(where: { $0.id == source }) || !ChatLife.projects.contains(where: { $0.path == project })) {
      inventory = nil
      return
    }
    if !sources.contains(where: { $0.id == source }) { source = sources.first?.id ?? "" }
    if !ChatLife.projects.contains(where: { $0.path == project }) { project = ChatLife.projects.first?.path ?? "" }
    if oldSelection != (source, project) {
      inventory = nil
      reload()
    }
    guard !source.isEmpty, !project.isEmpty, ChangeUI.listLive else { inventory = nil; return }
    let previous = (source, project)
    let next = try await fetch(Inventory.self, skills ? "skills" : "servers", scope)
    guard previous == (source, project) else { return }
    inventory = next
  }

  private func select(_ key: String, projectPath: String) {
    source = key
    project = projectPath
    inventory = nil
    reload()
    refresh()
  }

  override func content() -> [Section] {
    guard ChangeUI.listLive else { return [Section(id: "wait", rows: [noteRow("wait", "Waiting for projects…")])] }
    if let id = detailID {
      guard let item = inventory?.items.first(where: { $0.id == id }) else {
        return [Section(id: "missing", rows: [noteRow("missing", "This item is no longer available.")])]
      }
      title = item.title
      if let on = item.on {
        var input = scope
        input["skillId"] = id
        return [Section(id: "skill", rows: [
          row("description", item.detail.isEmpty ? "No description." : item.detail),
          row("scope", "Source", value: item.scope.capitalized),
          item.canChange == true ? setting("enabled", "Enabled", on, verb: "skill", input: input)
            : row("enabled", "Enabled", value: on ? "Yes" : "No"),
        ])]
      }
      let tools = item.tools ?? []
      var status = [row("state", "Status", value: item.waiting == true ? "Signing in…" : item.detail.capitalized),
        row("scope", "Source", value: item.scope == "global" ? "Agent" : "Project")]
      if item.waiting == true {
        status.insert(noteRow("waiting", "Finish signing in on " + (model.link?.computerName ?? "your computer") + "."), at: 1)
      }
      if let count = item.headers, count > 0 { status.append(row("headers", "Headers", value: String(count) + " · ••••")) }
      var sections = [
        Section(id: "status", rows: status),
        Section(id: "tools", header: "Tools", rows: tools.isEmpty ? [noteRow("none", "No tools reported.")] :
          tools.enumerated().map { row("tool" + String($0.offset), $0.element, mono: true) }),
      ]
      let actions = serverRows(item)
      if !actions.isEmpty { sections.append(Section(id: "actions", rows: actions)) }
      return sections
    }
    var rows = [row("source", "Agent and account", value: sources.first { $0.id == source }?.title ?? "None", disclosure: true) { [weak self] in
      guard let self else { return }
      choose("Agent and Account", sources.map { ($0.id, $0.title) }, source) { [weak self] key in
        guard let self else { return }
        select(key, projectPath: project)
      }
    }]
    let projects = ChatLife.projects
    rows.append(row("project", "Project", value: projects.first { $0.path == project }?.name ?? "None", disclosure: true) { [weak self] in
      guard let self else { return }
      let hints = projectHints(projects.map { (name: $0.name, path: $0.path) })
      choose("Project", projects.map { ($0.path, $0.name + (hints[$0.path].map { " · " + $0 } ?? "")) }, project) { [weak self] path in
        guard let self else { return }
        select(source, projectPath: path)
      }
    })
    var sections = [Section(id: "scope", rows: rows)]
    guard let inventory else {
      let text = sources.isEmpty ? "No agents available." : project.isEmpty ? "Add a project first." : "Loading…"
      sections.append(Section(id: "empty", rows: [noteRow("empty", text)]))
      return sections
    }
    var actions: [Row] = []
    if inventory.install == true {
      actions.append(row("install", "Install from a Folder", icon: "folder-plus") { [weak self] in self?.install() })
    }
    if inventory.add == true {
      actions.append(row("add", "Add MCP Server", icon: "plus") { [weak self] in self?.edit(nil) })

    }
    if inventory.reload == true {
      actions.append(row("reload", "Reload Servers", icon: "refresh") { [weak self] in
        guard let self else { return }
        send("reloadServers", scope)
      })
    }
    if inventory.add == true {
      actions.append(noteRow("commands", "Set launch commands and environment variables on your computer."))
    }
    var items: [Row] = []
    for (index, error) in inventory.errors.enumerated() { items.append(noteRow("issue" + String(index), error)) }
    if !inventory.available {
      if inventory.items.isEmpty { items.append(noteRow("unsupported", "This agent does not offer this list.")) }
    }
    else if inventory.loading == true { items.append(noteRow("loading", "Checking connections…")) }
    else if inventory.items.isEmpty { items.append(noteRow("none", skills ? "No skills found." : "No servers connected.")) }
    for item in inventory.items {
      let open: () -> Void = { [weak self] in
        guard let self, live else { return }
        let page = ToolSettings()
        page.skills = skills
        page.source = source
        page.project = project
        page.detailID = item.id
        page.title = item.title
        push(page)
      }
      if let on = item.on, item.canChange == true {
        var input = scope
        input["skillId"] = item.id
        var entry = setting("item:" + item.id, item.title, on, verb: "skill", input: input, details: open)
        let configure = entry.configure
        entry.configure = { cell, traits in
          configure(cell, traits)
          cell.accessories.append(.disclosureIndicator())
        }
        entry.action = open
        items.append(entry)
      } else {
        let info = item.on.map { $0 ? "On" : "Off" } ?? item.detail.capitalized
        items.append(row("item:" + item.id, item.title, value: info, disclosure: true, action: open))
      }
    }
    sections.append(Section(id: "inventory", header: skills ? "Skills" : "Servers", rows: items))
    if !actions.isEmpty { sections.append(Section(id: "actions", rows: actions)) }
    return sections
  }

  private func serverRows(_ item: Entry) -> [Row] {
    let global = item.scope == "global"
    let id = item.id
    var input = scope
    input["serverId"] = id
    var rows: [Row] = []
    func action(_ verb: String, _ label: String, warning: String? = nil) {
      let perform: () -> Void = { [weak self] in
        if let warning {
          self?.confirm(label + " “" + item.title + "”?", warning, label) { [weak self] in self?.send(verb, input) }
        } else { self?.send(verb, input) }
      }
      if verb == "serverLogin" || (verb == "reconnect" && item.login != true) {
        rows.append(mainButton(verb + ":" + id, label, action: perform))
      } else {
        let icon = verb.hasPrefix("serverRemove") && label == "Remove" ? "trash" : nil
        rows.append(row(verb + ":" + id, label, icon: icon, action: perform))
      }
    }
    if item.waiting == true {
      if item.cancel == true {
        rows.append(buttonRow("cancel", "Cancel Sign-in") { [weak self] in self?.change("serverCancel", input) })
      }
      return rows
    }
    if item.login == true { action("serverLogin", "Sign In") }
    if item.canChange == true { action("reconnect", "Reconnect") }
    if item.edit == true { rows.append(row("edit:" + id, "Edit Server", disclosure: true) { [weak self] in self?.edit(item) }) }
    if item.hide == true { action("serverHide", "Turn Off for This Project") }
    if item.restore == true { action("serverRemove", "Turn On for This Project") }
    if item.logout == true { action("serverLogout", "Sign Out", warning: "This account will lose access until you sign in again.") }
    if item.remove == true {
      action(global ? "serverRemoveAll" : "serverRemove", "Remove", warning: global
        ? "This removes the server from the agent for all projects." : "This removes the server for every account in this project.")
    }
    return rows
  }

  private func install() {
    let alert = UIAlertController(title: "Install Skill", message: "Enter the folder on your computer that contains SKILL.md. The skill is added to this project for all accounts.", preferredStyle: .alert)
    alert.addTextField { field in
      field.placeholder = "Folder path"
      field.autocapitalizationType = .none
      field.autocorrectionType = .no
    }
    let selected = scope
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Install", style: .default) { [weak self, weak alert] _ in
      var input = selected
      input["folderPath"] = alert?.textFields?.first?.text ?? ""
      self?.send("installSkill", input)
    })
    present(alert, animated: true)
  }

  private func edit(_ item: Entry?) {
    guard live else { return }
    let editor = ServerEditor()
    editor.scope = scope
    editor.item = item
    editor.saved = { [weak self] in self?.refresh() }
    presentSheet(UINavigationController(rootViewController: editor))
  }
}

private final class ServerEditor: LiveSettings {
  var item: ToolSettings.Entry?
  var scope: Input = [:]
  var saved: (() -> Void)?
  private let name = UITextField()
  private let address = UITextField()
  private let header = UITextField()
  private let secret = UITextField()
  private var errorText: String?
  private var submitting = false
  override var watch: Bool { false }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = item == nil ? "Add MCP Server" : "Edit MCP Server"
    name.text = item?.title
    name.isEnabled = item == nil
    address.keyboardType = .URL
    secret.isSecureTextEntry = true
    collectionView.refreshControl = nil
    navigationItem.leftBarButtonItem = closeItem()
    navigationItem.rightBarButtonItem = UIBarButtonItem(title: item == nil ? "Add" : "Save",
      primaryAction: UIAction { [weak self] _ in self?.submit() })
  }

  override func updateProperties() {
    super.updateProperties()
    if !live { secret.text = nil }
    navigationItem.rightBarButtonItem?.isEnabled = live && !submitting
  }

  private func input(_ id: String, _ label: String, _ field: UITextField, _ hint: String, footer: String? = nil) -> Section {
    field.placeholder = hint
    field.accessibilityLabel = label
    field.autocapitalizationType = .none
    field.autocorrectionType = .no
    field.smartQuotesType = .no
    field.smartDashesType = .no
    field.font = .app(.body, traits: traitCollection)
    field.adjustsFontForContentSizeCategory = true
    field.borderStyle = .none
    field.backgroundColor = .secondarySystemBackground
    field.layer.cornerRadius = 12
    field.leftViewMode = .always
    field.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 12, height: 1))
    if field.constraints.first(where: { $0.identifier == "minimumHeight" }) == nil {
      let height = field.heightAnchor.constraint(greaterThanOrEqualToConstant: 48)
      height.identifier = "minimumHeight"
      height.isActive = true
    }
    return Section(id: id, header: label, footer: footer, rows: [
      viewRow(id, field, insets: .init(top: 4, leading: 16, bottom: 4, trailing: 16))
    ])
  }
  override func content() -> [Section] {
    var sections = [
      input("name", "Name", name, "weather", footer: "All accounts in this project use this server."),
      input("address", "Server address", address, "https://example.com/mcp"),
      input("header", "Header name (optional)", header, "Authorization"),
      input("secret", "Header value", secret, "Enter a value", footer: item == nil ?
        "Headers require HTTPS. The value stays in your computer’s credential store." :
        "Enter the address and all headers again. Saving replaces the previous settings."),
    ]
    if let errorText { sections.insert(Section(id: "problem", rows: [noteRow("problem", errorText)]), at: 0) }
    return sections
  }
  private func submit() {
    guard live, !submitting else { return }
    view.endEditing(true)
    if item != nil {
      confirm("Replace server settings?", "The new address and headers replace the old ones for every account in this project.", "Replace") { [weak self] in self?.save() }
    } else { save() }
  }
  private func save() {
    guard live, !submitting else { return }
    submitting = true
    collectionView.isUserInteractionEnabled = false
    navigationController?.isModalInPresentation = true
    navigationItem.leftBarButtonItem?.isEnabled = false
    navigationItem.rightBarButtonItem?.isEnabled = false
    Task {
      defer {
        submitting = false
        collectionView.isUserInteractionEnabled = true
        navigationController?.isModalInPresentation = false
        navigationItem.leftBarButtonItem?.isEnabled = true
        navigationItem.rightBarButtonItem?.isEnabled = live
      }
      guard live else { return }
      var fields = scope
      fields["type"] = "automation.serverSave"
      fields["serverId"] = item?.id
      fields["name"] = name.text ?? ""
      fields["url"] = address.text ?? ""
      fields["header"] = header.text ?? ""
      fields["value"] = secret.text ?? ""
      do {
        _ = try await model.request(fields)
        secret.text = nil
        dismiss(animated: true, completion: saved)
      } catch {
        errorText = error.localizedDescription
        focusRow = "problem"
        reload()
      }
    }
  }
}
