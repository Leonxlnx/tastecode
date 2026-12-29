import Foundation

// What the phone's logic sends the screens, already worded. Mirrors
// `src/view/types.ts`; absent values arrive as null.

struct LinkView: Decodable, Equatable {
  enum Phase: String, Decodable { case idle, connecting, open, waiting, refused }

  struct Computer: Decodable, Equatable {
    let key: String
    let name: String
  }
  var computers: [Computer]?
  var since: Double?
  var path: String?
  var quality: String?
  var paired: Bool
  var pairing: Bool
  var computerName: String?
  var defaultName: String?
  var phase: Phase
  var host: String?
  var hosts: [String]?
  var port: UInt16?
  var issue: LinkIssue?
  var error: String?
  /// When the next attempt starts on its own (epoch ms), while waiting.
  var retryAt: Double?
  var computerKey: String?
  /// The computer removed this phone: nothing of it may stay here.
  var revoked: Bool?
  var cacheOwner: String?
  var phoneKey: String
}

enum ChatState: String, Codable {
  case idle, starting, working, queued, approval, input, failed

  var waitsForYou: Bool { self == .approval || self == .input }
  var isWorking: Bool { self == .starting || self == .working || self == .queued }
}

struct ChatView: Codable, Equatable, Identifiable {
  var waitingCount: Int?
  var waitingHere: Bool?
  var queuePaused: Bool?
  /// The computer set it aside after days without activity.
  var quiet: Bool?
  var id: String
  var title: String
  var projectPath: String
  var projectName: String
  var state: ChatState
  var unread: Bool
  var pinned: Bool
  var archived: Bool
  var wakeAt: Double?
  var requestPreview: String?
  var at: Double
  var branch: String?
  var sourceName: String
  /// Which provider logo the row shows, as the desktop names its marks.
  var mark: String
  var modelName: String?

  var date: Date { Date(timeIntervalSince1970: at / 1000) }
}

struct ProjectView: Codable, Equatable, Identifiable {
  var path: String
  var name: String
  var pinned: Bool
  var chats: Int

  var id: String { path }
}

struct ChatsView: Codable, Equatable {
  enum Status: String, Codable { case idle, loading, ready, error }

  var status: Status
  var error: String?
  var projects: [ProjectView]
  var chats: [ChatView]

  static let empty = ChatsView(status: .idle, error: nil, projects: [], chats: [])
}

struct EffortView: Decodable, Equatable, Identifiable {
  var id: String
  var label: String
}

struct TierView: Decodable, Equatable, Identifiable {
  var id: String
  var name: String
}

struct ModelView: Decodable, Equatable, Identifiable {
  var id: String
  var name: String
  var more: Bool
  var efforts: [EffortView]
  var tiers: [TierView]
}

struct AccessView: Decodable, Equatable, Identifiable {
  var mode: String
  var title: String
  var detail: String

  var id: String { mode }
}

struct SourceView: Decodable, Equatable, Identifiable {
  enum Status: String, Decodable { case loading, ready, error }

  var key: String
  var name: String
  var status: Status
  var images: Bool
  var models: [ModelView]
  var access: [AccessView]

  var id: String { key }
}

struct CatalogView: Decodable, Equatable {
  var status: ChatsView.Status
  var sources: [SourceView]

  static let empty = CatalogView(status: .idle, sources: [])

  func source(_ key: String?) -> SourceView? {
    sources.first { $0.key == key }
  }
}

struct SetupView: Decodable, Equatable {
  var sourceKey: String?
  var sourceName: String?
  /// The logo the desktop draws for the source.
  var mark: String?
  var model: String?
  var modelName: String?
  var effort: String?
  var effortLabel: String?
  var tier: String?
  var tierName: String?
  var access: String
  var accessTitle: String
  var images: Bool
  var switchable: Bool

  static let empty = SetupView(
    sourceKey: nil, sourceName: nil, mark: nil, model: nil, modelName: nil, effort: nil, effortLabel: nil,
    tier: nil, tierName: nil, access: "ask", accessTitle: "Ask first", images: true, switchable: true)
}

struct StepView: Codable, Equatable, Identifiable {
  enum Kind: String, Codable { case command, file, read, tool, agent, thinking, plan, note, other, run, edit, search, web }

  var id: String
  var kind: Kind?
  var icon: Kind?
  var mark: Kind { icon ?? kind ?? .other }
  var helperId: String?
  var mono: Bool?
  var note: String?
  var time: String?
  var since: Double?
  var opens: Bool?
  var hasBody: Bool?
  var title: String
  var detail: String?
  var added: Int?
  var removed: Int?
  var running: Bool
  var failed: Bool
}

struct CheckReport: Codable, Equatable {
  let action: String?
  let turnId: String
  let choice: String?
}

struct RowView: Codable, Equatable, Identifiable {
  enum Kind: String, Codable { case user, assistant, steps, notice, error, files }

  var key: String
  var kind: Kind
  var createdAt: Double?
  var stepStartedAt: Double?
  var text: String?
  var attachments: [String]?
  var streaming: Bool?
  var live: Bool?
  var settled: Bool?
  var summary: String?
  var duration: String?
  var failed: Bool?
  var steps: [StepView]?
  var runs: [StepRunView]?
  var waiting: Bool?
  var files: [WorkFile]?
  var turnId: String?
  var check: CheckReport?

  var id: String { key }
}

/// A settled group's steps in one run: a note, one call, or calls under a summary.
struct StepRunView: Codable, Equatable, Identifiable {
  var id: String
  var summary: String?
  var steps: [StepView]
}

struct ApprovalView: Decodable, Equatable, Identifiable {
  var kind: String?
  var path: String?
  var folder: String?
  var id: String
  var title: String
  var subject: String?
  var preview: String?
  var reason: String?
  var `where`: String?
}

struct OptionView: Decodable, Equatable, Hashable {
  var label: String
  var detail: String
}

struct QuestionView: Decodable, Equatable, Identifiable {
  var id: String
  var header: String
  var question: String
  var options: [OptionView]
  var multiple: Bool
  var other: Bool
  var secret: Bool
}

struct QuestionsView: Decodable, Equatable, Identifiable {
  var id: String
  var questions: [QuestionView]
}

struct QueuedView: Decodable, Equatable, Identifiable {
  var paths: [String]?
  var held: Bool?
  var id: String
  var text: String
  var images: Int
  var pending: Bool
}

struct PlanView: Decodable, Equatable, Hashable {
  var text: String
  var status: String
}

struct ChangesView: Decodable, Equatable {
  var files: Int
  var added: Int
  var removed: Int
}

struct ThreadMetaView: Decodable, Equatable {
  enum Status: String, Decodable { case loading, ready, error }

  var id: String
  var title: String
  var projectName: String?
  var projectPath: String?
  var pinned: Bool
  var archived: Bool
  var status: Status
  var error: String?
  var running: Bool
  /// The app the running turn runs in outside Syntax; only it can stop the turn.
  var elsewhere: String?
  var waiting: Bool
  var turnAction: TurnAction?
  var now: WorkNow?
  var hasOlder: Bool
  var loadingOlder: Bool
  var setup: SetupView
  var approval: ApprovalView?
  var questions: QuestionsView?
  var queue: [QueuedView]
  var canSteer: Bool
  var plan: [PlanView]
  var changes: ChangesView?
}

struct TurnAction: Decodable, Equatable {
  let turnId: String
  let undone: Bool
  let putBack: Bool
  let busy: Bool
}

struct WorkFile: Codable, Equatable {
  /// Old caches can predate the project list. They must open without JavaScript or a link.
  static func savedFolder(_ folder: String, root: String) -> String {
    guard !root.isEmpty else { return folder }
    let windows = root.hasPrefix("\\\\") || root.hasPrefix("//")
      || root.range(of: #"^[a-zA-Z]:[\\/]"#, options: .regularExpression) != nil
    func plain(_ value: String) -> String {
      if value.hasPrefix("/private/tmp/") || value.hasPrefix("/private/var/") || value == "/private/tmp" || value == "/private/var" {
        return String(value.dropFirst(8))
      }
      return value
    }
    func key(_ value: String) -> String {
      windows ? value.replacingOccurrences(of: "\\", with: "/").lowercased() : value
    }
    var base = key(plain(root))
    while base.hasSuffix("/") { base.removeLast() }
    let original = plain(folder)
    let target = key(original)
    if target == base { return "" }
    return target.hasPrefix(base + "/") ? String(original.dropFirst(base.count + 1)) : folder
  }

  let path: String
  let name: String
  let folder: String
  let added: Int
  let removed: Int
  let created: Bool
  let opens: Bool?
}

struct WorkNow: Decodable, Equatable {
  let words: String
  let since: Double
  let steps: Int
  let countText: String?
  // A ticking clock stays local. The shared duration examples also exercise steps.ts.
  static func duration(milliseconds: Double) -> String {
    let seconds = max(1, Int((milliseconds / 1000).rounded()))
    if seconds < 60 { return "\(seconds)s" }
    if seconds < 3600 { return "\(seconds / 60)m \(seconds % 60)s" }
    return "\(seconds / 3600)h \(seconds / 60 % 60)m"
  }
  let after: String?
}

struct ThreadDelivery {
  let id = UUID().uuidString
  private var retried = false
  func accepts(_ opening: String?) -> Bool { opening == id }
  mutating func needsRefresh(_ damaged: Bool) -> Bool {
    guard damaged, !retried else { return false }
    retried = true
    return true
  }
}

struct ThreadPatch: Decodable {
  var opening: String?
  var damaged = false
  var meta: ThreadMetaView
  var rows: [RowView]
  var order: [String]?
  var reset: Bool
}

extension ThreadPatch {
  private enum Keys: String, CodingKey { case opening, meta, rows, order, reset, key }

  init(from decoder: Decoder) throws {
    let patch = try decoder.container(keyedBy: Keys.self)
    opening = try patch.decodeIfPresent(String.self, forKey: .opening)
    meta = try patch.decode(ThreadMetaView.self, forKey: .meta)
    order = try patch.decodeIfPresent([String].self, forKey: .order)
    reset = try patch.decode(Bool.self, forKey: .reset)
    var list = try patch.nestedUnkeyedContainer(forKey: .rows)
    rows = []
    while !list.isAtEnd {
      let index = list.currentIndex
      let entry = try list.superDecoder()
      do { rows.append(try RowView(from: entry)) }
      catch {
        damaged = true
        // Only a full snapshot has a one-to-one order for a row missing its key.
        let key = try? entry.container(keyedBy: Keys.self).decode(String.self, forKey: .key)
        if let key = key ?? (reset && order?.indices.contains(index) == true ? order?[index] : nil) {
          rows.append(RowView(key: key, kind: .notice, text: "This step can't be shown"))
        }
      }
    }
  }
}

struct NewChatView: Decodable, Equatable {
  var projectPath: String?
  var projectName: String?
  var isolate: Bool
  var setup: SetupView

  static let empty = NewChatView(projectPath: nil, projectName: nil, isolate: false, setup: .empty)
}

// Answers to requests.

struct BrowsedFolder: Decodable, Equatable, Identifiable {
  var name: String
  var path: String
  var repository: Bool
  var added: Bool

  var id: String { path }
}

struct BrowseRoot: Decodable, Equatable, Identifiable {
  var name: String
  var path: String

  var id: String { path }
}

struct AttachedImage: Decodable {
  var mimeType: String
  var data: String
}

struct BrowseResult: Decodable, Equatable {
  var path: String
  var parent: String?
  var home: String
  var roots: [BrowseRoot]
  var folders: [BrowsedFolder]
  var truncated: Bool
}

struct DiffLine: Codable, Equatable {
  var oldLine: Int?
  var newLine: Int?
  var noNewlineAtEnd: Bool?
  var kind: String
  var text: String
}

struct DiffHunk: Decodable, Equatable, Identifiable {
  var decision: String?
  var id: String
  var header: String?
  var oldStart: Int
  var newStart: Int
  var lines: [DiffLine]
}

struct DiffFile: Decodable, Equatable, Identifiable {
  var decision: String?
  var path: String
  var previousPath: String?
  var status: String
  var binary: Bool
  var hunks: [DiffHunk]

  var id: String { path }
  var added: Int { hunks.reduce(0) { $0 + $1.lines.filter { $0.kind == "addition" }.count } }
  var removed: Int { hunks.reduce(0) { $0 + $1.lines.filter { $0.kind == "deletion" }.count } }
}

/// A queued prompt taken back to edit: its words and the pictures' paths.
struct TakenPrompt: Decodable {
  var text: String
  var attachments: [String]
}

struct SavedImage: Decodable {
  var path: String
}

struct StartedChat: Decodable {
  var threadId: String
}
