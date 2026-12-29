import Foundation

struct SettingQuery {
  let words: [Substring]
  init(_ value: String) { words = value.lowercased().split(whereSeparator: \.isWhitespace) }
  func score(_ name: String, _ terms: String) -> Int? {
    let title = name.lowercased()
    let haystack = title + " " + terms.lowercased()
    guard words.allSatisfy({ haystack.contains($0) }) else { return nil }
    if title == words.joined(separator: " ") { return 0 }
    if words.allSatisfy({ title.contains($0) }) { return 1 }
    return words.allSatisfy { haystack.split(separator: " ").contains($0) } ? 2 : 3
  }
}

#if canImport(UIKit)
import UIKit

/// A page of grouped rows like the system's Settings, under optional headers
/// and footers. A page describes its rows in `sections()`; a row is drawn
/// again when what it shows changes.
class FormController: UIViewController, UICollectionViewDelegate {
  struct Section {
    var id: String
    var header: String?
    var footer: String?
    var rows: [Row]
  }

  struct Row {
    var id: String
    /// What the row shows, to tell when it needs drawing again.
    var key: String
    var configure: (UICollectionViewListCell, UITraitCollection) -> Void
    /// What a tap does; a row without one does not highlight.
    var action: (() -> Void)?
  }

  let model = AppModel.shared
  private(set) var collectionView: UICollectionView!
  private var dataSource: UICollectionViewDiffableDataSource<String, String>!
  private var current: [Section] = []
  var focusRow: String?

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    focusIfReady()
  }

  private func focusIfReady() {
    guard view.window != nil, let id = focusRow else { return }
    if id == "add", let add = navigationItem.rightBarButtonItem {
      focusRow = nil
      UIAccessibility.post(notification: .layoutChanged, argument: add)
      return
    }
    guard let path = dataSource.indexPath(for: id) else { return }
    focusRow = nil
    collectionView.scrollToItem(at: path, at: .centeredVertically, animated: false)
    collectionView.layoutIfNeeded()
    guard let cell = collectionView.cellForItem(at: path) else { return }
    UIAccessibility.post(notification: .layoutChanged, argument: cell)
    cell.isHighlighted = true
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.75) { [weak cell] in cell?.isHighlighted = false }
  }

  /// The page's rows as they should be now.
  func sections() -> [Section] { [] }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    navigationItem.largeTitleDisplayMode = .never
    let layout = UICollectionViewCompositionalLayout { [weak self] index, environment in
      var config = UICollectionLayoutListConfiguration(appearance: .plain)
      config.backgroundColor = .systemBackground
      config.showsSeparators = false
      config.headerTopPadding = index == 0 ? 0 : 10
      let section = self.flatMap { index < $0.current.count ? $0.current[index] : nil }
      config.headerMode = section?.header == nil ? .none : .supplementary
      config.footerMode = section?.footer == nil ? .none : .supplementary
      let list = NSCollectionLayoutSection.list(using: config, layoutEnvironment: environment)
      for item in list.boundarySupplementaryItems { item.pinToVisibleBounds = false }
      return list
    }
    collectionView = UICollectionView(frame: view.bounds, collectionViewLayout: layout)
    collectionView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    collectionView.backgroundColor = .systemBackground
    collectionView.delegate = self
    view.addSubview(collectionView)

    let cell = UICollectionView.CellRegistration<UICollectionViewListCell, String> { [weak self] cell, indexPath, _ in
      guard let self, let row = self.row(at: indexPath) else { return }
      cell.configurationUpdateHandler = { cell, state in
        var background = UIBackgroundConfiguration.clear()
        if state.isHighlighted || state.isSelected { background.backgroundColor = .tertiarySystemFill }
        cell.backgroundConfiguration = background
      }
      cell.accessories = []
      cell.accessibilityValue = nil
      row.configure(cell, self.traitCollection)
    }
    dataSource = UICollectionViewDiffableDataSource(collectionView: collectionView) { view, indexPath, id in
      view.dequeueConfiguredReusableCell(using: cell, for: indexPath, item: id)
    }
    let header = UICollectionView.SupplementaryRegistration<UICollectionViewListCell>(
      elementKind: UICollectionView.elementKindSectionHeader
    ) { [weak self] view, _, indexPath in
      guard let self, indexPath.section < self.current.count else { return }
      var content = UIListContentConfiguration.header()
      content.directionalLayoutMargins.top = indexPath.section == 0 ? 4 : 8
      content.directionalLayoutMargins.bottom = 4
      content.text = self.current[indexPath.section].header
      content.textProperties.font = content.textProperties.font.designed(self.traitCollection)
      content.textProperties.color = .workVerb
      view.contentConfiguration = content
    }
    let footer = UICollectionView.SupplementaryRegistration<UICollectionViewListCell>(
      elementKind: UICollectionView.elementKindSectionFooter
    ) { [weak self] view, _, indexPath in
      guard let self, indexPath.section < self.current.count else { return }
      var content = UIListContentConfiguration.footer()
      content.text = self.current[indexPath.section].footer
      content.textProperties.font = content.textProperties.font.designed(self.traitCollection)
      content.textProperties.color = .workVerb
      view.contentConfiguration = content
    }
    dataSource.supplementaryViewProvider = { view, kind, indexPath in
      kind == UICollectionView.elementKindSectionHeader
        ? view.dequeueConfiguredReusableSupplementary(using: header, for: indexPath)
        : view.dequeueConfiguredReusableSupplementary(using: footer, for: indexPath)
    }
    registerForTraitChanges([
      UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self, FontDesignTrait.self,
    ]) { (page: FormController, _: UITraitCollection) in
      page.reload(force: true)
    }
  }

  /// UIKit runs this again whenever what `sections()` reads changes, and on
  /// its own passes too, a touch on a switch among them.
  override func updateProperties() {
    super.updateProperties()
    reload()
  }

  /// Takes the rows from `sections()` and draws again only what changed:
  /// drawing a row again mid-touch would take its switch from under the finger.
  func reload(force: Bool = false) {
    guard isViewLoaded else { return }
    let next = sections()
    let before = Dictionary(current.flatMap(\.rows).map { ($0.id, $0.key) }, uniquingKeysWith: { first, _ in first })
    let shape = { (sections: [Section]) in
      sections.map { "\($0.id)|\($0.header ?? "-")|\($0.footer ?? "-")|\($0.rows.map(\.id))" }
    }
    let reshaped = shape(next) != shape(current)
    let hadSupplements = current.map { [$0.header != nil, $0.footer != nil] }
    let changed = next.flatMap(\.rows).filter { force || before[$0.id] != $0.key }.map(\.id)
    current = next
    guard force || reshaped || !changed.isEmpty else { return }
    var snapshot = NSDiffableDataSourceSnapshot<String, String>()
    for section in next {
      snapshot.appendSections([section.id])
      snapshot.appendItems(section.rows.map(\.id), toSection: section.id)
    }
    let kept = Set(dataSource.snapshot().itemIdentifiers)
    snapshot.reconfigureItems(changed.filter(kept.contains))
    if next.map({ [$0.header != nil, $0.footer != nil] }) != hadSupplements {
      collectionView.collectionViewLayout.invalidateLayout()
    }
    dataSource.apply(snapshot, animatingDifferences: view.window != nil && focusRow == nil) { [weak self] in
      self?.focusIfReady()
    }
    for kind in [UICollectionView.elementKindSectionHeader, UICollectionView.elementKindSectionFooter] {
      for indexPath in collectionView.indexPathsForVisibleSupplementaryElements(ofKind: kind) {
        guard indexPath.section < next.count,
          let view = collectionView.supplementaryView(forElementKind: kind, at: indexPath) as? UICollectionViewListCell,
          var content = view.contentConfiguration as? UIListContentConfiguration
        else { continue }
        let section = next[indexPath.section]
        content.text = kind == UICollectionView.elementKindSectionHeader ? section.header : section.footer
        content.textProperties.font = (kind == UICollectionView.elementKindSectionHeader
          ? UIListContentConfiguration.header() : UIListContentConfiguration.footer()).textProperties.font
          .designed(traitCollection)
        content.textProperties.color = .workVerb
        view.contentConfiguration = content
      }
    }
  }

  private func row(at indexPath: IndexPath) -> Row? {
    guard indexPath.section < current.count, indexPath.item < current[indexPath.section].rows.count else { return nil }
    return current[indexPath.section].rows[indexPath.item]
  }

  func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt indexPath: IndexPath) -> Bool {
    row(at: indexPath)?.action != nil
  }

  func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
    collectionView.deselectItem(at: indexPath, animated: true)
    row(at: indexPath)?.action?()
  }

  // MARK: Rows

  /// A name, with its icon in the text's colour and what it holds on the
  /// right; with an action, a row that opens something.
  func row(
    _ id: String, _ title: String, icon: String? = nil, value: String? = nil, mono: Bool = false, compact: Bool = false,
    disclosure: Bool = false, action: (() -> Void)? = nil
  ) -> Row {
    Row(id: id, key: "\(title)|\(icon ?? "")|\(value ?? "")|\(mono)|\(disclosure)", configure: { cell, traits in
      var content = traits.preferredContentSizeCategory.isAccessibilityCategory
        ? UIListContentConfiguration.subtitleCell() : UIListContentConfiguration.valueCell()
      if compact && !traits.preferredContentSizeCategory.isAccessibilityCategory {
        content.directionalLayoutMargins.top = 10
        content.directionalLayoutMargins.bottom = 10
      }
      content.secondaryTextProperties.numberOfLines = 0
      content.text = title
      content.textProperties.numberOfLines = 0
      content.textProperties.font = .app(.body, traits: traits)
      if let icon {
        content.image = Tabler.image(icon, size: compact ? 19 : 20)
        content.imageProperties.tintColor = compact ? .secondaryLabel : .label
        // Where a SwiftUI label in a form puts its icon and title.
        content.directionalLayoutMargins.leading += 2
        content.imageToTextPadding += 2
      }
      content.secondaryText = value
      content.secondaryTextProperties.font =
        mono
        ? .monospacedSystemFont(
          ofSize: UIFont.preferredFont(forTextStyle: .subheadline, compatibleWith: traits).pointSize, weight: .regular)
        : .app(.body, traits: traits)
      content.secondaryTextProperties.color = .workVerb
      cell.contentConfiguration = content
      if disclosure { cell.accessories = [.disclosureIndicator()] }
    }, action: action)
  }

  /// A name over a line of detail, opening something.
  func subtitleRow(
    _ id: String, _ title: String, detail: String, detailColor: UIColor = .workVerb, action: @escaping () -> Void
  ) -> Row {
    Row(id: id, key: "\(title)|\(detail)|\(detailColor)", configure: { cell, traits in
      var content = UIListContentConfiguration.subtitleCell()
      content.text = title
      content.textProperties.numberOfLines = 0
      content.textProperties.font = .app(.body, traits: traits)
      content.secondaryText = detail
      content.secondaryTextProperties.font = .app(.subheadline, traits: traits)
      content.secondaryTextProperties.color = detailColor
      content.textToSecondaryTextVerticalPadding = 2
      content.directionalLayoutMargins.top += 2
      content.directionalLayoutMargins.bottom += 2
      cell.contentConfiguration = content
      cell.accessories = [.disclosureIndicator()]
    }, action: action)
  }

  func mainButton(_ id: String, _ title: String, action: @escaping () -> Void) -> Row {
    var config = UIButton.Configuration.filled()
    config.baseBackgroundColor = .label
    config.baseForegroundColor = .systemBackground
    config.title = title
    config.cornerStyle = .capsule
    config.contentInsets = .init(top: 12, leading: 20, bottom: 12, trailing: 20)
    let button = UIButton(configuration: config, primaryAction: UIAction { _ in action() })
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 46).isActive = true
    button.titleLabel?.numberOfLines = 0
    return viewRow(id, button, insets: .init(top: 8, leading: 20, bottom: 10, trailing: 20), version: title)
  }

  /// Keep secondary actions in ink. Reserve red for losing work.
  func buttonRow(_ id: String, _ title: String, destructive: Bool = false, action: @escaping () -> Void) -> Row {
    Row(id: id, key: "\(title)|\(destructive)", configure: { cell, traits in
      var content = UIListContentConfiguration.cell()
      content.text = title
      content.textProperties.numberOfLines = 0
      content.textProperties.font = .app(.body, traits: traits)
      content.textProperties.color = destructive ? .systemRed : .label
      cell.contentConfiguration = content
    }, action: action)
  }

  /// A line of small print inside a section.
  func noteRow(_ id: String, _ text: String) -> Row {
    Row(id: id, key: text, configure: { cell, traits in
      var content = UIListContentConfiguration.cell()
      content.text = text
      content.textProperties.numberOfLines = 0
      content.textProperties.font = .app(.footnote, traits: traits)
      content.textProperties.color = .workVerb
      cell.contentConfiguration = content
    })
  }

  /// A switch beside a name.
  func toggleRow(_ id: String, _ title: String, toggle: UISwitch) -> Row {
    Row(id: id, key: title, configure: { cell, traits in
      var content = UIListContentConfiguration.cell()
      content.text = title
      content.textProperties.numberOfLines = 0
      content.textProperties.font = .app(.body, traits: traits)
      cell.contentConfiguration = content
      cell.accessories = [.customView(configuration: .init(customView: toggle, placement: .trailing()))]
    })
  }

  /// A row that holds a view of the page's own; a new `version` measures it again.
  func viewRow(_ id: String, _ content: UIView, insets: NSDirectionalEdgeInsets, version: String = "") -> Row {
    Row(id: id, key: version, configure: { cell, _ in
      cell.contentConfiguration = EmbeddedConfiguration(view: content, insets: insets)
    })
  }

  func push(_ page: UIViewController) {
    navigationController?.pushViewController(page, animated: true)
  }
}

/// A content configuration that shows one view the page keeps.
struct EmbeddedConfiguration: UIContentConfiguration {
  let view: UIView
  let insets: NSDirectionalEdgeInsets

  func makeContentView() -> UIView & UIContentView {
    EmbeddedContentView(configuration: self)
  }

  func updated(for state: UIConfigurationState) -> EmbeddedConfiguration { self }
}

private final class EmbeddedContentView: UIView, UIContentView {
  var configuration: UIContentConfiguration {
    didSet { embed() }
  }

  init(configuration: EmbeddedConfiguration) {
    self.configuration = configuration
    super.init(frame: .zero)
    embed()
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  private func embed() {
    guard let embedded = configuration as? EmbeddedConfiguration else { return }
    guard embedded.view.superview !== self else { return }
    subviews.forEach { $0.removeFromSuperview() }
    embedded.view.translatesAutoresizingMaskIntoConstraints = false
    addSubview(embedded.view)
    let insets = embedded.insets
    NSLayoutConstraint.activate([
      embedded.view.leadingAnchor.constraint(equalTo: leadingAnchor, constant: insets.leading),
      embedded.view.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -insets.trailing),
      embedded.view.topAnchor.constraint(equalTo: topAnchor, constant: insets.top),
      embedded.view.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -insets.bottom),
    ])
  }
}

extension UIFont {
  /// The same font in the typeface chosen in Settings.
  func designed(_ traits: UITraitCollection) -> UIFont {
    guard let design = traits[FontDesignTrait.self].systemDesign,
      let descriptor = fontDescriptor.withDesign(design)
    else { return self }
    return UIFont(descriptor: descriptor, size: pointSize)
  }
}

extension UIViewController {
  /// The cross that closes a sheet, as a bar button.
  func closeItem() -> UIBarButtonItem {
    let item = UIBarButtonItem(image: Tabler.image("x", size: 22), primaryAction: UIAction { [weak self] _ in
      self?.dismiss(animated: true)
    })
    item.accessibilityLabel = "Close"
    return item
  }
}

final class SettingsController: FormController, UISearchResultsUpdating {
  private let search = UISearchController(searchResultsController: nil)
  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Settings"
    navigationItem.rightBarButtonItem = closeItem()
    search.searchResultsUpdater = self
    search.obscuresBackgroundDuringPresentation = false
    search.searchBar.placeholder = "Search settings"
    navigationItem.searchController = search
    navigationItem.preferredSearchBarPlacement = .stacked
    navigationItem.searchBarPlacementAllowsToolbarIntegration = false
    navigationItem.hidesSearchBarWhenScrolling = false
    // The bar's blur ends halfway down the field: rows showed through its glass, behind the words.
    search.searchBar.searchTextField.backgroundColor = .secondarySystemBackground
    definesPresentationContext = true
  }
  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    if let sheet = navigationController?.sheetPresentationController, traitCollection.userInterfaceIdiom == .phone {
      sheet.selectedDetentIdentifier = .large
    }
    reload()
  }
  func updateSearchResults(for searchController: UISearchController) { reload() }

  private struct Page {
    let name: String
    let make: @MainActor () -> FormController
    var value: String?
    var terms: [(String, String, String)] = []
  }

  override func sections() -> [Section] {
    let online = model.link?.phase == .open
    let send = workPreferences.map { $0.whileWorking == "now" ? "Send now" : "Queue messages" }
    let alerts = [ChatAlerts.needs, ChatAlerts.finished].filter { UserDefaults.standard.bool(forKey: $0) }
    // Two accounts of one agent are one row on its page: a source's key ends in its account.
    let agents = Set(model.catalog.sources.map { source in
      let parts = source.key.split(separator: ":", omittingEmptySubsequences: false)
      return parts[0] + ":" + (parts.count > 1 ? parts[1] : "")
    }).count
    let groups: [(String, [Page])] = [
      ("", [
        Page(name: "General", make: { GeneralSettings() }, value: online ? send : "Offline", terms: [
          ("archive", "Archive quiet chats", "old days sidebar inbox classic never"),
          ("send", "Send while an agent works", "queue busy interrupt steer now message"),
          ("format", "Bullet lists as you type", "markdown formatting dashes bullets"),
          ("thinking", "Show thinking", "reasoning thoughts"),
          ("computerAlerts", "Computer alerts", "desktop notifications when a chat stops test sound"),
          ("desktop", "Only on your computer", "desktop"),
          ("window", "Tabs and shortcuts", "welcome steps keyboard keys close onboarding"),
          ("import", "Import chats", "history folders sessions"),
          ("browser", "Browser", "chrome extensions permissions cookies data microphone"),
          ("host", "Hosting", "headless device workflows remote checks invite"),
          ("access", "Computer use", "paths launch command harness permissions"),
          ("panic", "Stop everything", "panic interrupt all automation"),
        ]),
        Page(name: "Agents", make: { AgentSettings() }, value: online ? String(agents) : nil, terms: [
          ("addAgents", "Add agents", "accounts provider login sign in install"),
          ("updates", "Check for updates", "agent version"),
          ("newConnection", "API connections", "key endpoint service"),
          ("newDefaults", "New chats", "default models context hidden"),
          ("background", "Titles and commit messages", "background model"),
          ("reply", "Reply before working", "notes first"),
          ("other", "Use your other agents", "sub-agents delegate helpers"),
          ("spread", "Use your other accounts", "spread"),
          ("restart", "Go on after a restart", "resume continue"),
        ]),
        Page(name: "Projects", make: { ProjectSettings() }, value: online ? String(ChatLife.projects.count) : nil,
          terms: [("add", "Add project", "folder browse pin rename remove manage")]),
        Page(name: "Usage", make: { UsageScreen() }, value: online ? ((workPreferences.map { $0.limitDisplay == "remaining" } ?? UserDefaults.standard.bool(forKey: "usage.showLeft")) ? "Limits left" : "Limits used") : nil, terms: [
          ("display", "Plan limits", "quota percent used remaining left reset"),
          ("period", "History", "tokens cost spend period day month year"),
          ("refresh", "Refresh usage", "read"),
          ("rebuild", "Count again from the start", "rebuild"),
        ]),
      ]),
      ("Tools", [
        Page(name: "Saved Prompts", make: { SavedPrompts() }, terms: [("add", "New prompt", "slash templates snippets reuse")]),
        Page(name: "Schedules", make: { Schedules() }, terms: [("add", "New schedule", "cron timer daily time repeat steps webhook pause run automation")]),
        Page(name: "MCP Servers", make: { ToolSettings() }, terms: [
          ("source", "Connections", "agent account tools sign in reconnect reload remove edit"),
          ("add", "Add MCP server", "http address header token environment command"),
        ]),
        Page(name: "Skills", make: { let page = ToolSettings(); page.skills = true; return page }, terms: [
          ("source", "Agent skills", "commands instructions included enable disable"),
          ("install", "Install from a folder", "add skill.md"),
        ]),
        Page(name: "GitHub", make: { GitHubSettings() }, terms: [
          ("account", "GitHub account", "gh cli sign in login switch logout sign out"),
          ("requests", "Pull requests", "drafts review repositories projects filters pr"),
        ]),
      ]),
      ("This Device", [
        Page(name: "Devices", make: { DevicesController() }, value: model.link?.computerName,
          terms: [("add", "Add computer", "pair pairing qr unpair forget wifi link switch phone")]),
        Page(name: "Notifications", make: { NotificationsController() }, value: alerts.isEmpty ? "Off" : "On", terms: [
          ("needs", "Alerts", "when a chat needs you approval answer error"),
          ("finished", "When a chat finishes", "done stopped"),
          ("closed", "When Syntax is closed", "push background sharing"),
          ("chats", "Which chats", "mute silence"),
        ]),
        Page(name: "Appearance", make: { AppearanceController() }, value: AppearanceChoice.current.font.title, terms: [
          ("theme", "Light or dark", "theme mode color system night"),
          ("follow", "Text size", "larger smaller reading"),
          ("fonts", "Font", "typeface rounded serif mono"),
          ("bold", "Bold text", "weight"),
          ("wallpaper", "Background", "gradient wallpaper motion effect texture"),
        ]),
        Page(name: "About", make: { AboutController() },
          value: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
          terms: [("version", "Version", "build update mac windows computer log licenses source")]),
      ]),
    ]
    let query = SettingQuery(search.searchBar.text ?? "")
    let icons = [
      "General": "settings", "Agents": "robot", "Projects": "folder", "Usage": "chart-bar",
      "Saved Prompts": "quote", "Schedules": "history", "MCP Servers": "plug", "Skills": "tool",
      "GitHub": "brand-github", "Devices": "device-laptop",
      "Notifications": "bell", "Appearance": "palette", "About": "info-circle",
    ]
    func entry(_ page: Page, _ target: String? = nil, _ name: String? = nil) -> Row {
      row(page.name + "/" + (target ?? ""), name ?? page.name, icon: icons[page.name], value: name == nil ? page.value : page.name, compact: true, disclosure: true) { [weak self] in
        let desktop = target.map { ComputerOnlySettings.ids.contains($0) } ?? false
        let controller = desktop ? ComputerOnlySettings() : page.make()
        controller.title = desktop ? "Only on Your Computer" : page.name
        controller.focusRow = target
        self?.push(controller)
      }
    }
    if query.words.isEmpty {
      return groups.map { name, pages in
        Section(id: name, header: name.isEmpty ? nil : name, rows: pages.map { entry($0) })
      }
    }
    var ranked: [(Int, Row)] = []
    for page in groups.flatMap({ $0.1 }) {
      if let score = query.score(page.name, "") { ranked.append((score, entry(page))); continue }
      for (target, name, synonyms) in page.terms {
        if target == "newConnection" {
          guard online, let owner = model.link?.cacheOwner,
            UserDefaults.standard.bool(forKey: "agent.supportsConnections." + owner) else { continue }
        }
        if let score = query.score(name, page.name + " " + synonyms) {
          ranked.append((score, entry(page, target, name)))
        }
      }
    }
    if ranked.isEmpty && query.score("API key", "agent sign in") != nil {
      let details = online ? "Choose an agent and account to see its sign-in options." : "Connect to your computer to manage agent keys."
      return [Section(id: "matches", rows: [
        subtitleRow("agentKeys", "Agent sign-in", detail: details) { [weak self] in self?.push(AgentSettings()) }
      ])]
    }
    let results = ranked.sorted { $0.0 < $1.0 }.map { $0.1 }
    return [Section(id: "matches", rows: results.isEmpty ? [noteRow("empty", "No settings found.")] : results)]
  }
}

private final class AboutController: FormController {
  private struct Computer: Decodable { let serverVersion, platform: String; let protocolVersion: Int }
  private var computer: Computer?
  private var loading = false
  private var owner: String?
  private var errorText: String?
  override func updateProperties() {
    super.updateProperties()
    let key = model.link?.phase == .open ? model.link?.computerKey : nil
    guard owner != key else { return }
    owner = key
    computer = nil
    errorText = nil
    if key != nil { loadComputer() } else { reload() }
  }
  private func loadComputer() {
    let key = owner
    loading = true
    Task {
      do {
        let result = try await model.request(Computer.self, ["type": "automation.computer"])
        guard owner == key else { return }
        computer = result
      } catch {
        guard owner == key else { return }
        errorText = error.localizedDescription
      }
      loading = false
      reload()
    }
  }
  override func sections() -> [Section] {
    let info = Bundle.main
    var rows: [Row] = []
    if model.link?.phase != .open { rows.append(noteRow("offline", "Connect to see the computer version.")) }
    else if let computer {
      rows.append(row("server", computer.platform == "darwin" ? "Mac" : computer.platform == "win32" ? "Windows" : "Linux", value: computer.serverVersion))
      rows.append(row("protocol", "Protocol", value: String(computer.protocolVersion)))
    } else if let errorText, !loading {
      rows += [noteRow("error", errorText), buttonRow("retry", "Try Again") { [weak self] in self?.loadComputer() }]
    } else { rows.append(noteRow("loading", "Loading…")) }
    rows.append(noteRow("updates", "Check for updates, error logs and licenses in About on your computer."))
    return [
      Section(id: "about", header: "This Device", rows: [
        row("version", "Version", value: info.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""),
        row("build", "Build", value: info.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""),
      ]),
      Section(id: "computer", header: model.link?.computerName ?? "Computer", rows: rows),
    ]
  }
}
#endif
