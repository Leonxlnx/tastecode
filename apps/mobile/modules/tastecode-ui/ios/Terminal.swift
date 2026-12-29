import UIKit

extension GroupHeaderView: UIContextMenuInteractionDelegate {
  func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
    configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
    guard let action = terminalMenu() else { return nil }
    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in
      UIMenu(children: [action])
    }
  }
}

final class TerminalScreen: UINavigationController {
  init(threadId: String?, projectPath: String) {
    super.init(rootViewController: TerminalController(threadId: threadId, projectPath: projectPath))
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }
}

private struct TerminalLink: Decodable, Equatable {
  let generation: Int
  let online: Bool
}

private struct TerminalOpened: Decodable {
  let terminalId: String
}

private struct TerminalOrigin: Decodable {
  let kind: String
  let name: String?

  var label: String? {
    switch kind {
    case "computer": return "This computer"
    case "here": return "This phone"
    case "phone": return name ?? "Another phone"
    default: return nil
    }
  }

  var notice: String? {
    switch kind {
    case "computer": return "Opened on the computer"
    case "phone": return "Opened on " + (name ?? "another phone")
    default: return nil
    }
  }
}

private struct TerminalDirectory: Decodable {
  struct Entry: Decodable {
    let terminalId: String
    let name: String
    let running: Bool
    let foreground: String?
    let openedOn: TerminalOrigin?
    let run: String?
  }
  let terminals: [Entry]
}

private struct TerminalScripts: Decodable {
  struct Script: Decodable {
    let name: String
    let run: String
    let does: String?
  }
  let scripts: [Script]
}

private struct TerminalBatch: Decodable, Sendable {
  let columns: Int
  let rows: Int
  let data: String
  let offset: Int
  let ended: Bool
  let missing: Bool
  let exitCode: Int?
  let reset: Bool
}

private actor TerminalParser {
  private var grid: TerminalGrid?
  private var truncated = false
  private var offset = 0

  func position() -> Int { offset }

  func apply(_ data: Data) throws -> (TerminalFrame, Int, Bool, String?, Bool) {
    let batch = try JSONDecoder().decode(TerminalBatch.self, from: data)
    let columns = batch.columns, rows = batch.rows
    if grid == nil || batch.reset { grid = TerminalGrid(columns: columns, rows: rows) }
    guard let grid else { throw ActionError(message: "The terminal could not open.") }
    grid.resize(columns: columns, rows: rows)
    grid.feed(batch.data.utf8)
    offset = batch.offset
    truncated = truncated || batch.reset
    let exit = batch.missing ? "Terminal no longer available" :
      batch.ended ? batch.exitCode.map { "Exited with code \($0)" } ?? "Terminal closed" : nil
    return (grid.frame(), offset, truncated, exit, batch.reset)
  }

  func copyText(at row: Int) -> (String, Int) {
    var text = ""
    var offset: Int?
    for (index, line) in (grid?.frame().lines ?? []).enumerated() {
      if index == row { offset = text.utf16.count }
      if line.wrapped { text += line.text }
      else { text += line.text.replacingOccurrences(of: #" +$"#, with: "", options: .regularExpression) + "\n" }
    }
    return (text, offset ?? text.utf16.count)
  }
}

private struct TerminalTab {
  let id: String
  let name: String
  let run: String?
  var ended = false
  var foreground: String?
  var caption: String?
  var openedOn: TerminalOrigin?

  func label(folder: String) -> String {
    if let run { return run }
    if let caption, !caption.isEmpty {
      // Shell titles often contain the entire absolute path.
      let short = caption.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init)
      if let short, !short.isEmpty, !caption.contains(" ") { return short }
      return String(caption.prefix(70))
    }
    return foreground ?? folder
  }
}

private final class TerminalController: UIViewController {
  private static var tabs: [String: [TerminalTab]] = [:]
  private static var selected: [String: String] = [:]
  private static var computer: String?
  private let model = AppModel.shared
  private let owner: String
  private let threadId: String?
  private let projectPath: String
  private var scope: String { threadId.map { "chat:" + $0 } ?? "project:" + projectPath }
  private var tabs: [TerminalTab] {
    get { Self.tabs[scope] ?? [] }
    set { Self.tabs[scope] = newValue }
  }
  private var current: TerminalTab? { tabs.first { $0.id == Self.selected[scope] } }
  private var parser = TerminalParser()
  private let terminal = TerminalView()
  private let keys = TerminalKeys()
  private let menuItem = UIBarButtonItem(title: "Terminals", menu: nil)
  private let add = UIBarButtonItem(image: Tabler.image("plus"), style: .plain, target: nil, action: nil)
  private let message = UILabel()
  private var link: TerminalLink?
  private var active = false, busy = false, started = false, ready = false
  private var token = ""
  private var refreshID = 0
  private var reading: Task<Void, Never>?, resizing: Task<Void, Never>?
  private var online: Bool { active && link?.online == true && model.link?.phase == .open && model.link?.cacheOwner == owner }

  init(threadId: String?, projectPath: String) {
    owner = AppModel.shared.link?.cacheOwner ?? ""
    self.threadId = threadId
    self.projectPath = projectPath
    super.init(nibName: nil, bundle: nil)
    if Self.computer != owner {
      Self.tabs.removeAll()
      Self.selected.removeAll()
      Self.computer = owner
    }
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Terminal"
    view.backgroundColor = .systemBackground
    navigationItem.leftBarButtonItem = closeItem()
    add.accessibilityLabel = "New Terminal"
    add.primaryAction = UIAction(title: "New Terminal", image: Tabler.image("plus")) { [weak self] _ in self?.open() }
    navigationItem.rightBarButtonItems = [add, menuItem]
    message.font = .app(.footnote, traits: traitCollection)
    message.adjustsFontForContentSizeCategory = true
    message.textColor = .secondaryLabel
    message.numberOfLines = 0
    message.textAlignment = .center
    view.addSubview(keys)
    for child in [terminal, message] {
      child.translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(child)
    }
    NSLayoutConstraint.activate([
      message.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      message.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 12),
      message.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -12),
      terminal.topAnchor.constraint(equalTo: message.bottomAnchor, constant: 6),
      terminal.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 8),
      terminal.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -8),
      terminal.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
    ])
    terminal.tapped = { [weak self] url in
      if let url { self?.visit(url) } else { self?.keys.becomeFirstResponder() }
    }
    terminal.selectText = { [weak self] row in self?.copyText(at: row) }
    terminal.resized = { [weak self] _, _ in self?.resize() }
    keys.send = { [weak self] text in self?.input(text) }
    controls()
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    active = true
    link = model.area("terminal", as: TerminalLink.self)
    connect()
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    active = false
    leave()
  }

  override func updateProperties() {
    super.updateProperties()
    let next = model.area("terminal", as: TerminalLink.self)
    let available = model.link?.phase == .open && model.link?.cacheOwner == owner
    if !available {
      link = nil
      leave()
      message.text = "Disconnected. Input is off."
      controls()
      if model.link?.cacheOwner != owner || model.link?.revoked == true {
        terminal.show(nil)
        dismiss(animated: true)
      }
    } else if next != link {
      link = next
      connect()
    }
  }

  private func connect() {
    guard active else { return }
    leave()
    controls()
    guard online else { message.text = "Disconnected. Input is off."; return }
    message.text = "Connecting…"
    refreshID += 1
    let id = refreshID
    Task {
      do {
        let directory = try await model.request(TerminalDirectory.self, request("list"))
        guard online, refreshID == id else { return }
        let previous = current?.id
        let live = directory.terminals.map {
          TerminalTab(id: $0.terminalId, name: $0.name, run: $0.run, ended: !$0.running,
            foreground: $0.foreground, openedOn: $0.openedOn)
        }
        let ids = Set(live.map(\.id))
        let ended = tabs.filter { !ids.contains($0.id) }.map {
          TerminalTab(id: $0.id, name: $0.name, run: $0.run, ended: true, openedOn: $0.openedOn)
        }
        tabs = live + ended.suffix(64)
        controls()
        if previous != nil && current != nil { watch() }
        else if let tab = live.first { select(tab.id) }
        else if !started && !busy { started = true; open() }
        else { message.text = "No terminal open" }
      } catch {
        if refreshID == id { message.text = error.localizedDescription }
      }
    }
  }

  private func request(_ verb: String) -> [String: Any] {
    var action: [String: Any] = ["type": "terminal." + verb, "owner": owner, "generation": link?.generation ?? -1,
      "token": token, "id": current?.id ?? "", "projectPath": projectPath,
      "columns": max(1, terminal.columns), "rows": max(1, terminal.rows)]
    if let threadId { action["threadId"] = threadId }
    return action
  }

  private var folder: String {
    projectPath.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? projectPath
  }

  private func controls() {
    keys.ready = online && ready && current?.ended == false && !busy
    add.isEnabled = online && !busy
    menuItem.isEnabled = online && !busy
    // One terminal needs no word: a count says there are more behind the button.
    menuItem.title = tabs.count > 1 ? String(tabs.count) : nil
    menuItem.image = tabs.count > 1 ? nil : Tabler.image("dots", size: 22)
    menuItem.accessibilityLabel = tabs.count > 1 ? "Terminals, \(tabs.count) open" : "Terminal options"
    var items: [UIMenuElement] = []
    let choices = UIDeferredMenuElement.uncached { [weak self] complete in
      guard let self, online else { complete([]); return }
      let selected = current?.id
      Task { @MainActor in
        let live = try? await self.model.request(TerminalDirectory.self, self.request("list"))
        guard self.online, selected == self.current?.id else { complete([]); return }
        let ordered = self.tabs.filter { $0.id == selected } + self.tabs.filter { $0.id != selected }
        let items = ordered.map { tab in
          let entry = live?.terminals.first { $0.terminalId == tab.id }
          let program = entry?.foreground ?? tab.foreground
          let label = tab.label(folder: self.folder)
          let detail = [tab.name, (entry?.openedOn ?? tab.openedOn)?.label, tab.ended ? "Exited" : program == label ? self.folder : program]
            .compactMap { $0 }.joined(separator: " · ")
          return UIAction(title: label, subtitle: detail, state: tab.id == selected ? .on : .off) {
            [weak self] _ in
            guard let self, online, tabs.contains(where: { $0.id == tab.id }) else { return }
            select(tab.id)
          }
        }
        complete(items)
      }
    }
    if !tabs.isEmpty { items.append(UIMenu(options: .displayInline, children: [choices])) }
    let scripts = UIDeferredMenuElement.uncached { [weak self] complete in
      guard let self, self.online else { complete([]); return }
      Task { @MainActor in
        do {
          let result = try await self.model.request(TerminalScripts.self, self.request("scripts"))
          guard self.online else { complete([]); return }
          if result.scripts.isEmpty {
            complete([UIAction(title: "No scripts found", attributes: .disabled) { _ in }])
            return
          }
          complete(result.scripts.map { script in
            let running = self.tabs.contains { !$0.ended && $0.run == script.run }
            return UIAction(title: script.name, subtitle: running ? "Running" : script.does ?? script.run) {
              [weak self] _ in self?.open(run: script.run, name: script.name)
            }
          })
        } catch { complete([UIAction(title: error.localizedDescription, attributes: .disabled) { _ in }]) }
      }
    }
    items.append(UIMenu(title: "Run a Script", image: Tabler.image("terminal-2"), children: [scripts]))
    items.append(UIAction(title: "Refresh Terminals") { [weak self] _ in self?.connect() })
    if let current {
      items.append(UIAction(title: "Select Text", image: Tabler.image("copy")) { [weak self] _ in self?.copyText() })
      if current.ended, let run = current.run {
        items.append(UIAction(title: "Run \(current.name) Again") { [weak self] _ in
          self?.open(run: run, name: current.name)
        })
      }
      if ready || current.ended {
        items.append(UIAction(title: "Close " + current.name, attributes: .destructive) { [weak self] _ in
          guard let self, let active = self.current, active.id == current.id else { return }
          self.close(active)
        })
      }
    }
    menuItem.menu = UIMenu(children: items)
  }

  private func open(run: String? = nil, name: String? = nil) {
    guard online && !busy else { return }
    refreshID += 1
    busy = true
    controls()
    var action = request("open")
    action["key"] = UUID().uuidString
    if let run { action["run"] = run }
    Task {
      defer { busy = false; controls() }
      do {
        let reply = try await model.request(TerminalOpened.self, action)
        guard model.link?.cacheOwner == owner else { return }
        var n = 1
        while tabs.contains(where: { $0.name == "Shell \(n)" }) { n += 1 }
        if !tabs.contains(where: { $0.id == reply.terminalId }) {
          if let run { tabs.removeAll { $0.ended && $0.run == run } }
          tabs.append(TerminalTab(id: reply.terminalId, name: name ?? "Shell \(n)", run: run))
        }
        select(reply.terminalId)
      } catch { showProblem(error.localizedDescription) }
    }
  }

  private func select(_ id: String?) {
    leave()
    Self.selected[scope] = id
    parser = TerminalParser()
    terminal.show(nil)
    controls()
    if current != nil && online { watch() }
    else { message.text = "No terminal open"; navigationItem.subtitle = nil; keys.resignFirstResponder() }
  }

  private func leave() {
    refreshID += 1
    reading?.cancel()
    resizing?.cancel()
    if !token.isEmpty { model.send(["type": "terminal.leave", "token": token]) }
    token = ""
    ready = false
    keys.ready = false
  }

  private func watch() {
    token = UUID().uuidString
    message.text = "Connecting…"
    navigationItem.subtitle = current?.label(folder: folder)
    let origin = current?.openedOn?.notice
    let session = token, parser = parser
    reading = Task { [weak self] in
      guard let self else { return }
      do {
        _ = try await model.request(request("watch"))
        var offset = await parser.position()
        while !Task.isCancelled && token == session {
          var action = request("read")
          action["offset"] = offset
          let data = try await model.request(action)
          guard token == session else { return }
          let result = try await parser.apply(data)
          guard token == session else { return }
          let (frame, next, truncated, exit, reset) = result
          if reset { terminal.show(nil) }
          offset = next
          render(frame)
          let notice = [origin, truncated ? "Earlier output is no longer available." : nil, exit].compactMap { $0 }.joined(separator: " ")
          if message.text != notice { message.text = notice }
          if !ready || exit != nil {
            ready = true
            if let i = tabs.firstIndex(where: { $0.id == current?.id }) { tabs[i].ended = exit != nil }
            controls()
            if exit != nil { keys.resignFirstResponder(); return }
            resize()
          }
          try await Task.sleep(for: .milliseconds(16))
        }
      } catch {
        if token == session && !Task.isCancelled {
          leave()
          message.text = error.localizedDescription
          controls()
        }
      }
    }
  }

  private func render(_ frame: TerminalFrame) {
    terminal.show(frame)
    keys.application = frame.application
    keys.bracketed = frame.bracketed
    guard let selected = Self.selected[scope], let index = tabs.firstIndex(where: { $0.id == selected }),
      tabs[index].caption != frame.title else { return }
    tabs[index].caption = frame.title
    navigationItem.subtitle = tabs[index].label(folder: folder)
  }

  private func resize() {
    guard online && ready && current?.ended == false else { return }
    resizing?.cancel()
    let session = token
    resizing = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(90))
      guard let self, !Task.isCancelled, session == token, online, ready else { return }
      do { _ = try await model.request(request("resize")) }
      catch { if token == session && current?.ended == false { message.text = error.localizedDescription } }
    }
  }

  private func input(_ text: String) {
    guard keys.ready && online && !text.isEmpty else { return }
    terminal.bottom()
    var action = request("input")
    action["data"] = text
    let session = token
    model.perform(action) { [weak self] error in
      if self?.token == session { self?.message.text = error }
    }
  }

  private func close(_ tab: TerminalTab) {
    guard online && !busy && current?.id == tab.id else { return }
    if tab.ended { remove(tab.id); return }
    let alert = UIAlertController(title: "Close \(tab.name)?",
      message: tab.label(folder: folder) + "\nThis stops the shell and any command running in it. Unsaved work may be lost.", preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Close Terminal", style: .destructive) { [weak self] _ in
      guard let self, online, ready, !busy, current?.id == tab.id else { return }
      busy = true
      controls()
      Task {
        defer { self.busy = false; self.controls() }
        do {
          _ = try await self.model.request(self.request("close"))
          self.remove(tab.id)
        } catch { self.showProblem(error.localizedDescription) }
      }
    })
    present(alert, animated: true)
  }

  private func remove(_ id: String) {
    tabs.removeAll { $0.id == id }
    select(tabs.last?.id)
  }

  private func copyText(at row: Int? = nil) {
    let source = parser
    let anchor = row ?? terminal.firstVisibleRow
    Task {
      let (text, offset) = await source.copyText(at: anchor)
      guard source === parser, online else { return }
      let sheet = UIViewController()
      sheet.title = "Select Text"
      let field = UITextView()
      field.isEditable = false
      field.isSelectable = true
      field.font = .monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .body).pointSize, weight: .regular)
      field.adjustsFontForContentSizeCategory = true
      field.text = text
      sheet.view = field
      sheet.navigationItem.leftBarButtonItem = sheet.closeItem()
      present(UINavigationController(rootViewController: sheet), animated: true) {
        field.scrollRangeToVisible(NSRange(location: offset, length: 0))
      }
    }
  }

  private func visit(_ url: URL) {
    guard let host = url.host?.lowercased(), ["https", "http"].contains(url.scheme?.lowercased() ?? "") else { return }
    if host == "localhost" || host.hasSuffix(".localhost") || host.hasPrefix("127.") ||
      ["0.0.0.0", "[::1]", "::1", "[::]"].contains(host) {
      showProblem("This address is on your computer. Open it there.")
    } else { UIApplication.shared.open(url) }
  }
}
