import ExpoModulesCore
import Foundation
import Network
import UIKit

struct ConnectOptions: Record {
  /// The computer's static key from the pairing code, base64url.
  @Field var key: String = ""
  @Field var hosts: [String] = []
  @Field var port: Int = 0
  /// Sent only after the computer has proved its pinned key.
  @Field var hello: String = ""
}

public final class TasteLinkModule: Module {
  // Synchronous module functions own the routes. Client callbacks carry their
  // immutable route id and never inspect this map from the network queue.
  private var routes: [Int: LinkClient] = [:]
  private var active = 0
  private var serial = 0
  private var unlock: NSObjectProtocol?
  private var grace = UIBackgroundTaskIdentifier.invalid
  private let monitor = NWPathMonitor()
  private var monitoring = false

  public func definition() -> ModuleDefinition {
    Name("TasteLink")

    Events("onLinkState", "onLinkFrames", "onPathChange")

    OnCreate {
      self.unlock = NotificationCenter.default.addObserver(
        forName: UIApplication.protectedDataDidBecomeAvailableNotification,
        object: nil, queue: .main
      ) { [weak self] _ in
        guard let self else { return }
        self.pathChanged(self.monitor.currentPath, unlock: true)
      }
    }

    OnStartObserving {
      guard !self.monitoring else { return }
      self.monitoring = true
      self.monitor.pathUpdateHandler = { [weak self] path in
        self?.pathChanged(path)
      }
      self.monitor.start(queue: DispatchQueue(label: "dev.tastecode.link.path"))
    }

    OnDestroy {
      self.closeRoutes()
      self.monitor.cancel()
      if let unlock = self.unlock { NotificationCenter.default.removeObserver(unlock) }
      DispatchQueue.main.async { self.endGrace() }
    }

    /// This phone's public key, created on first use.
    Function("deviceKey") { () -> String in
      try LinkStore.deviceKey().publicKey.rawRepresentation.base64URLEncodedString()
    }

    Function("readPairing") { () -> String? in
      try LinkStore.pairing()
    }

    Function("writePairing") { (json: String) in
      try LinkStore.setPairing(json)
    }

    /// Forgets the computer and this phone's key, so a new pairing starts as a new phone.
    Function("forgetPairing") {
      try LinkStore.forgetLastComputer()
      self.closeRoutes()
    }

    Function("connect") { (options: ConnectOptions) -> Int in
      self.closeRoutes()
      let id = try self.start(options)
      self.active = id
      return id
    }

    Function("prepareRoute") { (options: ConnectOptions) -> Int in
      try self.start(options)
    }

    Function("useRoute") { (id: Int) -> Bool in
      guard self.routes[id] != nil else { return false }
      self.active = id
      return true
    }

    Function("retireRoute") { (id: Int) in
      self.routes.removeValue(forKey: id)?.close()
    }

    Function("backgroundGrace") { (enabled: Bool) in
      let keep = enabled && !self.routes.isEmpty
      DispatchQueue.main.async {
        self.endGrace()
        guard keep else { return }
        self.grace = UIApplication.shared.beginBackgroundTask(withName: "Finish phone requests") {
          [weak self] in self?.endGrace()
        }
      }
    }

    Function("cancelRead") { (route: Int, id: String) in
      self.routes[route]?.cancelRead(id)
    }

    Function("send") { (frame: String) -> Bool in
      self.routes[self.active]?.send(frame) ?? false
    }

    Function("close") {
      self.closeRoutes()
      DispatchQueue.main.async { self.endGrace() }
    }

    Function("readPreference") { (key: String) -> String? in
      UserDefaults.standard.string(forKey: "tastecode.\(key)")
    }

    Function("writePreference") { (key: String, value: String?) in
      if let value {
        UserDefaults.standard.set(value, forKey: "tastecode.\(key)")
      } else {
        UserDefaults.standard.removeObject(forKey: "tastecode.\(key)")
      }
    }
  }

  private func endGrace() {
    guard grace != .invalid else { return }
    let id = grace
    grace = .invalid
    UIApplication.shared.endBackgroundTask(id)
  }

  private func pathChanged(_ path: NWPath, unlock: Bool = false, betterRoute: Int = 0) {
    sendEvent("onPathChange", [
      "satisfied": path.status == .satisfied,
      "wifi": path.usesInterfaceType(.wifi),
      "cellular": path.usesInterfaceType(.cellular),
      "expensive": path.isExpensive,
      "constrained": path.isConstrained,
      "network": path.gateways.map { String(describing: $0) }.sorted().joined(separator: ","),
      "unlock": unlock,
      "betterRoute": betterRoute,
    ])
  }

  private func closeRoutes() {
    for client in routes.values { client.close() }
    routes.removeAll()
    active = 0
  }

  private func start(_ options: ConnectOptions) throws -> Int {
    guard let key = Data(base64URLEncoded: options.key), key.count == 32,
      key.base64URLEncodedString() == options.key else {
      throw Exception(name: "InvalidKey", description: "The pairing code does not hold a valid computer key")
    }
    guard let port = UInt16(exactly: options.port), port > 0 else {
      throw Exception(name: "InvalidPort", description: "The pairing port is not valid")
    }
    serial += 1
    let id = serial
    let client = LinkClient()
    client.onBetterPath = { [weak self] in
      guard let self else { return }
      self.pathChanged(self.monitor.currentPath, betterRoute: id)
    }
    client.onState = { [weak self] event in
      var report = event
      report["attempt"] = id
      self?.sendEvent("onLinkState", report)
    }
    client.onFrames = { [weak self] _, frames in
      self?.sendEvent("onLinkFrames", ["attempt": id, "frames": frames])
    }
    _ = try client.connect(serverKey: key, hosts: options.hosts, port: port, hello: Data(options.hello.utf8))
    routes[id] = client
    return id
  }
}

extension Data {
  init?(base64URLEncoded value: String) {
    var base64 = value.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
    self.init(base64Encoded: base64)
  }

  func base64URLEncodedString() -> String {
    base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}
