import { describe, expect, it } from 'vitest'
import {
  CipherState,
  encryptWithKey,
  generateNoiseKeyPair,
  NoiseError,
  NoiseInitiator,
  NoiseResponder,
  noisePublicKey,
  type NoiseKeyPair,
} from './phone-noise.js'

const hex = (value: string) => Buffer.from(value, 'hex')
const pair = (privateKey: string): NoiseKeyPair => ({
  privateKey: hex(privateKey),
  publicKey: noisePublicKey(hex(privateKey)),
})

/** The Noise_IK_25519_AESGCM_SHA256 vector from cacophony's published test vectors. */
const vector = {
  prologue: '4a6f686e2047616c74',
  initStatic: 'e61ef9919cde45dd5f82166404bd08e38bceb5dfdfded0a34c8df7ed542214d1',
  initEphemeral: '893e28b9dc6ca8d611ab664754b8ceb7bac5117349a4439a6b0569da977c464a',
  respStatic: '4a3acbfdb163dec651dfa3194dece676d437029c62a408b4c5ea9114246e4893',
  respEphemeral: 'bbdb4cdbd309f1a1f2e1456967fe288cadd6f712d65dc7b7793d5e63da6b375b',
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
}

describe('Noise IK', () => {
  it('reproduces the published test vector byte for byte', () => {
    const responderStatic = pair(vector.respStatic)
    expect(responderStatic.publicKey.toString('hex')).toBe(vector.remoteStaticPublic)
    const initiator = new NoiseInitiator({
      staticKey: pair(vector.initStatic),
      remoteStaticKey: responderStatic.publicKey,
      ephemeralKey: pair(vector.initEphemeral),
      prologue: hex(vector.prologue),
    })
    const responder = new NoiseResponder({
      staticKey: responderStatic,
      ephemeralKey: pair(vector.respEphemeral),
      prologue: hex(vector.prologue),
    })
    const [first, second, ...transport] = vector.messages

    const message1 = initiator.writeMessage1(hex(first![0]))
    expect(message1.toString('hex')).toBe(first![1])
    const read1 = responder.readMessage1(message1)
    expect(read1.payload.toString('hex')).toBe(first![0])
    expect(read1.remoteStaticKey).toEqual(pair(vector.initStatic).publicKey)

    const written2 = responder.writeMessage2(hex(second![0]))
    expect(written2.message.toString('hex')).toBe(second![1])
    const read2 = initiator.readMessage2(written2.message)
    expect(read2.payload.toString('hex')).toBe(second![0])
    expect(read2.session.handshakeHash.toString('hex')).toBe(vector.handshakeHash)
    expect(written2.session.handshakeHash.toString('hex')).toBe(vector.handshakeHash)

    transport.forEach(([payload, ciphertext], index) => {
      const [sender, receiver] =
        index % 2 === 0 ? [read2.session, written2.session] : [written2.session, read2.session]
      expect(sender.send.encrypt(hex(payload!)).toString('hex')).toBe(ciphertext)
      expect(receiver.receive.decrypt(hex(ciphertext!)).toString('hex')).toBe(payload)
    })
  })

  it('refuses a first message meant for another computer', () => {
    const phone = generateNoiseKeyPair()
    const computer = generateNoiseKeyPair()
    const other = generateNoiseKeyPair()
    const initiator = new NoiseInitiator({ staticKey: phone, remoteStaticKey: other.publicKey })
    const responder = new NoiseResponder({ staticKey: computer })
    expect(() => responder.readMessage1(initiator.writeMessage1(Buffer.from('{}')))).toThrow(
      NoiseError,
    )
  })

  it('rejects a tampered, replayed or reordered transport message', () => {
    const phone = generateNoiseKeyPair()
    const computer = generateNoiseKeyPair()
    const initiator = new NoiseInitiator({ staticKey: phone, remoteStaticKey: computer.publicKey })
    const responder = new NoiseResponder({ staticKey: computer })
    responder.readMessage1(initiator.writeMessage1(Buffer.alloc(0)))
    const { message, session: server } = responder.writeMessage2(Buffer.alloc(0))
    const { session: client } = initiator.readMessage2(message)

    const first = client.send.encrypt(Buffer.from('first'))
    const tampered = Buffer.from(first)
    tampered[0]! ^= 1
    expect(() => server.receive.decrypt(tampered)).toThrow(NoiseError)

    const second = client.send.encrypt(Buffer.from('second'))
    // The failed attempt used nonce 0, so the honest first message no longer opens.
    expect(() => server.receive.decrypt(first)).toThrow(NoiseError)
    expect(() => server.receive.decrypt(second)).toThrow(NoiseError)
  })

  it('carries large frames in both directions', () => {
    const phone = generateNoiseKeyPair()
    const computer = generateNoiseKeyPair()
    const initiator = new NoiseInitiator({ staticKey: phone, remoteStaticKey: computer.publicKey })
    const responder = new NoiseResponder({ staticKey: computer })
    responder.readMessage1(initiator.writeMessage1(Buffer.alloc(0)))
    const { message, session: server } = responder.writeMessage2(Buffer.alloc(0))
    const { session: client } = initiator.readMessage2(message)
    const large = Buffer.alloc(3 * 1024 * 1024, 7)
    expect(client.receive.decrypt(server.send.encrypt(large)).equals(large)).toBe(true)
    expect(server.receive.decrypt(client.send.encrypt(large)).equals(large)).toBe(true)
  })

  it('authenticates record boundaries including an exact multiple and rejects a cut frame', () => {
    const key = generateNoiseKeyPair().privateKey
    for (const size of [0, 1, 65518, 65519, 65520, 2 * 65519]) {
      const body = Buffer.alloc(size, 42)
      const frame = new CipherState(key).encrypt(body)
      expect(frame.length).toBe(size + 16 * (Math.floor(size / 65519) + 1))
      expect(new CipherState(key).decrypt(frame).equals(body)).toBe(true)
      if (frame.length > 65535) {
        expect(() => new CipherState(key).decrypt(frame.subarray(0, 65535))).toThrow(NoiseError)
        const changed = Buffer.from(frame)
        changed[65535]! ^= 1
        expect(() => new CipherState(key).decrypt(changed)).toThrow(NoiseError)
      }
    }
  })

  it('rotates each direction at record 4096 using Noise REKEY and keeps the counter', () => {
    const key = generateNoiseKeyPair().privateKey
    const send = new CipherState(key)
    const receive = new CipherState(key)
    const empty = Buffer.alloc(0)
    const message = Buffer.from('rotation')
    for (let i = 0; i < 4096; i++) receive.decrypt(send.encrypt(empty))
    const next = encryptWithKey(key, (1n << 64n) - 1n, empty, Buffer.alloc(32)).subarray(0, 32)
    const frame = send.encrypt(message)
    expect(frame).toEqual(encryptWithKey(next, 4096n, empty, message))
    expect(frame).not.toEqual(encryptWithKey(key, 4096n, empty, message))
    expect(receive.decrypt(frame)).toEqual(message)
  })
})
