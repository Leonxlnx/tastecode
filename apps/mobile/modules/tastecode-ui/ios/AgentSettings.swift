import UIKit

struct WorkChoice: Decodable {
  let id, title, detail: String
  let access: [String]
  let check, step: Bool
  var label: String { "\(title) · \(detail)" }
}

struct WorkLine: Decodable {
  var title, detail: String
}

class WorkPage: FormController {
  typealias Input = [String: Any]
  private let computer = AppModel.shared.link?.computerKey
  private var reading = false
  private var again = false
  private var failure: String?
  private var loaded = false
  private var revision: Int?
  private var timer: Task<Void, Never>?
  private var visible = false
  fileprivate(set) var busy = false
  var live: Bool { model.link?.phase == .open && computer == model.link?.computerKey }
  var poll: Bool { false }
  var watch: Bool { true }
  var options: [WorkChoice] = []

  override func viewDidLoad() {
    super.viewDidLoad()
    if navigationController?.viewControllers.first === self {
      navigationItem.leftBarButtonItem = closeItem()
    }
    let refresh = UIRefreshControl()
    refresh.addAction(UIAction { [weak self] _ in self?.refresh() }, for: .valueChanged)
    collectionView.refreshControl = refresh
    collectionView.keyboardDismissMode = .interactive
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    visible = true
    refresh()
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    visible = false
    timer?.cancel()
  }

  override func updateProperties() {
    super.updateProperties()
    let next = model.area("automation", as: Int.self)
    let changed = next != revision
    revision = next
    if !live {
      loaded = false
      timer?.cancel()
    } else if visible && ((!loaded && !reading && failure == nil) || (watch && changed)) {
      refresh()
    }
  }

  func read() async throws {}
  func content() -> [Section] { [] }
  override func sections() -> [Section] {
    guard live else {
      return [Section(id: "offline", rows: [noteRow("offline", "Connect to your computer first.")])]
    }
    if let failure {
      return [
        Section(
          id: "failed",
          rows: [
            noteRow("reason", failure),
            buttonRow("retry", "Try Again") { [weak self] in self?.refresh() },
          ])
      ]
    }
    guard loaded else { return [Section(id: "loading", rows: [noteRow("loading", "Loading…")])] }
    return content()
  }

  func fetch<T: Decodable & Sendable>(_ type: T.Type, _ name: String, _ fields: Input = [:])
    async throws -> T
  {
    guard live else { throw ActionError(message: "Connect to your computer first.") }
    let data = try await model.request(
      fields.merging(["type": "automation." + name]) { _, new in new })
    return try await Task.detached { try JSONDecoder().decode(T.self, from: data) }.value
  }

  func refresh() {
    guard visible, live else {
      collectionView?.refreshControl?.endRefreshing()
      return
    }
    guard !reading && !busy else {
      again = true
      return
    }
    timer?.cancel()
    reading = true
    Task {
      do {
        try await read()
        loaded = live
        failure = nil
      } catch { failure = error.localizedDescription }
      reading = false
      collectionView.refreshControl?.endRefreshing()
      reload()
      if again {
        again = false
        refresh()
      } else if visible && poll && failure == nil {
        timer = Task { [weak self] in
          do { try await Task.sleep(for: .seconds(4)) } catch { return }
          self?.refresh()
        }
      }
    }
  }

  func send(_ verb: String, _ input: Input = [:], back: Bool = false) {
    guard live, !busy else { return }
    busy = true
    collectionView.isUserInteractionEnabled = false
    navigationItem.rightBarButtonItem?.isEnabled = false
    let wasLocked = navigationController?.isModalInPresentation ?? false
    navigationController?.isModalInPresentation = true
    Task {
      var problem: String?
      do {
        guard live else { throw ActionError(message: "Connect to your computer first.") }
        _ = try await model.request(input.merging(["type": "automation." + verb]) { _, new in new })
      } catch { problem = error.localizedDescription }
      busy = false
      navigationController?.isModalInPresentation = wasLocked
      navigationItem.rightBarButtonItem?.isEnabled = true
      collectionView.isUserInteractionEnabled = true
      guard visible else { return }
      if let problem {
        showProblem(problem)
      } else if back {
        navigationController?.popViewController(animated: true)
      } else {
        refresh()
      }
    }
  }

  func confirm(_ title: String, _ message: String, _ button: String, action: @escaping () -> Void) {
    confirmChange(title, message, button, run: action)
  }

  func line(_ id: String, _ title: String, _ detail: String, action: (() -> Void)? = nil) -> Row {
    Row(
      id: id, key: title + detail,
      configure: { cell, traits in
        var label = UIListContentConfiguration.subtitleCell()
        label.text = title
        label.textProperties.font = .app(.body, traits: traits)
        label.textProperties.numberOfLines = 0
        label.secondaryText = detail
        label.secondaryTextProperties.numberOfLines = 0
        label.secondaryTextProperties.color = .workVerb
        label.secondaryTextProperties.font = .app(.subheadline, traits: traits)
        cell.contentConfiguration = label
        if action != nil { cell.accessories = [.disclosureIndicator()] }
      }, action: action)
  }

  func toggle(_ id: String, _ name: String, _ on: Bool, change: @escaping (Bool) -> Void) -> Row {
    let control = UISwitch()
    control.isOn = on
    control.accessibilityLabel = name
    control.addAction(
      UIAction { [weak control] _ in
        guard let control else { return }
        let next = control.isOn
        control.setOn(!next, animated: false)
        change(next)
      }, for: .valueChanged)
    var entry = toggleRow(id, name, toggle: control)
    entry.key += String(on)
    return entry
  }

  func choose(
    _ title: String, _ list: [(String, String)], _ current: String,
    change: @escaping (String) -> Void
  ) {
    let picker = WorkPicker()
    guard !list.isEmpty else {
      showProblem("No choices are available. Check Settings on your computer.")
      return
    }
    picker.title = title
    picker.list = list
    picker.selected = current
    picker.change = change
    push(picker)
  }

  func projectRow(_ path: String, change: @escaping (String) -> Void) -> Row {
    let projects = model.chats.projects
    let hints = projectHints(projects.map { (name: $0.name, path: $0.path) })
    let name = projects.first(where: { $0.path == path })?.name
    return line(
      "project", "Project",
      name.map { $0 + (hints[path].map { " · \($0)" } ?? "") }
        ?? (path.isEmpty ? "Choose a project" : path)
    ) { [weak self] in
      self?.choose(
        "Project", projects.map { ($0.path, $0.name + " · " + $0.path) }, path, change: change)
    }
  }

  func field(_ id: String, _ label: String, _ editor: UITextView, height: CGFloat = 100) -> Row {
    editor.font = .app(.body, traits: traitCollection)
    editor.adjustsFontForContentSizeCategory = true
    editor.accessibilityLabel = label
    editor.backgroundColor = .clear
    if !editor.constraints.contains(where: { $0.identifier == "fieldHeight" }) {
      let size = editor.heightAnchor.constraint(equalToConstant: height)
      size.identifier = "fieldHeight"
      size.isActive = true
    }
    return viewRow(id, editor, insets: .init(top: 4, leading: 12, bottom: 4, trailing: 12))
  }
}

private final class WorkPicker: FormController {
  var list: [(String, String)] = []
  var selected = ""
  var change: ((String) -> Void)?
  override func sections() -> [Section] {
    [
      Section(
        id: "choices",
        rows: list.enumerated().map { index, item in
          row(String(index), item.1, value: item.0 == selected ? "Selected" : nil) { [weak self] in
            self?.change?(item.0)
            self?.navigationController?.popViewController(animated: true)
          }
        })
    ]
  }
}

final class AgentSettings: AgentPage {
  struct Account: Decodable { let id, title: String }
  struct Source: Decodable {
    let id, title, active: String
    let accounts: [Account]
  }
  struct State: Decodable {
    let replyFirst, otherProviders, spread, restart: Bool
    let sources: [Source]
  }
  private var state: State?
  private var directory: AgentDirectory?
  override func read() async throws {
    title = "Agents"
    showLimits()
    directory = try await snapshot(AgentDirectory.self, "accounts.directory")
    if let owner = model.link?.cacheOwner {
      UserDefaults.standard.set(
        directory?.connections != nil, forKey: "agent.supportsConnections." + owner)
    }
    state = try await snapshot(State.self, "automation.settings", key: "helpers")
  }
  override func viewDidLoad() {
    title = "Agents"
    super.viewDidLoad()
  }
  override func offline() -> [Section] {
    guard let saved = saved(AgentDirectory.self, "accounts.directory"),
      let settings = self.saved(State.self, "helpers")
    else { return [] }
    return layout(saved, settings)
  }
  override func content() -> [Section] {
    guard let s = state, let directory else { return [] }
    return layout(directory, s)
  }
  private func layout(_ directory: AgentDirectory, _ s: State) -> [Section] {
    func flag(_ id: String, _ label: String, _ value: Bool, _ save: @escaping (Bool) -> Void) -> Row
    {
      if live { return toggle(id, label, value, change: save) }
      return row(id, label, value: value ? "On" : "Off")
    }
    var helpers = [
      flag("other", "Use your other agents", s.otherProviders) { [weak self] on in
        self?.send("helper", ["field": "otherProviders", "on": on])
      }
    ]
    if s.sources.contains(where: { $0.accounts.count > 1 }) {
      helpers.append(
        flag("spread", "Use your other accounts", s.spread) { [weak self] on in
          self?.send("helper", ["field": "accounts", "on": on])
        })
      helpers.append(noteRow("terms", "Check that the agent’s terms allow it."))
    }
    helpers.append(
      flag("restart", "Go on after a restart", s.restart) { [weak self] on in
        self?.send("helper", ["field": "continueAfterRestart", "on": on])
      })
    var rows = directory.agents.filter { $0.on }.map { agentRow($0) }
    if rows.isEmpty { rows.append(noteRow("noAgents", "No agents added.")) }
    if live && directory.editable {
      rows.append(
        row("addAgents", "Add Agents", icon: "plus", disclosure: true) { [weak self] in
          self?.push(AddAgentsPage())
        })
      if navigationItem.rightBarButtonItem == nil {
        navigationItem.rightBarButtonItem = UIBarButtonItem(
          image: Tabler.image("refresh"),
          primaryAction: UIAction(title: "Check for Updates") { [weak self] _ in
            self?.change("accounts.directory", ["refresh": true])
          })
        navigationItem.rightBarButtonItem?.accessibilityLabel = "Check for Updates"
      }
    } else if live {
      rows.append(noteRow("oldDesktop", "Update Syntax on your computer to manage agents."))
    }
    var sections = [Section(id: "providers", rows: rows)]
    if let connections = directory.connections {
      var api = connections.map { item in
        if !live {
          return line(
            "api:" + item.id, item.displayName,
            item.credentialConfigured ? "Key saved" : "Needs a key")
        }
        return line(
          "api:" + item.id, item.displayName,
          item.credentialConfigured ? "Key saved" : "Needs a key"
        ) { [weak self] in
          let page = ConnectionPage()
          page.item = item
          self?.push(page)
        }
      }
      if live {
        api.append(
          buttonRow("newConnection", "Add Connection") { [weak self] in self?.push(ConnectionPage())
          })
      }
      sections.append(
        Section(
          id: "connections", header: "API connections", rows: api))
    }
    sections.append(
      Section(
        id: "defaults", header: "Models",
        rows: [
          row("newDefaults", "New Chats", disclosure: true) { [weak self] in
            self?.push(DefaultModelsPage())
          },
          row("background", "Titles and Commit Messages", disclosure: true) { [weak self] in
            self?.push(BackgroundModelsPage())
          },
        ]))
    return sections + [
      Section(
        id: "replies", header: "Replies",
        footer: "The agent first says what it will do in new chats.",
        rows: [
          flag("reply", "Reply before working", s.replyFirst) { [weak self] on in
            self?.send("note", ["on": on])
          }
        ]),
      Section(id: "helpers", header: "Sub-agents", rows: helpers),
    ]
  }
}

private final class AgentDetail: AgentPage, UISearchResultsUpdating {
  let search = UISearchController(searchResultsController: nil)
  override func viewDidLoad() {
    super.viewDidLoad()
    search.searchResultsUpdater = self
    search.obscuresBackgroundDuringPresentation = false
    search.searchBar.placeholder = "Find a model"
    navigationItem.searchController = search
  }
  func updateSearchResults(for searchController: UISearchController) { reload() }
  struct Model: Decodable {
    let id, title: String
    let on: Bool
  }
  var key = ""
  var source: AgentSettings.Source?
  var models: [Model] = []
  override func read() async throws {
    source = try await fetch(AgentSettings.State.self, "settings").sources.first { $0.id == key }
    models = try await snapshot(
      [Model].self, "automation.models", ["source": key], key: "visibility." + key)
  }
  override func offline() -> [Section] {
    guard let list = saved([Model].self, "visibility." + key) else { return [] }
    return [
      Section(
        id: "models", header: "Models in the picker",
        rows: list.enumerated().map { index, item in
          line(String(index), item.title, item.on ? "Shown" : "Hidden")
        })
    ]
  }
  override func content() -> [Section] {
    guard let source else { return [] }
    var blocks: [Section] = []
    let show = models.contains { !$0.on }
    let all = buttonRow("all", show ? "Show All" : "Hide All") { [weak self] in
      self?.send("model", ["source": source.id, "on": show])
    }
    blocks.append(
      Section(
        id: "models", header: "Models in the picker",
        rows: models.isEmpty
          ? [noteRow("empty", "No models reported.")]
          : [all]
            + models.filter { m in
              let q = search.searchBar.text ?? ""
              return q.isEmpty || m.title.localizedCaseInsensitiveContains(q)
                || m.id.localizedCaseInsensitiveContains(q)
            }.map { m in
              toggle("model:" + m.id, m.title, m.on) { [weak self] on in
                self?.send("model", ["source": source.id, "model": m.id, "on": on])
              }
            }))
    return blocks
  }
}

private final class AgentInventory: WorkPage {
  struct Entry: Decodable {
    let id, title, detail: String
    let on: Bool?
    let canChange: Bool
  }
  struct Inventory: Decodable {
    let available: Bool
    let loading: Bool?
    let items: [Entry]
    let errors: [String]
  }
  var verb = ""
  var accounts: [(String, String)] = []
  var scope: Input = [:]
  var data: Inventory?
  private var expanded = Set<String>()

  private func skillDetail(_ item: Entry, id: String, title: String?) -> Row {
    let status = title == nil ? "" : (item.on.map { $0 ? "On. " : "Off. " } ?? "")
    let detail = status + item.detail
    let preview = detail.prefix(110)
    let long = preview.endIndex < detail.endIndex
    let open = expanded.contains(item.id)
    let text = long && !open ? String(preview) + "…" : detail
    let toggle: () -> Void = { [weak self] in
      self?.expanded.formSymmetricDifference([item.id])
      self?.reload()
    }
    return Row(
      id: id, key: (title ?? "") + text,
      configure: { cell, traits in
        var label = UIListContentConfiguration.subtitleCell()
        label.text = title
        label.textProperties.font = .app(.body, traits: traits)
        label.textProperties.numberOfLines = 0
        label.secondaryText = text
        label.secondaryTextProperties.numberOfLines = 0
        label.secondaryTextProperties.color = .workVerb
        label.secondaryTextProperties.font = .app(.subheadline, traits: traits)
        cell.contentConfiguration = label
        cell.accessibilityTraits = long ? .button : .staticText
        if long { cell.accessibilityValue = open ? "Expanded" : "Collapsed" }
      }, action: long ? toggle : nil)
  }

  override var poll: Bool { data?.loading == true }
  override func read() async throws {
    if scope["projectPath"] == nil { scope["projectPath"] = model.chats.projects.first?.path }
    if scope["projectPath"] != nil { data = try await fetch(Inventory.self, verb, scope) }
  }
  override func content() -> [Section] {
    guard let data else {
      return [Section(id: "none", rows: [noteRow("none", "Add a project to see this list.")])]
    }
    var rows: [Row] = [
      projectRow(scope["projectPath"] as? String ?? "") { [weak self] path in
        self?.scope["projectPath"] = path
      }
    ]
    if accounts.count > 1, let current = scope["source"] as? String {
      rows.insert(
        row(
          "agentAccount", "Account", value: accounts.first { $0.0 == current }?.1, disclosure: true
        ) { [weak self] in
          guard let self else { return }
          choose("Account", accounts, current) { [weak self] key in
            self?.expanded.removeAll()
            self?.scope["source"] = key
            self?.data = nil
          }
        }, at: 0)
    }
    for (i, item) in data.items.enumerated() {
      if let on = item.on, item.canChange {
        rows.append(
          toggle("skill:" + item.id, item.title, on) { [weak self] next in
            guard let self else { return }
            send("skill", scope.merging(["skillId": item.id, "on": next]) { _, v in v })
          })
        if !item.detail.isEmpty {
          rows.append(skillDetail(item, id: "detail\(i)", title: nil))
        }
      } else if verb == "skills" {
        rows.append(skillDetail(item, id: "item\(i)", title: item.title))
      } else {
        rows.append(
          line("item\(i)", item.title, (item.on.map { $0 ? "On. " : "Off. " } ?? "") + item.detail))
        if item.canChange {
          rows.append(
            buttonRow("connect\(i)", "Reconnect") { [weak self] in
              guard let self else { return }
              send("reconnect", scope.merging(["serverId": item.id]) { _, v in v })
            })
        }
      }
    }
    if data.items.isEmpty {
      rows.append(
        noteRow(
          "empty",
          !data.available
            ? "This agent does not report this list."
            : data.loading == true ? "Loading…" : "None found."))
    }
    for (i, error) in data.errors.enumerated() { rows.append(noteRow("error\(i)", error)) }
    return [Section(id: "items", rows: rows)]
  }
}

/// An account's plan limits as `src/bridge/limits.ts` sends them, again with every newer reading.
struct PlanLimits: Decodable, Equatable {
  struct Window: Decodable, Equatable {
    let label, value, sentence: String
    let fraction, resetsAt: Double?
    let overall: Bool
    fileprivate var meter: AgentDirectory.Account.Window? {
      fraction.map { .init(label: label, usedPercent: $0 * 100, resetsAt: resetsAt) }
    }
  }
  let id, provider, account, title, mark: String
  let offered, reading: Bool
  let windows: [Window]
  let note: String?
}

extension AppModel {
  var planLimits: [PlanLimits] { area("limits", as: [PlanLimits].self) ?? [] }
}

struct AgentDirectory: Decodable {
  struct Account: Decodable {
    let id, label: String
    let managed: Bool
    var email, plan: String?
    var signedIn, recommended, stale: Bool?
    struct Window: Decodable {
      let label: String
      let usedPercent: Double
      let resetsAt: Double?
    }
    var windows: [Window]?
    var name: String { label == "Default" ? email ?? label : label }
    var strongest: Window? {
      windows?.filter { ($0.resetsAt ?? .infinity) > Date().timeIntervalSince1970 * 1000 }.max {
        $0.usedPercent < $1.usedPercent
      }
    }
  }
  struct Agent: Decodable {
    struct Runtime: Decodable { let id, label: String }
    struct Context: Decodable {
      let windows: [Int]
      let compaction, compactionOff: Bool
      let latestCompactAt: Int?
    }
    let id, provider, title, state, active: String
    let agent, version, problem, login, update: String?
    let on, installed, multiple, install: Bool
    let browser, canUpdate, signOut, apiKey: Bool?
    let accounts: [Account]
    let found: [String]
    let runtimes: [Runtime]?
    let context: Context?
    let mark: String?
    let meter: Account.Window?
    func standing(_ meter: Account.Window?) -> String {
      if problem != nil { return "Needs attention" }
      if (meter?.usedPercent ?? 0) >= 100 { return "At limit" }
      if !installed || state == "Signed out" { return state }
      if update != nil { return "Update available" }
      return state
    }
    var target: [String: Any] {
      var value = ["provider": provider]
      value["agent"] = agent
      return value
    }
    /// One of its accounts. The default one goes without a name, as every agent has it.
    func account(_ id: String) -> [String: Any] {
      id == "default" ? target : target.merging(["accountId": id]) { _, v in v }
    }
  }
  struct Connection: Decodable {
    let id, displayName, baseUrl, preset, transport: String
    let defaultModel: String?
    let enabled, credentialConfigured: Bool
  }
  let agents: [Agent]
  let connections: [Connection]?
  let editable: Bool
}

class AgentPage: WorkPage {
  var showLeft: Bool {
    workPreferences.map { $0.limitDisplay == "remaining" }
      ?? UserDefaults.standard.bool(forKey: "usage.showLeft")
  }
  private var agentRevision: Int?
  private let owner = AppModel.shared.link?.cacheOwner
  private var limits: [PlanLimits] = []
  /// An account's windows as last read, or `known`: what came with the page, from before that.
  fileprivate func windows(_ provider: String, _ account: String, known: [LimitWindow]?) -> [LimitWindow] {
    let read = limits.first { $0.provider == provider && $0.account == account }?.windows ?? []
    return read.isEmpty ? known ?? [] : read.compactMap(\.meter)
  }
  /// The one that stops the account first. A model's own window does not count.
  fileprivate func strongest(_ provider: String, _ account: String, known: LimitWindow?) -> LimitWindow? {
    let read = limits.first { $0.provider == provider && $0.account == account }?.windows ?? []
    let now = Date().timeIntervalSince1970 * 1000
    return read.filter { $0.overall && ($0.resetsAt ?? .infinity) > now }.compactMap(\.meter)
      .max { $0.usedPercent < $1.usedPercent } ?? known
  }
  /// Has the computer read what these pages show. Some agents are read only when a client asks.
  fileprivate func showLimits(_ target: Input = [:]) {
    model.send(target.merging(["type": "limits.show"]) { _, v in v })
  }
  override func updateProperties() {
    super.updateProperties()
    let read = model.planLimits
    if read != limits {
      limits = read
      reload()
    }
    let next = model.area("accounts", as: Int.self)
    if next != agentRevision {
      agentRevision = next
      if live && watch { refresh() }
    }
  }
  func offline() -> [Section] { [] }
  override func sections() -> [Section] {
    if live { return super.sections() }
    if navigationItem.rightBarButtonItem != nil { navigationItem.rightBarButtonItem = nil }
    let copy = offline()
    return [
      Section(
        id: "offline",
        rows: [
          noteRow(
            "offline", copy.isEmpty ? "Connect to your computer first." : "Saved copy")
        ])
    ] + copy
  }
  func saved<T: Decodable>(_ type: T.Type, _ key: String) -> T? {
    guard let owner, owner == model.link?.cacheOwner, model.link?.revoked != true,
      let data = UserDefaults.standard.data(forKey: "agent." + owner + "." + key)
    else { return nil }
    return try? JSONDecoder().decode(type, from: data)
  }
  func snapshot<T: Decodable & Sendable>(
    _ type: T.Type, _ action: String, _ fields: Input = [:], key: String? = nil
  ) async throws -> T {
    guard live, let owner, owner == model.link?.cacheOwner else {
      throw ActionError(message: "Reconnect to your computer.")
    }
    let data = try await model.request(
      fields.merging(["type": action, "owner": owner]) { _, v in v })
    let result = try await Task.detached { try JSONDecoder().decode(type, from: data) }.value
    guard owner == model.link?.cacheOwner, model.link?.revoked != true else {
      throw ActionError(message: "The computer changed.")
    }
    if let key = key ?? (action == "accounts.directory" ? action : nil),
      action != "accounts.status" || (result as? AccountPage.Status)?.pendingLoginId == nil
    {
      UserDefaults.standard.set(data, forKey: "agent." + owner + "." + key)
    }
    return result
  }
  func change(
    _ action: String, _ fields: Input = [:], back: Bool = false, done: ((Data) -> Void)? = nil
  ) {
    guard live, !busy, let owner, owner == model.link?.cacheOwner else { return }
    busy = true
    collectionView.isUserInteractionEnabled = false
    Task {
      defer {
        busy = false
        collectionView.isUserInteractionEnabled = true
        refresh()
      }
      do {
        let data = try await model.request(
          fields.merging(["type": action, "owner": owner]) { _, v in v })
        guard owner == model.link?.cacheOwner else { return }
        done?(data)
        if back && navigationController?.topViewController === self {
          navigationController?.popViewController(animated: true)
        }
      } catch { if view.window != nil { showProblem(error.localizedDescription) } }
    }
  }
  func prompt(
    _ title: String, _ value: String = "", secret: Bool = false, save: @escaping (String) -> Void
  ) {
    let alert = UIAlertController(title: title, message: nil, preferredStyle: .alert)
    alert.addTextField { field in
      field.text = value
      field.isSecureTextEntry = secret
      field.autocorrectionType = .no
      field.autocapitalizationType = .none
      field.accessibilityLabel = title
    }
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(
      UIAlertAction(title: "Save", style: .default) { [weak alert] _ in
        let text = alert?.textFields?.first?.text ?? ""
        alert?.textFields?.first?.text = nil
        save(text)
      })
    present(alert, animated: true)
  }
  func job(_ name: String, _ target: Input) {
    struct Opened: Decodable { let terminalId: String }
    change("accounts.terminal", target.merging(["job": name]) { _, v in v }) { [weak self] data in
      guard let result = try? JSONDecoder().decode(Opened.self, from: data) else { return }
      let page = SetupTerminalPage()
      page.terminalID = result.terminalId
      page.title = name == "login" ? "Sign In" : name.capitalized
      self?.push(page)
    }
  }
}

private final class AddAgentsPage: AgentPage {
  var rows: [AgentDirectory.Agent] = []
  override func read() async throws {
    title = "Add Agents"
    rows = try await snapshot(AgentDirectory.self, "accounts.directory").agents
  }
  override func content() -> [Section] {
    [Section(id: "all", rows: rows.map { agentRow($0, added: true) })]
  }
}

private final class ProviderPage: AgentPage {
  var agent: AgentDirectory.Agent!
  var editable = false
  var members: [AgentDirectory.Account] = []
  override func offline() -> [Section] {
    guard let a = agent, let directory = saved(AgentDirectory.self, "accounts.directory"),
      let savedAgent = directory.agents.first(where: { $0.id == a.id })
    else { return [] }
    return layout(
      savedAgent, saved([AgentDirectory.Account].self, "members." + a.id) ?? savedAgent.accounts)
  }
  override func read() async throws {
    let directory = try await snapshot(AgentDirectory.self, "accounts.directory")
    editable = directory.editable
    guard let next = directory.agents.first(where: { $0.id == agent.id }) else {
      throw ActionError(message: "This agent is no longer available.")
    }
    agent = next
    if next.installed && editable {
      members = try await snapshot(
        [AgentDirectory.Account].self, "accounts.members",
        next.target.merging(["title": next.title]) { _, v in v }, key: "members." + next.id)
      if next.agent == nil {
        for item in members where item.signedIn != false { showLimits(next.account(item.id)) }
      }
    }
  }
  override func content() -> [Section] {
    guard let agent else { return [] }
    return layout(agent, members)
  }
  private func layout(_ a: AgentDirectory.Agent, _ members: [AgentDirectory.Account]) -> [Section] {
    let active = members.first { $0.id == a.active }
    let current = active?.signedIn.map { $0 ? "Signed in" : "Signed out" } ?? a.state
    let atLimit = (strongest(a.provider, a.active, known: active?.strongest)?.usedPercent ?? 0) >= 100
    let state = a.problem != nil ? "Needs attention" : atLimit ? "At limit" : current
    var top = [
      identity(
        "standing", a.title, state, mark: a.mark ?? "custom", hero: true,
        warning: atLimit || a.problem != nil)
    ]
    if let problem = a.problem { top.append(noteRow("problem", problem)) }
    if !a.installed && live && editable {
      if a.install {
        top.append(primary("install", "Install") { [weak self] in self?.job("install", a.target) })
      } else {
        top.append(noteRow("manual", "Install this agent on your computer."))
      }
    }
    var sections = [Section(id: "identity", rows: top)]
    if a.installed && (editable || !live) {
      var items = members.map { item in
        let title =
          !a.multiple && item.name == a.title
          ? (item.signedIn == false ? "Sign In" : "Account")
          : item.name == "Default" && item.email == nil ? "Default account" : item.name
        let detail = [
          item.name != item.email ? item.email : nil, item.plan,
          item.signedIn == false && a.multiple ? "Signed out" : nil,
          item.recommended == true ? "Recommended" : nil,
          item.stale == true ? "Last known limits" : nil,
        ].compactMap { $0 }.joined(separator: " · ")
        return identity(
          "member:" + item.id, title, detail, checked: a.multiple && item.id == a.active,
          window: item.signedIn == false ? nil : strongest(a.provider, item.id, known: item.strongest), caption: true
        ) { [weak self] in
          let page = AccountPage()
          page.agent = a
          page.account = item
          page.title = item.label == a.title ? "Account" : item.label
          self?.push(page)
        }
      }
      if a.multiple && live {
        items.append(
          row("add", "Add Account", icon: "plus") { [weak self] in
            self?.prompt("Account name") { [weak self] name in
              self?.change("accounts.create", ["provider": a.provider, "label": name])
            }
          })
      }
      if !items.isEmpty {
        sections.append(
          Section(id: "accounts", header: a.multiple ? "Accounts" : "Account", rows: items))
      }
      if live && !a.found.isEmpty {
        sections.append(
          Section(
            id: "found", header: "Found on this computer",
            rows: a.found.map { label in
              row("found:" + label, label, icon: "plus", value: "Add") { [weak self] in
                self?.prompt("Account name", label) { [weak self] name in
                  self?.change(
                    "accounts.create", ["provider": a.provider, "label": name, "found": label])
                }
              }
            }))
      }
      let sources =
        saved(AgentSettings.State.self, "helpers")?.sources.filter {
          $0.id == a.id || $0.id.hasPrefix(a.id + "::")
        } ?? []
      let activeKey = a.active == "default" ? a.id : a.id + "::" + a.active
      let key = sources.first { $0.id == activeKey }?.id ?? sources.first?.id
      if let key, live || saved([AgentDetail.Model].self, "visibility." + key) != nil {
        var tools = [
          row("models", "Models", disclosure: true) { [weak self] in
            let page = AgentDetail()
            page.title = "Models"
            page.key = key
            self?.push(page)
          }
        ]
        if live {
          for (verb, label) in [("skills", "Skills"), ("servers", "MCP Servers")] {
            tools.append(
              row(verb, label, disclosure: true) { [weak self] in
                let page = AgentInventory()
                page.title = label
                page.verb = verb
                page.scope = ["source": key]
                page.accounts = sources.map { source in
                  let member = members.first { item in
                    source.id == (item.id == "default" ? a.id : a.id + "::" + item.id)
                  }
                  return (source.id, member?.name ?? source.title)
                }
                self?.push(page)
              })
          }
        }
        sections.append(Section(id: "tools", rows: tools))
      }
    }
    var options: [Row] = []
    if live && editable {
      options.append(
        toggle("roster", "Show in Agents", a.on) { [weak self] on in
          self?.change("accounts.roster", ["id": a.id, "on": on])
        })
    } else {
      options.append(row("roster", "Show in Agents", value: a.on ? "On" : "Off"))
    }
    if let version = a.version {
      let short =
        version.split(separator: " ").first(where: { $0.first?.isNumber == true }).map(String.init)
        ?? version
      if live && a.update != nil && a.canUpdate == true {
        let button = UIButton(type: .system)
        button.configuration = .tinted()
        button.configuration?.cornerStyle = .capsule
        button.configuration?.title = "Update"
        button.titleLabel?.font = .app(.subheadline, traits: traitCollection)
        button.tintColor = .label
        button.addAction(
          UIAction { [weak self] _ in self?.job("update", a.target) }, for: .touchUpInside)
        var versionRow = row("version", "Version " + short)
        let base = versionRow.configure
        versionRow.configure = { cell, traits in
          base(cell, traits)
          cell.accessories = [
            .customView(configuration: .init(customView: button, placement: .trailing()))
          ]
        }
        options.append(versionRow)
      } else {
        options.append(row("version", "Version", value: short))
      }
    }
    sections.append(
      Section(
        id: "settings", footer: "Change program paths and launch commands on your computer.",
        rows: options))
    return sections
  }
}

private final class AccountPage: AgentPage {
  struct Status: Decodable {
    typealias Window = AgentDirectory.Account.Window
    let signedIn, stale: Bool?
    let pendingLoginId: String?
    let plan: String?
    let recommended: Bool
    let windows: [Window]
  }
  struct Preferences: Decodable {
    let runtime, compact: String?
    let window: Int?
  }
  var agent: AgentDirectory.Agent!
  var account: AgentDirectory.Account!
  var status: Status?
  var loginID: String?
  var target: Input {
    var p = agent.target
    if agent.multiple { p["accountId"] = account.id }
    return p
  }
  var cache: String { agent.id + "." + account.id }
  override var poll: Bool { loginID != nil }
  override func read() async throws {
    if collectionView.refreshControl?.isRefreshing == true && status?.signedIn == true
      && agent.agent == nil && loginID == nil
    {
      _ = try await model.request(
        agent.account(account.id).merging([
          "type": "limits.show", "now": true, "owner": model.link?.cacheOwner ?? "",
        ]) { _, v in v })
    }
    status = try await snapshot(Status.self, "accounts.status", target, key: "status." + cache)
    if status?.signedIn == true && agent.agent == nil { showLimits(agent.account(account.id)) }
    if status?.signedIn != nil { loginID = status?.pendingLoginId }
  }
  override func offline() -> [Section] {
    guard let account, let agent else { return [] }
    let fallback = Status(
      signedIn: account.signedIn, stale: account.stale, pendingLoginId: nil, plan: account.plan,
      recommended: account.recommended ?? false, windows: account.windows ?? [])
    return layout(saved(Status.self, "status." + cache) ?? fallback, agent, account)
  }
  override func content() -> [Section] {
    guard let status, let agent, let account else { return [] }
    return layout(status, agent, account)
  }
  private func layout(_ status: Status, _ a: AgentDirectory.Agent, _ item: AgentDirectory.Account)
    -> [Section]
  {
    let p = target
    if live, let id = loginID {
      return [
        Section(
          id: "waiting",
          rows: [
            identity(
              "waiting", a.title, "Finish signing in on your computer.", mark: a.mark, hero: true,
              waiting: true),
            row("cancel", "Cancel Sign-In") { [weak self] in
              self?.change("accounts.cancel", p.merging(["loginId": id]) { _, v in v }) {
                [weak self] _ in self?.loginID = nil
              }
            },
          ])
      ]
    }
    let signed = status.signedIn == true
    let plan = status.plan ?? item.plan
    let sign = status.signedIn.map { $0 ? "Signed in" : "Signed out" } ?? "Could not check sign-in"
    let heading = item.email ?? a.title
    let detail = [sign, signed ? plan : nil, signed && status.recommended ? "Recommended" : nil]
      .compactMap { $0 }.joined(separator: " · ")
    var rows = [
      identity(
        "standing", heading, detail, mark: a.mark, hero: true, warning: status.signedIn == nil)
    ]
    if signed {
      for (index, w) in windows(a.provider, item.id, known: status.windows).enumerated() {
        rows.append(
          identity(
            "window" + String(index), w.label, status.stale == true ? "Last known limits" : "",
            window: w, caption: true))
      }
      if live && a.multiple && item.id != a.active {
        rows.append(
          primary("active", "Use for New Chats") { [weak self] in
            self?.change("accounts.active", p, back: true)
          })
      }
    } else if live, let login = a.login {
      if a.browser == true || login == "app" {
        rows.append(noteRow("browser", "Sign-in opens in the browser on your computer."))
      }
      rows.append(
        primary("login", "Sign In") { [weak self] in
          if login == "provider" {
            self?.job("login", p)
            return
          }
          struct Started: Decodable { let loginId: String }
          self?.change("accounts.login", p) { [weak self] data in
            self?.loginID = (try? JSONDecoder().decode(Started.self, from: data))?.loginId
          }
        })
    }
    var sections = [Section(id: "identity", rows: rows)]
    if (live || saved(Preferences.self, "settings." + cache) != nil)
      && (a.runtimes != nil || a.context != nil || a.apiKey == true)
    {
      sections.append(
        Section(
          id: "advanced",
          rows: [
            row("advanced", "Advanced", disclosure: true) { [weak self] in
              let page = AccountAdvanced()
              page.agent = a
              page.account = item
              page.title = "Advanced"
              self?.push(page)
            }
          ]))
    }
    guard live else { return sections }
    var actions: [Row] = []
    if a.multiple {
      actions.append(
        buttonRow("rename", "Rename") { [weak self] in
          self?.prompt("Account name", item.label) { [weak self] name in
            self?.change("accounts.rename", p.merging(["label": name]) { _, v in v }, back: true)
          }
        })
    }
    if status.signedIn == true && a.signOut == true {
      actions.append(
        row("out", "Sign Out") { [weak self] in
          self?.confirm(
            "Sign out of " + item.label + "?",
            "Chats on this account stay here. Sign in again to continue them.", "Sign Out"
          ) { [weak self] in self?.change("accounts.signOut", p) }
        })
    }
    if item.id != "default" {
      actions.append(
        row("remove", "Remove Account", icon: "trash") { [weak self] in
          guard let self else { return }
          let message =
            "Chats stay here, but cannot continue on this account. "
            + (item.managed
              ? "You can also delete its folder and sign-in."
              : "Its folder stays on your computer.")
          let alert = UIAlertController(
            title: "Remove " + item.label + "?", message: message, preferredStyle: .alert)
          for delete in item.managed ? [false, true] : [false] {
            alert.addAction(
              UIAlertAction(
                title: delete ? "Remove and Delete Folder" : "Remove Account", style: .destructive
              ) { [weak self] _ in
                self?.change(
                  "accounts.remove", p.merging(["deleteHome": delete]) { _, v in v }, back: true)
              })
          }
          alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
          present(alert, animated: true)
        })
    }
    if !actions.isEmpty { sections.append(Section(id: "changes", rows: actions)) }
    return sections
  }
}

private final class AccountAdvanced: AgentPage {
  var agent: AgentDirectory.Agent!
  var account: AgentDirectory.Account!
  var settings: AccountPage.Preferences?
  var cache: String { "settings." + agent.id + "." + account.id }
  var target: Input {
    var p = agent.target
    if agent.multiple { p["accountId"] = account.id }
    return p
  }
  override func read() async throws {
    if agent.runtimes != nil || agent.context != nil {
      settings = try await snapshot(
        AccountPage.Preferences.self, "models.settings", target, key: cache)
    }
  }
  override func offline() -> [Section] {
    guard let prefs = saved(AccountPage.Preferences.self, cache) else { return [] }
    var rows: [Row] = []
    if let runtimes = agent.runtimes {
      rows.append(
        row(
          "runtime", "Runtime", value: runtimes.first { $0.id == prefs.runtime }?.label ?? "Default"
        ))
    }
    if let context = agent.context {
      rows.append(
        row("window", "Context window", value: prefs.window.map(String.init) ?? "Default"))
      if context.compaction {
        rows.append(
          row(
            "compact", "Compact at",
            value: prefs.compact.map { $0 == "off" ? "Off" : $0 + "%" } ?? "Default"))
      }
    }
    return [Section(id: "advanced", rows: rows)]
  }
  override func content() -> [Section] {
    guard let a = agent else { return [] }
    let p = target
    var sections: [Section] = []
    if let settings {
      var options: [Row] = []
      if let choices = a.runtimes {
        options.append(
          line(
            "runtime", "Runtime", choices.first { $0.id == settings.runtime }?.label ?? "Default"
          ) { [weak self] in
            self?.choose(
              "Runtime", [("", "Default")] + choices.map { ($0.id, $0.label) },
              settings.runtime ?? ""
            ) { [weak self] value in
              self?.change("models.runtime", p.merging(["runtime": value]) { _, v in v })
            }
          })
      }
      if let context = a.context {
        let window = settings.window.map(String.init) ?? ""
        let compact = settings.compact ?? ""
        let save: (String, String) -> Void = { [weak self] value, percent in
          self?.change(
            "models.context", p.merging(["window": value, "compact": percent]) { _, v in v })
        }
        options.append(
          line("window", "Context window", window.isEmpty ? "Default" : window + " tokens") {
            [weak self] in
            self?.choose(
              "Context Window",
              [("", "Default")] + context.windows.map { (String($0), String($0) + " tokens") },
              window
            ) { save($0, compact) }
          })
        if context.compaction {
          var choices = [("", "Default")]
          if context.compactionOff { choices.append(("off", "Off")) }
          choices += (10...(context.latestCompactAt ?? 99)).map { (String($0), String($0) + "%") }
          options.append(
            line(
              "compact", "Compact at",
              compact.isEmpty ? "Default" : compact == "off" ? "Off" : compact + "%"
            ) { [weak self] in
              self?.choose("Compact At", choices, compact) { save(window, $0) }
            })
        }
      }
      sections.append(
        Section(
          id: "runtimeOptions", footer: "Running sessions keep their settings.", rows: options))
    }
    if a.apiKey == true {
      sections.append(
        Section(
          id: "key",
          rows: [
            row("key", "Set API Key") { [weak self] in
              self?.prompt("API key", secret: true) { [weak self] key in
                self?.change("accounts.key", p.merging(["key": key]) { _, v in v })
              }
            }
          ]))
    }
    return sections
  }
}

private final class ConnectionPage: AgentPage {
  let services = [
    ("openai", "OpenAI", "https://api.openai.com/v1", "openai-responses"),
    ("anthropic", "Anthropic", "https://api.anthropic.com/v1", "anthropic-messages"),
    ("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "openai-compatible"),
    ("kimi", "Kimi", "https://api.moonshot.ai/v1", "openai-compatible"),
    ("zai", "Z.ai", "https://api.z.ai/api/paas/v4", "openai-compatible"),
    ("custom", "Other", "", "openai-compatible"),
  ]
  var item: AgentDirectory.Connection?
  var service = 0
  var enabled = true
  let newID = UUID().uuidString
  let name = UITextField(), address = UITextField(), key = UITextField(), preferred = UITextField()
  var tested: [String]?
  override var watch: Bool { false }
  override func viewDidLoad() {
    super.viewDidLoad()
    title = item?.displayName ?? "Add Connection"
    service = services.firstIndex { $0.0 == item?.preset } ?? 0
    name.text = item?.displayName ?? services[service].1
    address.text = item?.baseUrl ?? services[service].2
    preferred.text = item?.defaultModel
    key.isSecureTextEntry = true
    enabled = item?.enabled ?? true
    address.keyboardType = .URL
    let bar = UIToolbar()
    bar.items = [
      .flexibleSpace(),
      UIBarButtonItem(
        systemItem: .done,
        primaryAction: UIAction { [weak self] _ in
          self?.view.endEditing(true)
        }),
    ]
    bar.sizeToFit()
    for field in [name, address, key, preferred] {
      field.inputAccessoryView = bar
      field.addAction(
        UIAction { [weak field] _ in field?.resignFirstResponder() }, for: .editingDidEndOnExit)
      field.autocorrectionType = .no
      field.autocapitalizationType = .none
      field.font = .app(.body, traits: traitCollection)
      field.adjustsFontForContentSizeCategory = true
      field.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    }
  }
  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    let inset = max(
      0, view.bounds.maxY - view.keyboardLayoutGuide.layoutFrame.minY - view.safeAreaInsets.bottom)
    if collectionView.contentInset.bottom != inset {
      collectionView.contentInset.bottom = inset
      collectionView.verticalScrollIndicatorInsets.bottom = inset
      if let focus = [name, address, key, preferred].first(where: { $0.isFirstResponder }) {
        collectionView.scrollRectToVisible(
          focus.convert(focus.bounds, to: collectionView).insetBy(dx: 0, dy: -24), animated: false)
      }
    }
  }
  override func updateProperties() {
    super.updateProperties()
    if !live { key.text = nil }
  }
  override func content() -> [Section] {
    let choice = services[service]
    var sections = [
      Section(
        id: "service",
        rows: [
          line("choice", "Service", choice.1) { [weak self] in
            guard let self else { return }
            choose("Service", services.map { ($0.0, $0.1) }, choice.0) { [weak self] next in
              guard let self, let i = services.firstIndex(where: { $0.0 == next }), i != service
              else { return }
              service = i
              name.text = services[i].1
              address.text = services[i].2
              key.text = nil
              reload()
            }
          },
          toggle("enabled", "Enabled", enabled) { [weak self] on in
            self?.enabled = on
            self?.reload()
          },
        ])
    ]
    for (label, field) in [
      ("Name", name), ("Address", address), ("Default model", preferred), ("API key", key),
    ] {
      field.accessibilityLabel = label
      field.placeholder = field === key && item?.credentialConfigured == true ? "Key saved" : label
      sections.append(
        Section(
          id: label, header: label,
          footer: field === key ? "Changing the address requires a new key." : nil,
          rows: [viewRow(label, field, insets: .init(top: 2, leading: 16, bottom: 2, trailing: 16))]
        ))
    }
    var rows = [
      buttonRow("save", "Save") { [weak self] in
        guard let self else { return }
        let input: Input = [
          "id": item?.id ?? newID, "name": name.text ?? "", "address": address.text ?? "",
          "model": preferred.text ?? "", "key": key.text ?? "", "preset": choice.0,
          "transport": choice.3, "enabled": enabled,
        ]
        key.text = nil
        change("accounts.connection", input, back: true)
      }
    ]
    if let item {
      rows.append(
        buttonRow("test", "Test Saved Connection") { [weak self] in
          struct Reply: Decodable {
            struct Model: Decodable { let id: String }
            let models: [Model]
          }
          self?.change("accounts.test", ["id": item.id]) { [weak self] data in
            self?.tested = (try? JSONDecoder().decode(Reply.self, from: data))?.models.map(\.id)
          }
        })
      rows.append(
        buttonRow("remove", "Remove Connection", destructive: true) { [weak self] in
          self?.confirm(
            "Remove " + item.displayName + "?",
            "This removes the saved key. Chats that use this connection cannot continue with it.",
            "Remove"
          ) { [weak self] in self?.change("accounts.delete", ["id": item.id], back: true) }
        })
    }
    sections.append(Section(id: "actions", rows: rows))
    if let tested {
      sections.append(
        Section(
          id: "models", header: "Connected · \(tested.count) models",
          rows: tested.enumerated().map { index, id in
            buttonRow("model\(index)", id) { [weak self] in self?.preferred.text = id }
          }))
    }
    return sections
  }
}

private final class DefaultModelsPage: AgentPage {
  struct DataSet: Decodable {
    struct Source: Decodable {
      struct Access: Decodable { let mode, title, detail: String }
      struct Model: Decodable {
        struct Tier: Decodable { let id, name: String }
        let id, displayName: String
        let reasoningEfforts: [String]
        let serviceTiers: [Tier]
      }
      let id, title: String
      let models: [Model]
      let mark, limit: String?
      let access: [Access]
      let choice: Defaults?
    }
    struct Defaults: Decodable {
      let model, effort, serviceTier: String?
      let approval: String
    }
    let current: String?
    let defaults: Defaults?
    let sources: [Source]
  }
  var sourceID: String?
  var data: DataSet?
  override func viewDidLoad() {
    if sourceID == nil { title = "New Chats" }
    super.viewDidLoad()
  }
  override func read() async throws {
    if sourceID == nil { title = "New Chats" }
    data = try await snapshot(DataSet.self, "models.choices", key: "choices")
  }
  override func offline() -> [Section] {
    guard let data = saved(DataSet.self, "choices") else { return [] }
    return layout(data)
  }
  override func content() -> [Section] {
    guard let data else { return [] }
    return layout(data)
  }
  private func layout(_ data: DataSet) -> [Section] {
    if data.sources.isEmpty {
      return [Section(id: "empty", rows: [noteRow("none", "No agents available.")])]
    }
    if sourceID == nil {
      let rows = data.sources.map { source in
        let d = source.choice
        let model = source.models.first { $0.id == d?.model }
        let effort = d?.effort.map { $0 == "xhigh" ? "Extra High" : $0.capitalized }
        let tier = model?.serviceTiers.first { $0.id == d?.serviceTier }?.name
        let access = source.access.first { $0.mode == (d?.approval ?? "ask") }?.title
        let summary = [model?.displayName ?? "Default model", effort, tier, access].compactMap {
          $0
        }.joined(separator: " · ")
        let limit = source.limit.flatMap { $0.hasPrefix("At limit") ? $0 : nil }
        return identity(
          "choice:" + source.id, source.title,
          [summary, limit].compactMap { $0 }.joined(separator: "\n"), mark: source.mark,
          checked: data.current == source.id
        ) { [weak self] in
          let page = DefaultModelsPage()
          page.sourceID = source.id
          page.title = source.title
          self?.push(page)
        }
      }
      return [Section(id: "choices", rows: rows)]
    }
    return data.sources.filter { $0.id == sourceID }.map { source in
      let d = source.choice ?? (data.current == source.id ? data.defaults : nil)
      let current = source.models.first { $0.id == d?.model }
      let base: Input = [
        "id": source.id, "model": current?.id ?? "", "approval": d?.approval ?? "ask",
        "effort": d?.effort ?? "", "tier": d?.serviceTier ?? "",
      ]
      let pick: (String, String, [(String, String)], String) -> Row = { id, title, list, value in
        let label = list.first { $0.0 == value }?.1 ?? "Default"
        guard self.live else { return self.row(source.id + id, title, value: label) }
        return self.row(source.id + id, title, value: label, disclosure: true) {
          [weak self] in
          self?.choose(title, list, value) { [weak self] next in
            var fields = base
            if id == "model" {
              fields["effort"] = ""
              fields["tier"] = ""
            }
            fields[id] = next
            self?.change("models.defaults", fields)
          }
        }
      }
      var rows = [
        pick(
          "model", "Model", [("", "Default")] + source.models.map { ($0.id, $0.displayName) },
          current?.id ?? "")
      ]
      if let current, !current.reasoningEfforts.isEmpty {
        rows.append(
          pick(
            "effort", "Effort",
            [("", "Default")] + current.reasoningEfforts.map { ($0, $0.capitalized) },
            d?.effort ?? ""))
      }
      if let current, !current.serviceTiers.isEmpty {
        rows.append(
          pick(
            "tier", "Service Tier",
            [("", "Default")] + current.serviceTiers.map { ($0.id, $0.name) }, d?.serviceTier ?? "")
        )
      }
      rows.append(
        pick(
          "approval", "Access", source.access.map { ($0.mode, $0.title) },
          d?.approval ?? "ask"))
      return Section(
        id: source.id, header: source.limit,
        rows: rows)
    }
  }
}

private final class BackgroundModelsPage: AgentPage {
  struct Options: Decodable {
    struct Choice: Decodable { let id, title: String }
    let choices: [Choice]
    let current: String
  }
  var choicesState: Options?
  override func viewDidLoad() {
    title = "Titles and Commit Messages"
    super.viewDidLoad()
  }
  override func offline() -> [Section] {
    guard let data = saved(Options.self, "background") else { return [] }
    return layout(data)
  }
  override func read() async throws {
    title = "Titles and Commit Messages"
    choicesState = try await snapshot(Options.self, "models.background", key: "background")
  }
  override func content() -> [Section] {
    guard let choicesState else { return [] }
    return layout(choicesState)
  }
  private func layout(_ choicesState: Options) -> [Section] {
    let all = [Options.Choice(id: "", title: "Automatic")] + choicesState.choices
    return [
      Section(
        id: "choices",
        rows: all.enumerated().map { index, item in
          let value = choicesState.current == item.id ? "Selected" : nil
          if !live { return row("item" + String(index), item.title, value: value) }
          return row("item" + String(index), item.title, value: value) { [weak self] in
            self?.change("models.backgroundSet", ["id": item.id])
          }
        })
    ]
  }
}

private final class SetupTerminalPage: UIViewController {
  struct Link: Decodable {
    let generation: Int
    let online: Bool
  }
  struct Batch: Decodable {
    let columns, rows, offset: Int
    let data: String
    let ended, missing, reset: Bool
    let exitCode: Int?
  }
  var terminalID = ""
  let model = AppModel.shared
  let owner = AppModel.shared.link?.cacheOwner ?? ""
  let terminal = TerminalView()
  let keys = TerminalKeys()
  var token = ""
  var generation = -1
  var visible = false
  var ended = false
  var reader: Task<Void, Never>?
  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    view.addSubview(keys)
    view.addSubview(terminal)
    terminal.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      terminal.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      terminal.leadingAnchor.constraint(
        equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 8),
      terminal.trailingAnchor.constraint(
        equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -8),
      terminal.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
    ])
    terminal.tapped = { [weak self] url in
      if let url {
        guard url.scheme == "https", let host = url.host,
          !["localhost", "::1", "[::1]"].contains(host), !host.hasPrefix("127."), url.user == nil,
          url.password == nil
        else {
          self?.showProblem("Open this address on your computer.")
          return
        }
        UIApplication.shared.open(url)
      } else {
        self?.keys.becomeFirstResponder()
      }
    }
    keys.send = { [weak self] text in
      guard let self, keys.ready else { return }
      var input = request("input")
      input["data"] = text
      model.send(input)
    }
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      title: "Stop",
      primaryAction: UIAction { [weak self] _ in
        guard let self, keys.ready else { return }
        Task {
          do { _ = try await self.model.request(self.request("close")) } catch {
            self.showProblem(error.localizedDescription)
          }
        }
      })
  }
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    visible = true
    connect()
  }
  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    visible = false
    leave()
  }
  override func updateProperties() {
    super.updateProperties()
    connect()
  }
  func request(_ verb: String) -> [String: Any] {
    [
      "type": "terminal." + verb, "owner": owner, "id": terminalID, "token": token,
      "generation": generation,
    ]
  }
  func leave() {
    if !token.isEmpty { model.send(["type": "terminal.leave", "token": token]) }
    token = ""
    keys.ready = false
    reader?.cancel()
    reader = nil
  }
  func connect() {
    guard visible, !ended else { return }
    guard model.link?.cacheOwner == owner, let link = model.area("terminal", as: Link.self),
      link.online
    else {
      leave()
      navigationItem.subtitle = "Disconnected · Input off"
      if model.link?.cacheOwner != owner { terminal.show(nil) }
      return
    }
    if generation == link.generation && reader != nil { return }
    leave()
    generation = link.generation
    token = UUID().uuidString
    let session = token
    navigationItem.subtitle = "Connecting…"
    reader = Task {
      do {
        _ = try await model.request(request("watch"))
        var offset = 0
        var grid: TerminalGrid?
        while token == session && !Task.isCancelled {
          var input = request("read")
          input["offset"] = offset
          let batch = try await model.request(Batch.self, input)
          guard token == session else { return }
          if grid == nil || batch.reset {
            grid = TerminalGrid(columns: batch.columns, rows: batch.rows)
          }
          guard let grid else { return }
          grid.resize(columns: batch.columns, rows: batch.rows)
          grid.feed(batch.data.utf8)
          offset = batch.offset
          let frame = grid.frame()
          terminal.show(frame)
          keys.application = frame.application
          keys.bracketed = frame.bracketed
          ended = batch.ended || batch.missing
          keys.ready = !ended
          navigationItem.rightBarButtonItem?.isEnabled = !ended
          navigationItem.subtitle =
            ended
            ? (batch.exitCode == 0 ? "Finished" : "Terminal closed") : "Tap to type or open a link"
          if ended {
            keys.resignFirstResponder()
            leave()
            return
          }
          try await Task.sleep(for: .milliseconds(16))
        }
      } catch {
        if token == session {
          navigationItem.subtitle = error.localizedDescription
          keys.ready = false
        }
      }
    }
  }
}

/// As on the desktop, keep the last three picks and the pins in selection order.
/// Names come from the live catalog so unavailable and hidden models disappear.
enum ModelHistory {
  static func key(_ source: String, _ model: String) -> String {
    "\(source.utf8.count):" + source + model
  }
  private static func list(_ owner: String, _ kind: String) -> [String] {
    UserDefaults.standard.stringArray(forKey: "models." + owner + "." + kind) ?? []
  }
  static func isPinned(_ owner: String, _ source: String, _ model: String) -> Bool {
    list(owner, "pins").contains(key(source, model))
  }
  static func toggle(_ owner: String, _ source: String, _ model: String) {
    let value = key(source, model)
    var pins = list(owner, "pins")
    if pins.contains(value) { pins.removeAll { $0 == value } } else { pins.append(value) }
    UserDefaults.standard.set(pins, forKey: "models." + owner + ".pins")
  }
  static func remember(_ owner: String, _ source: String, _ model: String) {
    let value = key(source, model)
    let recent = [value] + list(owner, "recent").filter { $0 != value }.prefix(2)
    UserDefaults.standard.set(Array(recent), forKey: "models." + owner + ".recent")
  }
  static func groups(_ owner: String, _ sources: [SourceView]) -> [(
    title: String, entries: [(SourceView, ModelView)]
  )] {
    var choices: [String: (SourceView, ModelView)] = [:]
    for source in sources {
      for model in source.models { choices[key(source.key, model.id)] = (source, model) }
    }
    return [("Pinned", "pins"), ("Recent", "recent")].map { title, kind in
      (title, list(owner, kind).compactMap { choices.removeValue(forKey: $0) })
    }
  }
}

/// Shared by limits, device activity, reminders and checkpoints. Calendar days
/// keep tomorrow correct on both sides of daylight saving changes.
extension Date {
  var appClock: String {
    let calendar = Calendar.current
    return String(
      format: "%02d:%02d", calendar.component(.hour, from: self),
      calendar.component(.minute, from: self))
  }

  var appTime: String {
    let calendar = Calendar.current
    let days =
      calendar.dateComponents(
        [.day], from: calendar.startOfDay(for: Date()), to: calendar.startOfDay(for: self)
      ).day ?? 0
    let time = appClock
    switch days {
    case 0: return time
    case 1: return "tomorrow " + time
    case -1: return "yesterday " + time
    case -6...6: return formatted(.dateTime.weekday(.wide))
    default:
      let date =
        // The year only where it could be another one: 3 January is clear at the end of December.
        abs(days) < 300
        ? formatted(.dateTime.day().month(.abbreviated))
        : formatted(.dateTime.day().month(.abbreviated).year())
      return date + " " + time
    }
  }
}

extension AgentPage {
  fileprivate typealias LimitWindow = AgentDirectory.Account.Window

  fileprivate func identity(
    _ id: String, _ name: String, _ detail: String, mark: String? = nil, hero: Bool = false,
    checked: Bool = false, warning: Bool = false, window: LimitWindow? = nil, caption: Bool = false,
    waiting: Bool = false, action: (() -> Void)? = nil
  ) -> Row {
    let left = showLeft
    let expired = window?.resetsAt.map { $0 <= Date().timeIntervalSince1970 * 1000 } ?? false
    let value = expired ? nil : window?.usedPercent
    let time = window?.resetsAt.map { Date(timeIntervalSince1970: $0 / 1000).appTime }
    let amount = value.map { used in
      used >= 100
        ? "At limit"
        : left ? "\(100-min(99,Int(used.rounded())))% left" : "\(min(99,Int(used.rounded())))% used"
    }
    let note = [amount, time.map { "resets " + $0 }].compactMap { $0 }.joined(separator: " · ")
    let key = [
      name, detail, mark ?? "", note, String(checked), String(warning), String(waiting),
      String(action != nil),
    ].joined(separator: "|")
    return Row(
      id: id, key: key,
      configure: { cell, traits in
        func label(
          _ text: String, _ style: UIFont.TextStyle, _ color: UIColor = .label,
          weight: UIFont.Weight = .regular
        ) -> UILabel {
          let v = UILabel()
          v.text = text
          v.font = .app(style, weight: weight, traits: traits)
          v.textColor = color
          v.numberOfLines = 0
          return v
        }
        let line = UIStackView()
        line.axis = .horizontal
        line.spacing = 13
        line.alignment = .center
        if let mark {
          let logo = ProviderMarkView()
          logo.tintColor = .label
          logo.mark = mark
          let size: CGFloat = hero ? 36 : 24
          logo.widthAnchor.constraint(equalToConstant: size).isActive = true
          logo.heightAnchor.constraint(equalToConstant: size).isActive = true
          line.addArrangedSubview(logo)
        }
        let main = UIStackView()
        main.axis = .vertical
        main.spacing = 4
        let title = label(name, hero ? .title2 : .body, weight: hero ? .bold : .medium)
        main.addArrangedSubview(title)
        if !detail.isEmpty {
          main.addArrangedSubview(
            label(detail, .subheadline, warning ? .systemOrange : .secondaryLabel))
        }
        if let value {
          let meter = UIProgressView(progressViewStyle: .default)
          meter.heightAnchor.constraint(equalToConstant: 4).isActive = true
          meter.progress = Float(left ? 1 - value / 100 : value / 100)
          meter.progressTintColor = value >= 90 ? .systemOrange : .label
          meter.trackTintColor = .tertiarySystemFill
          main.setCustomSpacing(8, after: main.arrangedSubviews.last!)
          main.addArrangedSubview(meter)
          if caption {
            let small = label(note, .footnote, value >= 100 ? .systemOrange : .secondaryLabel)
            small.font = small.font.monospacedDigits
            main.addArrangedSubview(small)
          }
        }
        line.addArrangedSubview(main)
        // The text column sets the measured height, including when there is no logo.
        line.heightAnchor.constraint(equalTo: main.heightAnchor).isActive = true
        main.heightAnchor.constraint(greaterThanOrEqualToConstant: hero ? 36 : 24).isActive = true
        if waiting {
          let activity = UIActivityIndicatorView(style: .medium)
          activity.startAnimating()
          line.addArrangedSubview(activity)
        }
        if checked {
          let tick = UIImageView(image: Tabler.image("check", size: 19))
          tick.tintColor = .label
          tick.setContentHuggingPriority(.required, for: .horizontal)
          line.addArrangedSubview(tick)
        } else if action != nil {
          cell.accessories = [.disclosureIndicator()]
        }
        line.isAccessibilityElement = true
        line.accessibilityLabel = [
          name, detail, amount == nil ? "" : note, checked ? "Used for new chats" : "",
          waiting ? "Waiting" : "",
        ].filter { !$0.isEmpty }.joined(separator: ". ")
        line.accessibilityTraits = action == nil ? .staticText : .button
        cell.contentConfiguration = EmbeddedConfiguration(
          view: line,
          insets: .init(
            top: hero ? 18 : 11, leading: 20, bottom: hero ? 18 : 11,
            trailing: action != nil && !checked ? 4 : 20))
      }, action: action)
  }

  fileprivate func agentRow(_ a: AgentDirectory.Agent, added: Bool = false) -> Row {
    let meter = a.agent == nil ? strongest(a.provider, a.active, known: a.meter) : nil
    return identity(
      "agent:" + a.id, a.title, a.standing(meter), mark: a.mark ?? "custom", checked: added && a.on,
      warning: a.problem != nil || (meter?.usedPercent ?? 0) >= 100, window: meter, caption: true
    ) { [weak self] in
      let page = ProviderPage()
      page.agent = a
      self?.push(page)
    }
  }

  fileprivate func primary(_ id: String, _ title: String, _ action: @escaping () -> Void) -> Row {
    let button = UIButton(type: .system)
    var config = UIButton.Configuration.filled()
    config.baseBackgroundColor = .label
    config.baseForegroundColor = .systemBackground
    config.title = title
    config.cornerStyle = .capsule
    config.contentInsets = .init(top: 12, leading: 20, bottom: 12, trailing: 20)
    button.configuration = config
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 46).isActive = true
    button.titleLabel?.numberOfLines = 0
    button.addAction(UIAction { _ in action() }, for: .touchUpInside)
    return viewRow(
      id, button, insets: .init(top: 8, leading: 20, bottom: 10, trailing: 20), version: title)
  }
}
