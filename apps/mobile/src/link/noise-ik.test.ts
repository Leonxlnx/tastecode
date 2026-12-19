/// <reference types="node" />
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

/**
 * The phone's Noise IK lives in Swift (CryptoKit), so this compiles
 * `NoiseIK.swift` with a small driver on macOS and checks it against the
 * published cacophony vector the server's test also uses
 * (`apps/server/src/phone-noise.test.ts`). Other systems skip it.
 */
const vector = {
  protocolName: 'Noise_IK_25519_AESGCM_SHA256',
  prologue: '4a6f686e2047616c74',
  initStatic: 'e61ef9919cde45dd5f82166404bd08e38bceb5dfdfded0a34c8df7ed542214d1',
  initEphemeral: '893e28b9dc6ca8d611ab664754b8ceb7bac5117349a4439a6b0569da977c464a',
  remoteStaticPublic: '31e0303fd6418d2f8c0e78b91f22e8caed0fbe48656dcf4767e4834f701b8f62',
  handshakeHash: '669c8640d9e42a3cda2f232f78597ceefb01daa6e3df81181ccce6fc6b5026bf',
  messages: [
    [
      '4c756477696720766f6e204d69736573',
      'ca35def5ae56cec33dc2036731ab14896bc4c75dbb07a61f879f8e3afa4c79444e417bc55c7a8166c993356c1be41ef67818a292426f301556c7f26b21d25ddb097153891a9a956cff47b83e63ad8d701c1342c209cff1ca5ecd43402762ac249e3bd3a4c0a145fe07cb5dae28ea13a3',
    ],
    [
      '4d757272617920526f746862617264',
      '95ebc60d2b1fa672c1f46a8aa265ef51bfe38e7ccb39ec5be34069f144808843af2ccf9972e22afc67aeafcd25162f7f98c363b7762e3e4cb7d272e39f27a5',
    ],
    ['462e20412e20486179656b', '66acfc92e3197de166809e6d4d5d003dcc819a84bc3522ca53c9d9'],
    ['4361726c204d656e676572', '71f89aa6533a6de70b0826864dd75f60806ee40170c16290189eb3'],
    [
      '4a65616e2d426170746973746520536179',
      '4795a3423550c8bf00386bd496a3e2c76c10669d2a75ab8f79b5094c5412a25705',
    ],
    [
      '457567656e2042f6686d20766f6e2042617765726b',
      'aa0bb39097555c918e40be82abc2b909eb79d9eb87adb07e268fc37323a6cf904fd01fb391',
    ],
  ],
} as const

const swiftSource = fileURLToPath(
  new URL('../../modules/tastecode-link/ios/NoiseIK.swift', import.meta.url),
)

function hasSwiftCompiler(): boolean {
  if (process.platform !== 'darwin') return false
  return spawnSync('xcrun', ['--find', 'swiftc'], { stdio: 'ignore' }).status === 0
}

/** Reads the vector from stdin as JSON and prints every mismatch, or OK. */
const driver = `
import CryptoKit
import Foundation

struct Vector: Decodable {
  let protocolName: String
  let prologue: String
  let initStatic: String
  let initEphemeral: String
  let remoteStaticPublic: String
  let handshakeHash: String
  let messages: [[String]]
}

func hex(_ text: String) -> Data {
  var data = Data()
  var index = text.startIndex
  while index < text.endIndex {
    let next = text.index(index, offsetBy: 2)
    data.append(UInt8(text[index..<next], radix: 16)!)
    index = next
  }
  return data
}

func text(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

var failures: [String] = []
func check(_ label: String, _ actual: Data, _ expected: String) {
  if text(actual) != expected { failures.append("\\(label): \\(text(actual)) != \\(expected)") }
}

do {
  let vector = try JSONDecoder().decode(Vector.self, from: FileHandle.standardInput.readDataToEndOfFile())
  if vector.protocolName != noiseProtocolName {
    failures.append("protocol: \\(noiseProtocolName) != \\(vector.protocolName)")
  }
  let initiator = NoiseInitiator(
    staticKey: try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: hex(vector.initStatic)),
    remoteStatic: hex(vector.remoteStaticPublic),
    ephemeralKey: try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: hex(vector.initEphemeral)),
    prologue: hex(vector.prologue)
  )
  check("message 1", try initiator.writeMessage1(payload: hex(vector.messages[0][0])), vector.messages[0][1])
  let (payload, session) = try initiator.readMessage2(hex(vector.messages[1][1]))
  check("message 2 payload", payload, vector.messages[1][0])
  check("handshake hash", session.handshakeHash, vector.handshakeHash)
  for (index, message) in vector.messages.dropFirst(2).enumerated() {
    if index % 2 == 0 {
      check("transport \\(index) sent", try session.send.encrypt(hex(message[0])), message[1])
    } else {
      check("transport \\(index) read", try session.receive.decrypt(hex(message[1])), message[0])
    }
  }
} catch {
  failures.append("threw: \\(error)")
}
print(failures.isEmpty ? "OK" : failures.joined(separator: "\\n"))
`

describe.skipIf(!hasSwiftCompiler())('Noise IK in Swift', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'noise-ik-swift-'))
  afterAll(() => rmSync(directory, { recursive: true, force: true }))

  it('reproduces the published test vector byte for byte', () => {
    const main = path.join(directory, 'main.swift')
    const binary = path.join(directory, 'noise-vector')
    writeFileSync(main, driver)
    execFileSync('xcrun', ['swiftc', '-O', swiftSource, main, '-o', binary], { stdio: 'pipe' })
    const output = execFileSync(binary, { input: JSON.stringify(vector) })
      .toString()
      .trim()
    expect(output).toBe('OK')
  }, 180_000)
})
