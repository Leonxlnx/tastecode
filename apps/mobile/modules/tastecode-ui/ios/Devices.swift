import UIKit

extension LinkView {
  var routeName: String {
    if let path, path != "Other" { return path }
    guard let host else { return "Unknown" }
    let parts = host.split(separator: ".")
    if parts.count == 4, parts.first == "100", let second = Int(parts[1]), (64...127).contains(second) {
      return "Tailscale"
    }
    return "Local network"
  }
}

final class DevicesController: FormController {
  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Devices"
  }

  override func sections() -> [Section] {
    guard let link = model.link else { return [] }
    let rows = (link.computers ?? []).map { computer in
      let active = computer.key == link.cacheOwner
      let detail = link.phase == .open ? "Connected · \(link.routeName)" : "Not connected"
      return subtitleRow(computer.key, computer.name, detail: active ? detail : "Switch to this computer",
        detailColor: active ? .workVerb : .secondaryLabel) { [weak self] in
          guard let self else { return }
          if active { self.push(ComputerController()) }
          else { self.model.send(["type": "computer.switch", "key": computer.key]) }
        }
    }
    return [
      Section(id: "devices", rows: rows),
      Section(id: "pair", rows: [
        buttonRow("add", "Add Computer") { [weak self] in self?.presentSheet(PairingController(rescan: true)) }
      ]),
    ]
  }
}

/// The paired computer: whether it answers, the keys that prove it is the one
/// you paired, and the way to forget it.
private final class ComputerController: FormController {
  override func sections() -> [Section] {
    let link = model.link
    let name = link?.computerName ?? "Computer"
    title = name
    var details: [String] = []
    let connected = link?.phase == .open
    if let link, connected {
      details.append(link.routeName)
      if let quality = link.quality { details.append(quality == "slow" ? "Slow" : "Fast") }
      if let since = link.since {
        let start = Date(timeIntervalSince1970: since / 1000)
        let when = start.appTime
        details.append("Since " + when)
      }
    } else if let issue = link?.issue {
      details.append(issue.message)
    }
    let heading = connected ? "Connected" : "Not connected"
    let detail = details.joined(separator: " · ")
    let summary = Row(id: "summary", key: heading + detail, configure: { cell, traits in
      var content = UIListContentConfiguration.subtitleCell()
      content.text = heading
      content.textProperties.font = .app(.title2, weight: .bold, traits: traits)
      content.textProperties.numberOfLines = 0
      content.secondaryText = detail
      content.secondaryTextProperties.font = .app(.subheadline, traits: traits)
      content.secondaryTextProperties.color = .secondaryLabel
      content.secondaryTextProperties.numberOfLines = 0
      content.textToSecondaryTextVerticalPadding = 6
      content.directionalLayoutMargins.top = 18
      content.directionalLayoutMargins.bottom = 18
      cell.contentConfiguration = content
    })
    var status = [summary]
    status.append(buttonRow("retry", "Reconnect") { [weak self] in self?.model.send(["type": "reconnect"]) })
    status.append(row("checkConnection", "Check Connection", disclosure: true) { [weak self] in
      self?.push(ConnectionHelp())
    })
    return [
      Section(id: "status", rows: status),
      Section(id: "name", rows: [
        row("name", "Name", value: name, disclosure: true) { [weak self] in self?.push(ComputerNameController()) },
        row("details", "Technical Details", disclosure: true) { [weak self] in self?.push(ConnectionDetails()) },
      ]),
      Section(id: "forget", rows: [
        buttonRow("forget", "Forget This Computer", destructive: true) { [weak self] in self?.forget(name) }
      ]),
    ]
  }

  private func forget(_ name: String) {
    let count = PhoneQueue.shared.items.count
    let unsent = count == 1 ? "1 unsent message" : "\(count) unsent messages"
    let lost = count == 0 ? "saved chats and drafts" : "saved chats, drafts and " + unsent
    let alert = UIAlertController(
      title: "Forget \(name)?", message: deviceCopy("This removes \(lost) from this phone. Chats on the computer stay."),
      preferredStyle: .alert)
    alert.addAction(UIAlertAction(title: "Cancel", style: .cancel))
    alert.addAction(UIAlertAction(title: "Forget", style: .destructive) { [weak self] _ in
      guard let self else { return }
      let model = self.model
      let window = self.view.window
      let owner = model.link?.cacheOwner
      self.navigationController?.dismiss(animated: true)
      Task {
        await ClosedAlerts.shared.forget()
        guard owner == model.link?.cacheOwner else { return }
        do {
          let removed = try await model.request(Bool.self, ["type": "forget", "owner": owner ?? ""])
          if !removed {
            let alert = UIAlertController(title: "Forgot \(name)", message: deviceCopy("Removal could not be confirmed. Remove this phone in Settings › Phone on \(name)."), preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default))
            window?.rootViewController?.present(alert, animated: true)
          }
        } catch { self.showProblem(error.localizedDescription) }
      }
    })
    present(alert, animated: true)
  }
}

/// Renames the computer on this phone only; an empty name goes back to the computer's own.
private final class ComputerNameController: FormController, UITextFieldDelegate {
  private let field = UITextField()
  private var originalOwner: String?

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Name"
    originalOwner = model.link?.cacheOwner
    field.text = model.link?.computerName ?? ""
    field.placeholder = model.link?.defaultName ?? "Name"
    field.returnKeyType = .done
    field.clearButtonMode = .whileEditing
    field.delegate = self
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    field.becomeFirstResponder()
  }

  override func viewWillDisappear(_ animated: Bool) {
    super.viewWillDisappear(animated)
    let name = (field.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    guard name != model.link?.computerName, model.link?.cacheOwner == originalOwner else { return }
    model.send(["type": "computer.rename", "name": name == model.link?.defaultName ? "" : name])
  }

  func textFieldShouldReturn(_ textField: UITextField) -> Bool {
    navigationController?.popViewController(animated: true)
    return false
  }

  override func sections() -> [Section] {
    field.font = .app(.body, traits: traitCollection)
    return [
      Section(
        id: "name",
        footer: model.link?.defaultName.map { deviceCopy("Only this phone uses this name. Leave it empty to use ") + $0 + "." },
        rows: [viewRow("field", field, insets: NSDirectionalEdgeInsets(top: 11, leading: 16, bottom: 11, trailing: 16))])
    ]
  }
}

private final class ConnectionDetails: FormController {
  override func sections() -> [Section] {
    title = "Technical Details"
    guard let link = model.link else { return [] }
    var rows = (link.hosts ?? []).enumerated().map { row("host-\($0.offset)", $0.element) }
    if let port = link.port { rows.append(row("port", "Port", value: String(port))) }
    return [
      Section(id: "addresses", header: "Addresses", rows: rows),
      Section(id: "keys", header: "Key fingerprints", rows: [
        row("computer", "Computer", value: link.computerKey ?? "", mono: true),
        row("phone", deviceCopy("This phone"), value: link.phoneKey, mono: true),
      ]),
    ]
  }
}
