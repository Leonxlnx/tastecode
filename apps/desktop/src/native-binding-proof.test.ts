import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  assertPackagedDesignReferences,
  assertPackagedNativeModules,
  proveKeyringBinding,
  provePhoneLinkCipher,
  provePtyBinding,
  type PhoneNoiseModule,
} from './native-binding-proof.js'

const fixtures: string[] = []
afterEach(() => {
  for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true })
})

function referenceFixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'packaged-reference-proof-'))
  fixtures.push(root)
  const archive = path.join(root, 'app.asar')
  const packageRoot = path.join(archive, 'node_modules', '@harness', 'design-agent')
  const references = path.join(packageRoot, 'references', 'directions', 'product')
  mkdirSync(references, { recursive: true })
  return {
    proof: path.join(archive, 'dist', 'native-binding-proof.js'),
    entry: path.join(packageRoot, 'dist', 'index.js'),
    image: path.join(references, 'product.webp'),
  }
}

function fakePty(echoOnly = false) {
  const resize = vi.fn()
  const kill = vi.fn()
  const write = vi.fn()
  return {
    resize,
    kill,
    write,
    module: {
      spawn: vi.fn((_file: string, _args: string[]) => {
        let onData: (data: string) => void = () => {}
        let onExit: (event: { exitCode: number }) => void = () => {}
        write.mockImplementation((input: string) => {
          queueMicrotask(() => {
            onData(echoOnly ? input : 'TASTECODE_NATIVE_PTY_OK')
            onExit({ exitCode: 0 })
          })
        })
        return {
          onData(listener: (data: string) => void) {
            onData = listener
            return { dispose: vi.fn() }
          },
          onExit(listener: (event: { exitCode: number }) => void) {
            onExit = listener
            return { dispose: vi.fn() }
          },
          resize,
          kill,
          write,
        }
      }),
    },
  }
}

describe('packaged native binding proof', () => {
  it('requires packaged reference files with WebP signatures', () => {
    const fixture = referenceFixture()
    expect(() => assertPackagedDesignReferences(fixture.proof, fixture.entry)).toThrow('missing')
    writeFileSync(fixture.image, 'not a WebP image')
    expect(() => assertPackagedDesignReferences(fixture.proof, fixture.entry)).toThrow('invalid')
    writeFileSync(
      fixture.image,
      Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]),
    )
    expect(assertPackagedDesignReferences(fixture.proof, fixture.entry)).toBe(1)
    expect(() =>
      assertPackagedDesignReferences(fixture.proof, path.resolve('dist', 'index.js')),
    ).toThrow('inside the packaged application')
  })

  it('requires module entries and both bindings from the packaged archive', () => {
    expect(() =>
      assertPackagedNativeModules('C:\\Taste Code\\resources\\app.asar\\dist\\proof.js', {
        moduleEntries: [
          'C:\\Taste Code\\resources\\app.asar\\node_modules\\node-pty\\lib\\index.js',
          'C:\\Taste Code\\resources\\app.asar\\node_modules\\@napi-rs\\keyring\\index.js',
        ],
        nativeBindings: [
          'C:\\Taste Code\\resources\\app.asar.unpacked\\node_modules\\node-pty\\build\\pty.node',
          'C:\\Taste Code\\resources\\app.asar.unpacked\\node_modules\\@napi-rs\\keyring-win32-x64-msvc\\keyring.node',
        ],
      }),
    ).not.toThrow()
  })

  it.each(['win32', 'darwin'] as const)(
    'writes input, resizes, and observes PTY exit on %s',
    async (platform) => {
      const pty = fakePty()
      await expect(provePtyBinding(pty.module, platform)).resolves.toBeUndefined()
      expect(pty.module.spawn).toHaveBeenCalledOnce()
      expect(pty.resize).toHaveBeenCalledWith(100, 30)
      expect(pty.write).toHaveBeenCalledOnce()
      expect(pty.write.mock.calls[0]?.[0]).toContain('exit')
      expect(pty.write.mock.calls[0]?.[0]).not.toContain('TASTECODE_NATIVE_PTY_OK')
      expect(pty.kill).toHaveBeenCalledOnce()
    },
  )

  it.each(['win32', 'darwin'] as const)(
    'rejects input echo without execution on %s',
    async (platform) => {
      const pty = fakePty(true)
      await expect(provePtyBinding(pty.module, platform)).rejects.toThrow(
        'did not return its proof marker',
      )
      expect(pty.kill).toHaveBeenCalledOnce()
    },
  )

  it('writes, reads, deletes, and verifies an isolated credential', () => {
    const credentials = new Map<string, string>()
    class Entry {
      constructor(
        private readonly service: string,
        private readonly account: string,
      ) {}
      private key() {
        return `${this.service}:${this.account}`
      }
      getPassword() {
        return credentials.get(this.key()) ?? null
      }
      setPassword(value: string) {
        credentials.set(this.key(), value)
      }
      deletePassword() {
        credentials.delete(this.key())
      }
    }

    proveKeyringBinding({ Entry })
    expect(credentials.size).toBe(0)
  })

  it('drives a phone link handshake and a frame each way', () => {
    // A stand-in that passes bytes through; the real module runs in the packaged app.
    const session = {
      send: { encrypt: (plaintext: Buffer) => plaintext },
      receive: { decrypt: (ciphertext: Buffer) => ciphertext },
    }
    const key = { publicKey: Buffer.from('phone'), privateKey: Buffer.alloc(0) }
    const noise: PhoneNoiseModule = {
      generateNoiseKeyPair: () => key,
      NoiseInitiator: class {
        writeMessage1 = (payload: Buffer) => payload
        readMessage2 = (message: Buffer) => ({ payload: message, session })
      },
      NoiseResponder: class {
        readMessage1 = (message: Buffer) => ({ remoteStaticKey: key.publicKey, payload: message })
        writeMessage2 = (payload: Buffer) => ({ message: payload, session })
      },
    }
    expect(() => provePhoneLinkCipher(noise)).not.toThrow()
  })

  it('fails when the phone link cipher is missing from the runtime', () => {
    const noise: PhoneNoiseModule = {
      generateNoiseKeyPair: () => ({ publicKey: Buffer.alloc(32), privateKey: Buffer.alloc(32) }),
      NoiseInitiator: class {
        writeMessage1 = (): Buffer => {
          throw new Error('Unknown cipher')
        }
        readMessage2 = (): never => {
          throw new Error('unreachable')
        }
      },
      NoiseResponder: class {
        readMessage1 = (): never => {
          throw new Error('unreachable')
        }
        writeMessage2 = (): never => {
          throw new Error('unreachable')
        }
      },
    }
    expect(() => provePhoneLinkCipher(noise)).toThrow(
      'packaged phone link encryption failed: Unknown cipher',
    )
  })
})
