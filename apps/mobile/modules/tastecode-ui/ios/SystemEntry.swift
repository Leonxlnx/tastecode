import ExpoModulesCore
import UIKit
import UserNotifications

// Expo forwards cold and warm shortcuts to UIApplicationDelegate subscribers.
// Its scene delegate does not forward connectionOptions.notificationResponse.
@objc(TasteWindowScene)
public final class TasteWindowScene: UIWindowScene {
  public override init(session: UISceneSession, connectionOptions: UIScene.ConnectionOptions) {
    super.init(session: session, connectionOptions: connectionOptions)
    if let response = connectionOptions.notificationResponse {
      SystemEntry.receive(response)
    }
  }
}

struct SystemEntry: Decodable {
  var id: String?
  var project: String?
  var text: String?
  var pairing: String?
  var computer: String?
  @MainActor private static var switching: String?

  @MainActor private static var pending: SystemEntry?
  @MainActor private static var retry: Task<Void, Never>?
  @MainActor private static var lastResponse: String?

  @MainActor static func receive(_ response: UNNotificationResponse) {
    let info = response.notification.request.content.userInfo
    guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
    guard let id = info["chat"] as? String, let event = info["event"] as? String else {
      SystemEntry(id: "", pairing: "").open()
      return
    }
    let key = info["computer"] as? String
    let responseID = (key ?? "") + ":" + event
    guard responseID != lastResponse else { return }
    lastResponse = responseID
    SystemEntry(id: id, pairing: info["pairing"] as? String ?? "", computer: key).open()
  }

  @MainActor func open() {
    Self.switching = nil
    Self.pending = self
    Self.flush()
  }

  @MainActor static func reset() {
    if let key = pending?.computer, AppModel.shared.link?.computers?.contains(where: { $0.key == key }) == true {
      return
    }
    pending = nil
    switching = nil
    retry?.cancel()
    UIApplication.shared.shortcutItems = []
  }

  @MainActor static func flush() {
    let model = AppModel.shared
    guard let entry = pending, model.link?.paired == true,
      UIApplication.shared.applicationState == .active else { return }
    if let target = entry.computer, model.link?.cacheOwner != target {
      guard model.link?.computers?.contains(where: { $0.key == target }) == true else {
        pending = nil
        return
      }
      if switching != target {
        switching = target
        model.send(["type": "computer.switch", "key": target])
      }
      return
    }
    switching = nil
    // A native shortcut can arrive before UIKit mounts the React root.
    guard let navigation = AppNavigation.current, navigation.viewIfLoaded?.window != nil else {
      retry?.cancel()
      retry = Task {
        try? await Task.sleep(for: .milliseconds(100))
        if !Task.isCancelled { flush() }
      }
      return
    }
    if entry.id != nil, entry.computer != nil || entry.pairing == ClosedAlerts.marker,
      model.chats.status == .idle || model.chats.status == .loading { return }
    pending = nil
    if let id = entry.id {
      let listed = model.chats.chats.contains { $0.id == id && !$0.archived }
      guard entry.pairing.map({ acceptsAlertTap($0, current: ClosedAlerts.marker, listed: listed) }) ?? listed else {
        navigation.backToList()
        return
      }
      navigation.open(.chat(id))
    } else {
      navigation.open(.newChat(project: entry.project, text: entry.text))
    }
  }

  @MainActor static func shortcuts(_ chats: [ChatView]) {
    guard let marker = ClosedAlerts.marker, let link = AppModel.shared.link, let key = link.cacheOwner else { return }
    // Keep only three candidates, even for an inbox with thousands of chats.
    var recent: [ChatView] = []
    for chat in chats where !chat.archived && chat.wakeAt == nil {
      let index = recent.firstIndex {
        if chat.state.waitsForYou != $0.state.waitsForYou { return chat.state.waitsForYou }
        return chat.at > $0.at
      } ?? recent.count
      if index < 3 {
        recent.insert(chat, at: index)
        if recent.count > 3 { recent.removeLast() }
      }
    }
    UIApplication.shared.shortcutItems = [
      UIApplicationShortcutItem(type: "new", localizedTitle: "New Chat", localizedSubtitle: link.computerName,
        icon: nil, userInfo: ["computer": key as NSString])
    ] + recent.map {
      UIApplicationShortcutItem(type: "chat", localizedTitle: String($0.title.prefix(80)),
        localizedSubtitle: link.computerName,
        icon: nil, userInfo: ["chat": $0.id as NSString, "pairing": marker as NSString, "computer": key as NSString])
    }
  }
}

public final class EntrySubscriber: ExpoAppDelegateSubscriber, UNUserNotificationCenterDelegate {
  public func application(
    _ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    UNUserNotificationCenter.current().delegate = self
    ChatAlerts.shared.register()
    PhoneQueue.shared.registerRefresh()
    return true
  }

  public func application(_ application: UIApplication, performActionFor item: UIApplicationShortcutItem,
    completionHandler: @escaping (Bool) -> Void) {
    if item.type == "new" {
      SystemEntry(computer: item.userInfo?["computer"] as? String).open()
    } else if item.type == "chat", let id = item.userInfo?["chat"] as? String {
      SystemEntry(id: id, pairing: item.userInfo?["pairing"] as? String ?? "", computer: item.userInfo?["computer"] as? String).open()
    } else {
      completionHandler(false)
      return
    }
    completionHandler(true)
  }

  public func applicationDidBecomeActive(_ application: UIApplication) {
    ChatAlerts.shared.active()
    PhoneQueue.shared.drain()
    SystemEntry.flush()
  }

  public func applicationDidEnterBackground(_ application: UIApplication) {
    PhoneQueue.shared.background()
    ChatAlerts.shared.background()
  }

  public nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
    Task { @MainActor in
      SystemEntry.receive(response)
      done()
    }
  }

  public nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter,
    willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    // One quiet system banner. No second overlay or lock-screen approval actions.
    Task { @MainActor in
      let id = notification.request.content.userInfo["chat"] as? String
      done(id == ChatAlerts.shared.visible ? [] : [.banner, .list])
    }
  }
}
