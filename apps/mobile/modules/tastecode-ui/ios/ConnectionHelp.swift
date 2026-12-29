import Network
import UIKit

struct LinkIssue: Decodable, Equatable {
  enum Action: String, Decodable {
    case settings, retry, scan

    var title: String {
      switch self {
      case .settings: "Open Settings"
      case .retry: "Try Again"
      case .scan: "Scan New Code"
      }
    }
  }

  let title: String
  let message: String
  let action: Action

  @MainActor static func openSettings() {
    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
  }
}

/// Test just the listening port. No handshake, credentials or application
/// data, and no interaction with the connection carrying the person's chats.
final class ConnectionHelp: FormController {
  private var probes: [String: NWConnection] = [:]
  private var results: [String: String] = [:]
  private var hosts: [String] = []
  private var answered = Set<String>()

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "Check Connection"
    if navigationController?.viewControllers.first === self {
      navigationItem.rightBarButtonItem = UIBarButtonItem(
        systemItem: .done, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) })
    }
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    check()
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    cancel()
  }

  private func cancel() {
    for probe in probes.values { probe.cancel() }
    probes.removeAll()
  }

  private func check() {
    cancel()
    results.removeAll()
    answered.removeAll()
    hosts = []
    guard let link = model.link, let port = link.port, let endpoint = NWEndpoint.Port(rawValue: port) else {
      reload()
      return
    }
    for host in link.hosts ?? [] where probes[host] == nil {
      hosts.append(host)
      let probe = NWConnection(host: NWEndpoint.Host(host), port: endpoint, using: .tcp)
      probes[host] = probe
      let start = DispatchTime.now().uptimeNanoseconds
      probe.stateUpdateHandler = { [weak self, weak probe] state in
        let elapsed = (DispatchTime.now().uptimeNanoseconds - start) / 1_000_000
        MainActor.assumeIsolated {
          guard let self, let probe else { return }
          let result: String
          switch state {
          case .ready:
            guard self.probes[host] === probe else { return }
            self.answered.insert(host)
            result = "Answered · \(max(1, elapsed)) ms"
          case .waiting(let error), .failed(let error):
            if let path = probe.currentPath, path.status == .unsatisfied,
              path.unsatisfiedReason == .localNetworkDenied {
              result = "Local Network is off"
            } else if case .posix(.ECONNREFUSED) = error {
              result = "Not listening"
            } else if case .failed = state {
              result = "Unreachable"
            } else {
              return
            }
          default: return
          }
          self.finish(host, probe, result)
        }
      }
      probe.start(queue: .main)
      DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self, weak probe] in
        if let probe { self?.finish(host, probe, "No reply") }
      }
    }
    reload()
  }

  private func finish(_ host: String, _ probe: NWConnection, _ result: String) {
    guard probes[host] === probe else { return }
    probes[host] = nil
    probe.cancel()
    results[host] = result
    reload()
  }

  override func sections() -> [Section] {
    let allowed = !results.values.contains("Local Network is off")
    let reached = !answered.isEmpty || model.link?.phase == .open
    let checking = !probes.isEmpty
    var sections = [Section(id: "steps", header: model.link?.computerName, rows: [
      row("addressesSaved", "1. Saved addresses", value: hosts.isEmpty ? "Missing" : "Ready"),
      row("reachable", "2. Computer", value: reached ? "Reached" : !allowed ? "Access denied" : checking ? "Checking…" : "No reply"),
      row("secure", "3. Secure connection", value: model.link?.phase == .open ? "Verified" : !reached ? "Waiting" : model.link?.phase == .refused ? "Refused" : "Connecting…"),
    ])]
    if !allowed && !reached && model.link?.issue?.action != .settings {
      sections.append(Section(id: "permission", rows: [
        noteRow("localNetwork", "Turn on Local Network for Syntax in Settings."),
        buttonRow("settings", "Open Settings") { LinkIssue.openSettings() },
      ]))
    }
    if let issue = model.link?.issue {
      sections.append(Section(id: "help", header: issue.title, rows: [
        noteRow("reason", issue.message),
        buttonRow("action", issue.action.title) { [weak self] in
          guard let self else { return }
          switch issue.action {
          case .settings: LinkIssue.openSettings()
          case .retry: self.model.send(["type": "reconnect"])
          case .scan: self.presentSheet(PairingController(rescan: true))
          }
        },
      ]))
    }
    if model.link?.issue == nil, !hosts.isEmpty {
      let status: String
      if model.link?.phase == .open {
        status = "Connected to your computer"
      } else if !answered.isEmpty {
        status = "An address replied. Waiting for a secure connection."
      } else if !probes.isEmpty {
        status = "Checking saved addresses…"
      } else {
        status = "No reply. Wake your computer and open Syntax. Check that phone access is on."
      }
      sections.append(Section(id: "status", rows: [row("connection", status)]))
    }
    var rows = hosts.map { row("host-\($0)", $0, value: results[$0] ?? "Checking…") }
    if hosts.isEmpty { rows.append(noteRow("empty", "No addresses saved for this computer.")) }
    if probes.isEmpty && !hosts.isEmpty {
      rows.append(buttonRow("again", "Check Again") { [weak self] in self?.check() })
    }
    sections.append(Section(
      id: "addresses", header: "Addresses",
      footer: "A reply only means the port is open. Syntax checks the computer’s key separately.",
      rows: rows))
    sections.append(Section(id: "away", header: "Away from home", rows: [
      noteRow("sleep", "Wake the computer and open Syntax. If the Mac firewall asks, allow incoming connections for Syntax."),
      noteRow("tailscale", "Connect both devices to the same Tailscale network before pairing. Keep your computer awake with Syntax open."),
    ]))
    return sections
  }
}
