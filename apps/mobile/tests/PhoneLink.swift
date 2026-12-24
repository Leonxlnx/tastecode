import CryptoKit
import Foundation

/// A real CryptoKit and Network.framework peer for the server's loopback test.
/// All keys are temporary. The test never opens the app's Keychain.
@main
enum PhoneLinkTest {
  struct Configuration: Decodable {
    let key: Data
    let port: UInt16
    let secret: String
  }

  static func main() throws {
    let input = try JSONDecoder().decode(Configuration.self, from: FileHandle.standardInput.readDataToEndOfFile())
    let key = Curve25519.KeyAgreement.PrivateKey()
    let link = LinkClient()
    let done = DispatchSemaphore(value: 0)
    let big = String(repeating: "🌊", count: 100_000)
    let exact = String(repeating: "x", count: 65_519)
    func message(_ index: Int) -> String {
      switch index {
      case 0: return exact
      case 1: return big
      default: return "frame-\(index)"
      }
    }

    var count = 0
    var opens = 0
    func connect(pair: Bool) throws {
      var hello: [String: Any] = ["v": 1, "name": "Loopback test"]
      if pair { hello["pair"] = input.secret }
      _ = try link.connect(
        serverKey: input.key, hosts: ["127.0.0.2", "127.0.0.1"], port: input.port,
        hello: JSONSerialization.data(withJSONObject: hello), deviceKey: key)
    }

    link.onState = { state in
      guard state["state"] as? String == "open" else {
        print("Unexpected link state: \(state["code"] as? String ?? "unknown")")
        exit(1)
      }
      opens += 1
      if opens == 1 {
        for index in 0..<4100 {
          guard link.send(message(index)) else { exit(2) }
        }
      } else if !link.send(message(4100)) { exit(2) }
    }
    link.onFrames = { _, frames in
      for frame in frames {
        guard frame == message(count) else { exit(3) }
        count += 1
        if count == 4100 {
          do { try connect(pair: false) } catch { exit(4) }
        } else if count == 4101 {
          done.signal()
        }
      }
    }
    try connect(pair: true)
    guard done.wait(timeout: .now() + 15) == .success else { exit(5) }
    link.close()
  }
}
