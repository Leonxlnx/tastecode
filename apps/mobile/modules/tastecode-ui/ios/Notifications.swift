import BackgroundTasks
import CryptoKit
import UIKit
import UserNotifications

struct AlertBatch: Decodable {
  struct Alert: Decodable {
    let id: String
    let kind: String
  }
  let initial: Bool
  let badge: Int
  let remove: [String]
  let post: [Alert]
}

@MainActor
final class ChatAlerts {
  static let shared = ChatAlerts()
  static var needs: String { "alerts.needs." + (AppModel.shared.link?.cacheOwner ?? "") }
  static var finished: String { "alerts.finished." + (AppModel.shared.link?.cacheOwner ?? "") }
  private var previous: String?
  private let identifier = "dev.tastecode.mobile.refresh"
  private let center = UNUserNotificationCenter.current()
  private var enabled: Bool {
    UserDefaults.standard.bool(forKey: Self.needs) || UserDefaults.standard.bool(forKey: Self.finished)
  }
  static var muteKey: String? { AppModel.shared.link?.cacheOwner.map { "alerts.muted." + $0 } }
  static var muted: Set<String> {
    guard let key = muteKey else { return [] }
    return Set(UserDefaults.standard.stringArray(forKey: key) ?? [])
  }
  func setMuted(_ id: String, muted: Bool) {
    guard let key = Self.muteKey else { return }
    var ids = Self.muted
    if muted { ids.insert(id); withdraw([id]) } else { ids.remove(id) }
    UserDefaults.standard.set(Array(ids), forKey: key)
  }
  private var paired = false
  private var count = 0
  var visible: String? {
    guard UIApplication.shared.applicationState == .active,
      let navigation = AppNavigation.current, navigation.presentedViewController == nil else { return nil }
    return (navigation.topViewController as? ChatController)?.threadId
  }

  func opened(_ id: String) {
    withdraw([id])
  }

  func linkChanged(_ link: LinkView) {
    let defaults = UserDefaults.standard
    if link.paired, previous != link.cacheOwner {
      for key in ["alerts.needs", "alerts.finished"] where defaults.object(forKey: key) != nil {
        defaults.set(defaults.bool(forKey: key), forKey: key + "." + (link.cacheOwner ?? ""))
        defaults.removeObject(forKey: key)
      }
    }
    if let previous, let computers = link.computers,
      !computers.contains(where: { $0.key == previous }) || (link.revoked == true && previous == link.cacheOwner) {
      if previous != link.cacheOwner {
        for prefix in ["alerts.needs.", "alerts.finished.", "alerts.muted."] {
          defaults.removeObject(forKey: prefix + previous)
        }
      }
      center.getDeliveredNotifications { delivered in
        let remove = delivered.filter { $0.request.content.userInfo["computer"] as? String == previous }
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: remove.map { $0.request.identifier })
      }
    }
    if !link.pairing { previous = link.cacheOwner }
    ClosedAlerts.shared.link(link)
    paired = link.paired && link.phase != .refused
    if paired {
      SystemEntry.flush()
    } else {
      SystemEntry.reset()
      count = 0
      if link.computers?.isEmpty == true {
        center.removeAllPendingNotificationRequests()
        center.removeAllDeliveredNotifications()
      }
      preferencesChanged()
    }
  }

  private func withdraw(_ ids: [String]) {
    guard !ids.isEmpty else { return }
    guard let marker = ClosedAlerts.marker else { return }
    let pair = SharedAlert.read(marker)
    let ids = ids + ids.map { marker + "." + $0 } + ids.compactMap { pair?.identifier($0) }
    center.removePendingNotificationRequests(withIdentifiers: ids)
    center.removeDeliveredNotifications(withIdentifiers: ids)
  }

  func preferencesChanged() {
    center.setBadgeCount(enabled && paired ? count : 0)
    if !enabled || !paired {
      BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: identifier)
    }
    if let owner = AppModel.shared.link?.cacheOwner {
      center.getDeliveredNotifications { notifications in
        let remove = notifications.compactMap { notification -> String? in
          let request = notification.request
          guard request.content.userInfo["computer"] as? String == owner, let key = request.content.userInfo["switch"] as? String,
            !UserDefaults.standard.bool(forKey: key) else { return nil }
          return request.identifier
        }
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: remove)
      }
    }
  }

  private var delivery: Task<Void, Never>?
  func apply(_ batch: AlertBatch) {
    guard paired, let owner = AppModel.shared.link?.cacheOwner, let marker = ClosedAlerts.marker else { return }
    let chats = AppModel.shared.chats.chats.filter { !$0.archived && $0.wakeAt == nil }
    SystemEntry.flush()
    SystemEntry.shortcuts(chats)
    count = batch.badge
    let earlier = delivery
    delivery = Task {
      await earlier?.value
      guard paired, marker == ClosedAlerts.marker else { return }
      if batch.initial {
        // iOS may still show requests that the desktop answered while we were away.
        let delivered = await center.deliveredNotifications()
        guard marker == ClosedAlerts.marker else { return }
        withdraw(delivered.compactMap { notification in
          let request = notification.request
          guard request.content.userInfo["pairing"] as? String == marker else { return nil }
          let id = request.content.userInfo["chat"] as? String ?? request.identifier
          guard let chat = chats.first(where: { $0.id == id }) else { return request.identifier }
          let kind = request.content.userInfo["kind"] as? String
          let current = chat.state == .idle ? "finished" : chat.state.rawValue
          return kind == current ? nil : request.identifier
        })
      }
      let remote = ClosedAlerts.shared.ready && UIApplication.shared.applicationState != .active
      let posts = Set(batch.post.map(\.id))
      withdraw(batch.remove.filter { !remote || !posts.contains($0) })
      try? await center.setBadgeCount(enabled ? count : 0)
      guard !remote, !batch.post.isEmpty else { return }
      let pair = SharedAlert.read(marker)
      let muted = Self.muted
      for alert in batch.post where !muted.contains(alert.id) {
        let key = alert.kind == "finished" ? Self.finished : Self.needs
        guard marker == ClosedAlerts.marker, paired, UserDefaults.standard.bool(forKey: key), alert.id != visible,
          let chat = chats.first(where: { $0.id == alert.id }) else { continue }
        let content = UNMutableNotificationContent()
        content.title = String(chat.title.prefix(100))
        content.subtitle = AppModel.shared.link?.computerName ?? ""
        switch alert.kind {
        case "approval": content.body = "Needs your approval"
        case "input": content.body = "Needs your answer"
        case "failed": content.body = "Stopped with an error"
        default: content.body = "Chat finished"
        }
        // Group by project without exposing a checkout path in notification metadata.
        content.threadIdentifier = Data(SHA256.hash(data: Data((marker + chat.projectPath).utf8))).base64EncodedString()
        content.userInfo = ["computer": owner, "pairing": marker, "chat": chat.id, "event": UUID().uuidString, "switch": key, "kind": alert.kind]
        do {
          try await center.add(UNNotificationRequest(identifier: pair?.identifier(chat.id) ?? marker + "." + chat.id, content: content, trigger: nil))
          if owner == AppModel.shared.link?.cacheOwner, ClosedAlerts.shared.enabled {
            AppModel.shared.send(["type": "push.local", "owner": owner, "chat": chat.id, "kind": alert.kind])
          }
        } catch { continue }
      }
    }
  }

  // Expo starts React Native in scene(_:willConnectTo:), never on a headless
  // launch. Only a resident bridge has an inbox baseline and can do this read.
  private var registered = false
  private var refresh: BGTask?
  private var grace = UIBackgroundTaskIdentifier.invalid
  private var deadline: Task<Void, Never>?

  func register() {
    registered = BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
      MainActor.assumeIsolated { self.read(task) }
    }
  }

  private func schedule() {
    guard registered, paired, enabled else { return }
    let request = BGAppRefreshTaskRequest(identifier: identifier)
    request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
    try? BGTaskScheduler.shared.submit(request)
  }

  func background() {
    ClosedAlerts.shared.sync(front: false)
    guard paired else { return }
    SystemEntry.shortcuts(AppModel.shared.chats.chats)
    guard enabled, grace == .invalid, refresh == nil else { return }
    schedule()
    let app = UIApplication.shared
    grace = app.beginBackgroundTask(withName: "Chat alerts") {
      self.finish(false)
    }
    guard grace != .invalid else { return }
    // Read the budget after UIKit updates it. Reserve time for the JS close.
    deadline = Task {
      await Task.yield()
      let seconds = min(25, max(0, app.backgroundTimeRemaining - 3))
      try? await Task.sleep(for: .seconds(seconds))
      guard !Task.isCancelled else { return }
      _ = try? await AppModel.shared.request(["type": "alerts.pause"])
      if !Task.isCancelled { finish(true, pause: false) }
    }
  }

  private func read(_ task: BGTask) {
    guard paired, enabled, AppModel.shared.emit != nil, refresh == nil, grace == .invalid,
      UIApplication.shared.applicationState == .background else {
      task.setTaskCompleted(success: false)
      return
    }
    schedule()
    refresh = task
    task.expirationHandler = {
      Task { @MainActor in
        if self.refresh === task { self.finish(false) }
      }
    }
    deadline = Task {
      try? await Task.sleep(for: .seconds(20))
      if !Task.isCancelled, refresh === task { finish(false) }
    }
    Task {
      guard refresh === task else { return }
      let success = try? await AppModel.shared.request(Bool.self, ["type": "alerts.refresh"])
      await delivery?.value
      guard refresh === task else { return }
      _ = try? await AppModel.shared.request(["type": "alerts.pause"])
      if refresh === task { finish(success == true, pause: false) }
    }
  }

  private func finish(_ success: Bool, pause: Bool = true) {
    deadline?.cancel()
    deadline = nil
    if pause { AppModel.shared.send(["type": "alerts.pause"]) }
    refresh?.setTaskCompleted(success: success)
    refresh = nil
    if grace != .invalid {
      UIApplication.shared.endBackgroundTask(grace)
      grace = .invalid
    }
  }

  func active() {
    ClosedAlerts.shared.sync(front: true)
    finish(false, pause: false)
    if paired { AppModel.shared.send(["type": "alerts.resume"]) }
    if let visible { withdraw([visible]) }
  }
}

final class NotificationsController: FormController {
  private let closed = UISwitch()
  private let needs = UISwitch()
  private let finished = UISwitch()
  private var permission: UNAuthorizationStatus?

  override func viewDidLoad() {
    title = "Notifications"
    super.viewDidLoad()
    for (toggle, key, label) in [
      (needs, ChatAlerts.needs, "When a chat needs you"),
      (finished, ChatAlerts.finished, "When a chat finishes"),
    ] {
      toggle.isOn = UserDefaults.standard.bool(forKey: key)
      toggle.accessibilityLabel = label
      toggle.addAction(UIAction { [weak self, weak toggle] _ in
        guard let self, let toggle else { return }
        UserDefaults.standard.set(toggle.isOn, forKey: key)
        ChatAlerts.shared.preferencesChanged()
        if ClosedAlerts.shared.enabled {
          if !self.needs.isOn && !self.finished.isOn { ClosedAlerts.shared.set(false) }
          else { ClosedAlerts.shared.sync() }
        }
        self.reload()
        if toggle.isOn {
          Task {
            do {
              _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge])
            } catch {
              self.showProblem(error.localizedDescription)
            }
            self.readPermission()
            ChatAlerts.shared.preferencesChanged()
          }
        }
      }, for: .valueChanged)
    }
    closed.accessibilityLabel = "Also when Syntax is closed"
    closed.addAction(UIAction { [weak self] _ in
      guard let self else { return }
      ClosedAlerts.shared.set(self.closed.isOn)
      self.reload()
    }, for: .valueChanged)
    NotificationCenter.default.addObserver(self, selector: #selector(pushChanged),
      name: ClosedAlerts.changed, object: nil)
    NotificationCenter.default.addObserver(self, selector: #selector(readPermission),
      name: UIApplication.didBecomeActiveNotification, object: nil)
    readPermission()
  }

  @objc private func pushChanged() { reload() }

  @objc private func readPermission() {
    Task {
      permission = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
      reload()
    }
  }

  override func sections() -> [Section] {
    let push = ClosedAlerts.shared
    let denied = permission == .denied
    for (toggle, key) in [(needs, ChatAlerts.needs), (finished, ChatAlerts.finished)] {
      toggle.isEnabled = !denied && permission != nil
      toggle.isOn = !denied && UserDefaults.standard.bool(forKey: key)
    }
    var sections: [Section] = []
    if denied {
      sections.append(Section(id: "blocked", rows: [
        noteRow("denied", "Notifications are off in iOS. Allow them in Settings to get chat alerts."),
        buttonRow("settings", "Open iOS Settings") {
          if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
            UIApplication.shared.open(url) { opened in
              if !opened { LinkIssue.openSettings() }
            }
          }
        },
      ]))
    }
    sections.append(Section(id: "choices",
      rows: [
        toggleRow("needs", "When a chat needs you", toggle: needs),
        toggleRow("finished", "When a chat finishes", toggle: finished),
      ]))
    if push.available || (push.enabled && model.link?.phase != .open) {
      closed.isOn = !denied && push.enabled
      closed.isEnabled = !denied && (push.enabled || (push.available && (needs.isOn || finished.isOn)
        && [.authorized, .provisional, .ephemeral].contains(permission)))
      let note = push.enabled ? push.note : needs.isOn || finished.isOn
        ? "Keep Syntax open on your computer to get alerts while this app is closed."
        : "Choose an alert above first."
      sections.append(Section(id: "closed", footer: denied ? nil : note, rows: [
        toggleRow("closed", "Also when Syntax is closed", toggle: closed),
        row("sharing", "What this shares", disclosure: true) { [weak self] in
          self?.push(AlertSharing())
        },
      ]))
    }
    if permission == .provisional || permission == .ephemeral {
      sections.append(Section(id: "system", rows: [row("status", "iOS permission", value: "Limited")]))
    }
    sections.append(Section(id: "filter", footer: "Chat filters apply while Syntax is open.", rows: [
      row("chats", "Which chats", value: ChatAlerts.muted.isEmpty ? "All" : String(ChatAlerts.muted.count) + " muted",
        disclosure: true) { [weak self] in self?.push(ChatAlertChoices()) },

    ]))
    return sections
  }
}

private final class AlertSharing: FormController {
  override func viewDidLoad() {
    title = "What this shares"
    super.viewDidLoad()
  }

  override func sections() -> [Section] {
    [Section(id: "privacy", rows: [
      noteRow("service", "The delivery service can’t read your alerts. It sees your network address, your device, when each alert is sent, its approximate size and which alerts belong to the same chat."),
      noteRow("expiry", "Open Syntax and connect at least every 14 days. If you turn off alerts while offline, you may still get a generic alert for up to 14 days."),
    ])]
  }
}

private final class ChatAlertChoices: FormController {
  override func sections() -> [Section] {
    title = "Chat Alerts"
    guard ChangeUI.listLive, ChatAlerts.muteKey != nil else {
      return [Section(id: "offline", rows: [noteRow("offline", "Connect to choose chats.")])]
    }
    let muted = ChatAlerts.muted
    // Quiet chats send nothing, and there can be thousands: only the muted ones are listed.
    let rows = model.chats.chats.filter {
      muted.contains($0.id) || (!$0.archived && $0.quiet != true && $0.wakeAt == nil)
    }.map { chat in
      let control = UISwitch()
      control.isOn = !muted.contains(chat.id)
      control.accessibilityLabel = chat.title
      let owner = ChatAlerts.muteKey
      control.addAction(UIAction { [weak control] _ in
        guard ChangeUI.listLive, owner == ChatAlerts.muteKey, let control else { return }
        ChatAlerts.shared.setMuted(chat.id, muted: !control.isOn)
      }, for: .valueChanged)
      var result = toggleRow(chat.id, chat.title, toggle: control)
      result.key += String(control.isOn)
      return result
    }
    return [Section(id: "chats", rows: rows.isEmpty ? [noteRow("empty", "No active chats.")] : rows)]
  }
}
