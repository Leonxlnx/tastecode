import UIKit

/// Part of the bar's stack, so the results can never obscure the insertion point.
final class CommandPicker: UIVisualEffectView, UITableViewDataSource, UITableViewDelegate {
  private struct Command: Decodable {
    let name: String
    let description: String
    let insert: String
  }
  private struct Answer: Decodable {
    let loading: Bool
    let commands: [Command]
  }
  private struct Query: Equatable {
    let word: String
    let range: NSRange
    let source: String
    let project: String
    let thread: String?
    let revision: Int
  }

  private static let margin: CGFloat = 7
  private let table = UITableView()
  private var height: NSLayoutConstraint!
  private var query: Query?
  private var answer: Answer?
  private var request: Task<Void, Never>?
  var choose: (NSRange, String) -> Void = { _, _ in }

  init() {
    super.init(effect: UIGlassEffect(style: .regular))
    cornerConfiguration = .corners(radius: .fixed(22))
    isHidden = true
    table.backgroundColor = .clear
    table.separatorStyle = .none
    table.dataSource = self
    table.delegate = self
    table.estimatedRowHeight = 54
    table.rowHeight = UITableView.automaticDimension
    table.register(UITableViewCell.self, forCellReuseIdentifier: "command")
    contentView.addPinned(table)
    height = heightAnchor.constraint(equalToConstant: 0)
    height.priority = .required - 1
    height.isActive = true
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { fatalError() }

  func close() {
    request?.cancel()
    query = nil
    answer = nil
    isHidden = true
  }

  func update(_ field: UITextView, source: String?, key: String) {
    let model = AppModel.shared
    let revision = model.commandRevision
    let thread = key.hasPrefix("new:") ? nil : key
    let caret = field.selectedRange
    guard field.isFirstResponder, caret.length == 0, field.markedTextRange == nil,
      let source, model.link?.phase == .open, caret.location > 0, caret.location <= field.textStorage.length
    else { return close() }
    let before = (field.text as NSString).substring(to: caret.location)
    let word = String(before.suffix(from: before.lastIndex(where: { $0.isWhitespace }).map { before.index(after: $0) }
      ?? before.startIndex))
    guard word.first == "/", let project = thread.map({ model.thread($0).meta?.projectPath }) ?? model.newChat.projectPath,
      !project.isEmpty else { return close() }
    // The whole word, also what stands after the caret: a pick replaces it, not half of it.
    let rest = (field.text as NSString).substring(from: caret.location).prefix { !$0.isWhitespace }
    let range = NSRange(
      location: caret.location - word.utf16.count, length: word.utf16.count + rest.utf16.count)
    let next = Query(word: word, range: range, source: source, project: project, thread: thread, revision: revision)
    guard query != next else { return }
    close()
    query = next
    request = Task { [weak self] in
      var action: [String: Any] = ["type": "commands.list", "before": word,
        "sourceKey": source, "projectPath": project]
      action["threadId"] = thread
      let result = try? await model.request(Answer.self, action)
      guard !Task.isCancelled, let self, self.query == next else { return }
      self.answer = result
      let count = self.rows
      let row = max(44, UIFont.app(.callout, traits: self.traitCollection).lineHeight
        + UIFont.app(.footnote, traits: self.traitCollection).lineHeight + Self.margin * 2 + 1)
      // Half a row at the bottom says there is more.
      self.height.constant = row * min(3.5, CGFloat(count))
      self.table.reloadData()
      self.table.setContentOffset(.zero, animated: false)
      self.isHidden = count == 0
    }
  }

  private var rows: Int { (answer?.commands.count ?? 0) + (answer?.loading == true ? 1 : 0) }

  func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { rows }

  func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
    let cell = tableView.dequeueReusableCell(withIdentifier: "command", for: indexPath)
    cell.backgroundColor = .clear
    var style = UIListContentConfiguration.subtitleCell()
    style.textProperties.font = .app(.callout, traits: traitCollection)
    style.textProperties.numberOfLines = 1
    style.textProperties.lineBreakMode = .byTruncatingMiddle
    style.secondaryTextProperties.font = .app(.footnote, traits: traitCollection)
    style.secondaryTextProperties.color = .secondaryLabel
    // Some descriptions are a paragraph; the list is for choosing, so each command keeps to one line.
    style.secondaryTextProperties.numberOfLines = 1
    style.textToSecondaryTextVerticalPadding = 1
    style.directionalLayoutMargins.top = Self.margin
    style.directionalLayoutMargins.bottom = Self.margin
    if let answer, indexPath.row < answer.commands.count {
      let item = answer.commands[indexPath.row]
      style.text = "/" + item.name
      style.secondaryText = item.description
      cell.accessibilityTraits = .button
    } else {
      style.text = "Loading commands…"
      cell.accessibilityTraits = .staticText
    }
    cell.contentConfiguration = style
    return cell
  }

  func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
    tableView.deselectRow(at: indexPath, animated: false)
    guard let query, let answer, indexPath.row < answer.commands.count else { return }
    close()
    choose(query.range, answer.commands[indexPath.row].insert)
  }
}
