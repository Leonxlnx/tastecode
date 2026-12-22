import Foundation

enum Route: Hashable {
  case chat(String)
  case newChat(project: String?)
}

/// A run of chats under one heading: pinned ones, the ones that need you, then
/// one group per project in the order its newest chat comes, so a row never
/// has to repeat its project.
struct ChatGroup {
  /// A project by its folder: two can have the same name, or that of a group here.
  enum ID: Hashable {
    case pinned, needsYou
    case project(path: String)
  }

  let id: ID
  let title: String
  let chats: [ChatView]
  /// Only projects fold away; what is pinned or needs you always shows.
  let foldable: Bool

  /// `seen`: whether a chat was on screen here since its last activity.
  static func groups(_ chats: [ChatView], seen: (ChatView) -> Bool) -> [ChatGroup] {
    let pinned = chats.filter(\.pinned)
    let rest = chats.filter { !$0.pinned }
    // A question or approval waits until answered; a failure only until it is seen.
    let waiting = rest.filter { $0.state.waitsForYou || ($0.state == .failed && !seen($0)) }
    var groups: [ChatGroup] = []
    if !pinned.isEmpty { groups.append(ChatGroup(id: .pinned, title: "Pinned", chats: pinned, foldable: false)) }
    if !waiting.isEmpty {
      groups.append(ChatGroup(id: .needsYou, title: "Needs You", chats: waiting, foldable: false))
    }
    var order: [String] = []
    var byProject: [String: [ChatView]] = [:]
    for chat in rest where !waiting.contains(chat) {
      if byProject[chat.projectPath] == nil { order.append(chat.projectPath) }
      byProject[chat.projectPath, default: []].append(chat)
    }
    let names = order.compactMap { byProject[$0]?.first?.projectName }
    for path in order {
      guard let chats = byProject[path], let name = chats.first?.projectName else { continue }
      let shared = names.filter { $0 == name }.count > 1
      groups.append(
        ChatGroup(
          id: .project(path: path), title: shared ? withFolder(name, path: path) : name, chats: chats, foldable: true))
    }
    return groups
  }

  /// "work/app": the folder a project lies in tells two of the same name apart.
  /// The path is the computer's, so it may be a Windows one.
  private static func withFolder(_ name: String, path: String) -> String {
    guard let folder = path.split(whereSeparator: { $0 == "/" || $0 == "\\" }).dropLast().last else { return name }
    return "\(folder)/\(name)"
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

  func includes(_ chat: ChatView) -> Bool {
    switch self {
    case .all: return true
    case .needsYou: return chat.state.waitsForYou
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
