import UIKit

struct GitRequestItem: Decodable {
  let repository, title, author, branch, baseName, state, group: String
  let number: Int
  let local: Bool
  var target: GitTarget { GitTarget(repository: repository, number: number) }
  var open: Bool { state == "Open" || state == "Draft" }
}

final class PullRequests: GitForm, UISearchResultsUpdating {
  private struct List: Decodable {
    let items: [GitRequestItem]
    let notice: String?
  }
  private let search = UISearchController(searchResultsController: nil)
  private var list: List?
  private var organize = "Status"
  private var drafts = true
  private var local = false
  private lazy var filters = UIBarButtonItem(image: Tabler.image("filter"), menu: UIMenu())

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Pull Requests"
    search.searchResultsUpdater = self
    search.obscuresBackgroundDuringPresentation = false
    search.searchBar.placeholder = "Title, repository, branch or author"
    navigationItem.searchController = search
    definesPresentationContext = true
    filters.accessibilityLabel = "Filter pull requests"
    navigationItem.rightBarButtonItems = [filters] + (navigationItem.rightBarButtonItems ?? [])
    updateFilters()
  }

  func updateSearchResults(for searchController: UISearchController) { reload() }

  private func updateFilters() {
    let groups = ["Status", "Repositories", "All"].map { name in
      UIAction(title: name, state: organize == name ? .on : .off) { [weak self] _ in
        self?.organize = name
        self?.updateFilters()
      }
    }
    filters.menu = UIMenu(children: [
      UIMenu(options: .displayInline, children: groups),
      UIAction(title: "Show Drafts", state: drafts ? .on : .off) { [weak self] _ in
        self?.drafts.toggle()
        self?.updateFilters()
      },
      UIAction(title: "Only from Your Projects", state: local ? .on : .off) { [weak self] _ in
        self?.local.toggle()
        self?.updateFilters()
      },
    ])
    reload()
  }

  override func loadGit() async throws {
    let data = try await model.request(["type": "git.list"])
    list = try await Task.detached { try JSONDecoder().decode(List.self, from: data) }.value
  }

  override func gitSections() -> [Section] {
    guard let list else { return [] }
    var sections = [Section]()
    if let notice = list.notice { sections.append(Section(id: "notice", rows: [noteRow("notice", notice)])) }
    let terms = (search.searchBar.text ?? "").lowercased().split(whereSeparator: \.isWhitespace)
    let matches = list.items.filter { item in
      guard (drafts || item.state != "Draft") && (!local || item.local) else { return false }
      let all = "\(item.title) \(item.target.name) \(item.branch) \(item.author)".lowercased()
      return terms.allSatisfy { all.contains($0) }
    }
    let grouped = Dictionary(grouping: matches) {
      organize == "Status" ? $0.group : organize == "Repositories" ? $0.repository : ""
    }
    var seen = Set<String>()
    let names = organize == "Status" ? ["Needs your review", "Yours", "Reviewed by you", "Waiting for the author", "Merged and closed"]
      : matches.map { organize == "All" ? "" : $0.repository }.filter { seen.insert($0).inserted }
    for name in names {
      guard var items = grouped[name] else { continue }
      if organize == "Repositories" { items = items.filter(\.open) + items.filter { !$0.open } }
      let rows = items.map { item in
        line(item.target.name, item.title, "\(item.target.name) · \(item.state) · \(item.author)") { [weak self] in
          self?.push(PullRequestScreen(target: item.target))
        }
      }
      sections.append(Section(id: "group" + name, header: name.isEmpty ? nil : name, rows: rows))
    }
    if sections.isEmpty { sections.append(Section(id: "empty", rows: [noteRow("empty", "No pull requests found.")])) }
    return sections
  }
}
