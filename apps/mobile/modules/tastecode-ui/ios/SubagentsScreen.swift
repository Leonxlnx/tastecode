import UIKit

final class SubagentsScreen: UINavigationController {
  init(threadId: String, subagentId: String?) {
    super.init(rootViewController: AgentList(threadId, selected: subagentId))
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }
}

private struct ChatAgent: Decodable {
  let id: String
  let itemId: String
  let title: String
  let detail: String?
  let summary: String?
  let state: String
  let readable: Bool
}

private final class AgentList: UITableViewController {
  private let id: String
  private var selected: String?
  private var agents: [ChatAgent] = []
  private var loading = false
  private var timer: Timer?

  init(_ id: String, selected: String?) {
    self.id = id
    self.selected = selected
    super.init(style: .plain)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Subagents"
    tableView.register(UITableViewCell.self, forCellReuseIdentifier: "agent")
    tableView.separatorStyle = .none
    navigationItem.leftBarButtonItem = UIBarButtonItem(systemItem: .close, primaryAction: UIAction { [weak self] _ in
      self?.dismiss(animated: true)
    })
    navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .refresh, primaryAction: UIAction { [weak self] _ in
      self?.load()
    })
    contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading()
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    load()
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    timer?.invalidate()
  }

  private func load() {
    guard !loading, ChangeUI.live(id) else { return }
    timer?.invalidate()
    loading = true
    navigationItem.rightBarButtonItem?.isEnabled = false
    Task {
      defer { loading = false; navigationItem.rightBarButtonItem?.isEnabled = true }
      do {
        let data = try await AppModel.shared.request(["type": "changes.agents", "threadId": id])
        agents = try await Task.detached { try JSONDecoder().decode([ChatAgent].self, from: data) }.value
        guard view.window != nil else { return }
        var config = UIContentUnavailableConfiguration.empty()
        config.text = "No Subagents"
        config.secondaryText = "Agents started by this chat appear here."
        contentUnavailableConfiguration = agents.isEmpty ? config : nil
        tableView.reloadData()
        if let selected, let agent = agents.first(where: { $0.itemId == selected || $0.id == selected }) {
          self.selected = nil
          open(agent)
          return
        }
        if agents.contains(where: { $0.state == "running" }) || AppModel.shared.thread(id).meta?.running == true {
          timer = Timer.scheduledTimer(withTimeInterval: 4, repeats: false) { [weak self] _ in
            Task { @MainActor in self?.load() }
          }
        }
      } catch {
        contentUnavailableConfiguration = nil
        showProblem(error.localizedDescription)
      }
    }
  }

  override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { agents.count }

  override func tableView(_ tableView: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell {
    let agent = agents[path.row]
    let cell = tableView.dequeueReusableCell(withIdentifier: "agent", for: path)
    var config = UIListContentConfiguration.subtitleCell()
    config.text = agent.title + " · " + agent.state.capitalized
    config.textProperties.font = .app(.body, weight: .medium, traits: traitCollection)
    config.secondaryText = [agent.detail, agent.summary].compactMap { $0 }.joined(separator: "\n")
    config.secondaryTextProperties.color = .secondaryLabel
    config.secondaryTextProperties.numberOfLines = 3
    cell.contentConfiguration = config
    cell.accessoryType = .disclosureIndicator
    cell.accessibilityTraits = .button
    return cell
  }

  override func tableView(_ tableView: UITableView, didSelectRowAt path: IndexPath) {
    tableView.deselectRow(at: path, animated: true)
    open(agents[path.row])
  }

  private func open(_ agent: ChatAgent) {
    navigationController?.pushViewController(AgentConversation(id, agent: agent), animated: !UIAccessibility.isReduceMotionEnabled)
  }
}

private final class AgentConversation: UIViewController {
  private struct Answer: Decodable { let rows: [RowView]; let omitted: Int?; let running: Bool }
  private let id: String
  private let agent: ChatAgent
  // A read-only store cannot send a reply to the parent or replace its row observer.
  private let store = ThreadStore(id: UUID().uuidString)
  private var loading = false
  private var timer: Timer?

  init(_ id: String, agent: ChatAgent) {
    self.id = id
    self.agent = agent
    super.init(nibName: nil, bundle: nil)
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = agent.title
    navigationItem.subtitle = agent.state.capitalized
    view.backgroundColor = .systemBackground
    guard agent.readable else { empty("This agent doesn’t keep its helpers’ conversations."); return }
    let transcript = TranscriptController(model: .shared, store: store, jumpToken: 0)
    addChild(transcript)
    view.addPinned(transcript.view)
    transcript.didMove(toParent: self)
    navigationItem.rightBarButtonItem = UIBarButtonItem(systemItem: .refresh, primaryAction: UIAction { [weak self] _ in
      self?.load()
    })
    contentUnavailableConfiguration = UIContentUnavailableConfiguration.loading()
    load()
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    timer?.invalidate()
  }

  private func empty(_ message: String) {
    var config = UIContentUnavailableConfiguration.empty()
    config.text = message
    config.secondaryText = [agent.detail, agent.summary].compactMap { $0 }.joined(separator: "\n\n")
    contentUnavailableConfiguration = config
  }

  private func load() {
    guard !loading, ChangeUI.live(id) else { return }
    timer?.invalidate()
    loading = true
    navigationItem.rightBarButtonItem?.isEnabled = false
    Task {
      defer { loading = false; navigationItem.rightBarButtonItem?.isEnabled = true }
      do {
        let data = try await AppModel.shared.request(["type": "changes.transcript", "threadId": id, "itemId": agent.itemId])
        let result = try await Task.detached { try JSONDecoder().decode(Answer.self, from: data) }.value
        guard var meta = AppModel.shared.thread(id).meta else { return }
        meta.id = store.id
        meta.title = agent.title
        meta.running = result.running
        meta.hasOlder = false
        meta.waiting = false
        meta.plan = []
        meta.approval = nil
        meta.questions = nil
        meta.queue = []
        meta.changes = nil
        navigationItem.subtitle = result.omitted.map { "\($0) earlier items omitted" } ?? (result.running ? "Running" : "Read Only")
        contentUnavailableConfiguration = nil
        if result.rows.isEmpty { empty("No conversation is available yet.") }
        store.apply(ThreadPatch(meta: meta, rows: result.rows, order: result.rows.map(\.key), reset: store.order.isEmpty))
        if result.running, navigationController?.topViewController === self {
          timer = Timer.scheduledTimer(withTimeInterval: 4, repeats: false) { [weak self] _ in
            Task { @MainActor in self?.load() }
          }
        }
      } catch {
        contentUnavailableConfiguration = nil
        showProblem(error.localizedDescription)
      }
    }
  }
}
