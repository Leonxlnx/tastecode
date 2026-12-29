import { execFile } from 'node:child_process'
import { deflateRawSync } from 'node:zlib'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { it, expect } from 'vitest'
import { WebSocketServer } from 'ws'
import { PhoneAccess } from './phone-access.js'
import { generateNoiseKeyPair, NoiseResponder } from './phone-noise.js'
import { PushBus, type PushSocket } from './push-bus.js'

// Standalone peer uses a temporary key, never the simulator or the real Keychain.
const peer = String.raw`
import Foundation
import CryptoKit

@main enum Test {
  struct Config: Decodable { let key: Data; let port: UInt16; let secret: String?; let bomb: Data }
  static func main() throws {
    var parts = PhoneParts()
    do {
      _ = try parts.append(Data([255, 3]) + Data(repeating: 31, count: 4096))
      exit(2)
    } catch NoiseError.invalidLength {}
    let cfg = try JSONDecoder().decode(Config.self, from: FileHandle.standardInput.readDataToEndOfFile())
    do {
      _ = try parts.append(cfg.bomb, deflate: true)
      exit(10)
    } catch NoiseError.invalidLength {}
    let link = LinkClient(), key = Curve25519.KeyAgreement.PrivateKey()
    let done = DispatchSemaphore(value: 0)
    var token: String?
    func connect() throws {
      var hello: [String: Any] = ["v": 1, "name": "Lab", "transport": "parts1", "deflate": true]
      if let token { hello["resume"] = ["token": token, "sequence": 0] }
      else { hello["pair"] = cfg.secret }
      _ = try link.connect(serverKey: cfg.key, hosts: ["127.0.0.1"], port: cfg.port,
        hello: JSONSerialization.data(withJSONObject: hello), deviceKey: key)
    }
    link.onState = { state in
      guard state["state"] as? String == "open" else { exit(3) }
      if token != nil {
        guard state["resumed"] as? Bool == true else { exit(4) }
      } else {
        if cfg.secret != nil {
          guard state["deflate"] as? Bool == true else { exit(11) }
          guard let value = state["token"] as? String, !value.isEmpty else { exit(5) }
          token = value
        }
        guard link.send("history") else { exit(6) }
      }
    }
    var received = 0
    link.onFrames = { _, frames in
      for raw in frames {
        let obj = try! JSONSerialization.jsonObject(with: Data(raw.utf8)) as! [String: Any]
        if received == 0 {
          guard (obj["result"] as? String) == String(repeating: "🌊", count: 70000) else { exit(7) }
          if cfg.secret == nil { done.signal(); return }
          try! connect()
        } else {
          guard obj["sequence"] as? Int == 1, obj["channel"] as? String == "projects.changed" else { exit(8) }
          done.signal()
        }
        received += 1
      }
    }
    try connect()
    guard done.wait(timeout: .now()+10) == .success else { exit(9) }
    link.close()
  }
}
`

it.runIf(process.platform === 'darwin')(
  'Swift caps inflated data, receives DEFLATE and replay, and a legacy plain response',
  async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'syntax-link-'))
    const binary = path.join(dir, 'peer')
    const source = path.join(dir, 'peer.swift')
    const bus = new PushBus<PushSocket>()
    const reply = JSON.stringify({ id: '1', result: '🌊'.repeat(70000) })
    const access = new PhoneAccess({
      available: true,
      port: 0,
      host: '127.0.0.1',
      serverName: 'Lab',
      store: { phoneAccessState: () => undefined, setPhoneAccessState() {} },
      keys: { read: () => undefined, write() {} },
      onChanged() {},
      networkInterfaces: () => ({
        en0: [
          {
            address: '192.168.1.2',
            family: 'IPv4',
            internal: false,
            netmask: '255.255.255.0',
            mac: '00:00:00:00:00:00',
            cidr: '192.168.1.2/24',
          },
        ],
      }),
      onConnection(link) {
        bus.add(link)
        link.onClose(() => bus.remove(link))
        link.onMessage(() => {
          bus.reply(link, reply, 'thread.history')
          // Queue the missed event only after the history has fully drained.
          link.onClose(() => bus.broadcast('projects.changed', {}))
        })
      },
    })
    const legacy = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    const key = generateNoiseKeyPair()
    legacy.on('connection', (ws) => {
      const responder = new NoiseResponder({ staticKey: key })
      ws.once('message', (first) => {
        responder.readMessage1(first as Buffer)
        const { message, session } = responder.writeMessage2(Buffer.alloc(0))
        ws.send(message)
        ws.once('message', (hello) => {
          expect(JSON.parse(session.receive.decrypt(hello as Buffer).toString()).transport).toBe(
            'parts1',
          )
          ws.send(
            session.send.encrypt(
              Buffer.from(JSON.stringify({ v: 1, ok: true, deviceId: 'phone', serverName: 'Lab' })),
            ),
          )
          ws.once('message', () => ws.send(session.send.encrypt(Buffer.from(reply))))
        })
      })
    })
    async function run(port: number, key: Buffer, secret?: string) {
      const task = promisify(execFile)(binary, [], { timeout: 15000 })
      const encoded = deflateRawSync(Buffer.alloc(1024 * 1024))
      const packet = Buffer.alloc(2 + Math.ceil((encoded.length + 8) / 256) * 256)
      packet.set([255, 5])
      packet.writeUInt32BE(4096, 2)
      packet.writeUInt32BE(encoded.length, 6)
      packet.set(encoded, 10)
      task.child.stdin!.end(
        JSON.stringify({
          port,
          key: key.toString('base64'),
          secret,
          bomb: packet.toString('base64'),
        }),
      )
      await task
    }
    try {
      if (!legacy.address()) await once(legacy, 'listening')
      await writeFile(source, peer)
      const swift = ['LinkClient', 'LinkStore', 'NoiseIK'].map((file) =>
        path.resolve(
          import.meta.dirname,
          '../../mobile/modules/tastecode-link/ios',
          file + '.swift',
        ),
      )
      await promisify(execFile)(
        'xcrun',
        ['swiftc', '-swift-version', '5', ...swift, source, '-o', binary],
        { timeout: 60000 },
      )
      const { pairing, status } = await access.startPairing()
      const payload = JSON.parse(
        Buffer.from(new URL(pairing.uri).searchParams.get('p')!, 'base64url').toString(),
      )
      await run(status.port, Buffer.from(payload.key, 'base64url'), payload.secret)
      const address = legacy.address()
      if (!address || typeof address === 'string') throw Error('Missing port')
      await run(address.port, key.publicKey)
    } finally {
      for (const socket of legacy.clients) socket.terminate()
      legacy.close()
      await access.close()
      await rm(dir, { recursive: true, force: true })
    }
  },
  95000,
)
