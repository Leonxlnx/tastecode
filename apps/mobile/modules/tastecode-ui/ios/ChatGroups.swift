import Foundation

/// Keep names short until two folders would otherwise look identical.
func projectHints(_ projects: [(name: String, path: String)]) -> [String: String] {
  var hints: [String: String] = [:]
  for group in Dictionary(grouping: projects, by: { $0.name }).values where group.count > 1 {
    let paths = group.map { $0.path.split { $0 == "/" || $0 == "\\" } }
    var depth = 1
    while depth < (paths.map(\.count).max() ?? 0),
      Set(paths.map { $0.suffix(depth) }).count < paths.count { depth += 1 }
    for (project, parts) in zip(group, paths) {
      let suffix = parts.suffix(depth)
      let hint = suffix.last.map(String.init) == project.name ? suffix.dropLast() : suffix
      hints[project.path] = hint.isEmpty ? project.path : hint.joined(separator: "/")
    }
  }
  return hints
}

enum Route: Hashable {
  case chat(String)
  case newChat(project: String?, text: String? = nil)
}

/// A run of chats under one heading: the ones that need you, pinned ones, then
/// one group per project in the order its newest chat comes, so a row never
/// has to repeat its project.
struct ChatGroup {
  let title: String
  let chats: [ChatView]
  /// Only projects fold away; what is pinned or needs you always shows.
  let foldable: Bool
  /// Chats without a project each work in a different folder but share one heading.
  var projectPath: String?

  /// `seen`: whether a chat was on screen here since its last activity.
  static func groups(_ chats: [ChatView], seen: (ChatView) -> Bool) -> [ChatGroup] {
    var pinned: [ChatView] = []
    var waiting: [ChatView] = []
    var order: [String?] = []
    var byProject: [String?: [ChatView]] = [:]
    for chat in chats {
      if chat.state.waitsForYou || (chat.state == .failed && !seen(chat)) {
        waiting.append(chat)
      } else if chat.pinned {
        pinned.append(chat)
      } else {
        let path = chat.projectName.isEmpty ? nil : chat.projectPath
        if byProject[path] == nil { order.append(path) }
        byProject[path, default: []].append(chat)
      }
    }
    var groups: [ChatGroup] = []
    if !waiting.isEmpty { groups.append(ChatGroup(title: "Needs You", chats: waiting, foldable: false)) }
    if !pinned.isEmpty { groups.append(ChatGroup(title: "Pinned", chats: pinned, foldable: false)) }
    let hints = projectHints(order.compactMap { path in
      guard let path, let first = byProject[path]?.first else { return nil }
      return (name: first.projectName, path: path)
    })
    for path in order {
      guard let rows = byProject[path], let first = rows.first else { continue }
      let title = path.map { first.projectName + (hints[$0].map { " · \($0)" } ?? "") } ?? "No project"
      groups.append(ChatGroup(title: title, chats: rows, foldable: true, projectPath: path))
    }
    return groups
  }
}

/// Which chats the list shows by what they are doing.
enum StatusFilter: CaseIterable {
  case all, needsYou, working, unread

  var title: String {
    switch self {
    case .all: return "Any Status"
    case .needsYou: return "Needs You"
    case .working: return "Working"
    case .unread: return "Unread"
    }
  }

  func includes(_ chat: ChatView, seen: Bool) -> Bool {
    switch self {
    case .all: return true
    case .needsYou: return chat.state.waitsForYou || (chat.state == .failed && !seen)
    case .working: return chat.state.isWorking
    case .unread: return chat.unread
    }
  }
}

/// "now", "4m", "2h", "Tue", "12 Oct": short enough for a row's edge.
func shortTime(_ date: Date, now: Date = .now) -> String {
  let minutes = Int(now.timeIntervalSince(date) / 60)
  if minutes < 1 { return "now" }
  if minutes < 60 { return "\(minutes)m" }
  let hours = minutes / 60
  if hours < 24 { return "\(hours)h" }
  if hours < 24 * 6 { return date.formatted(.dateTime.weekday(.abbreviated)) }
  return date.formatted(.dateTime.day().month(.abbreviated))
}
