import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  assertNoPackagedDesignImages,
  assertPackagedNativeModules,
  proveKeyringBinding,
  provePtyBinding,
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
  const references = path.join(packageRoot, 'references', 'motion')
  mkdirSync(references, { recursive: true })
  return {
    proof: path.join(archive, 'dist', 'native-binding-proof.js'),
    entry: path.join(packageRoot, 'dist', 'index.js'),
    text: path.join(references, 'reveal.js'),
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
  it('keeps the text references and refuses a packaged reference image', () => {
    const fixture = referenceFixture()
    writeFileSync(fixture.text, 'export function installReferenceReveals() {}')
    expect(assertNoPackagedDesignImages(fixture.proof, fixture.entry)).toBe(1)
    for (const name of ['product.webp', 'hero.png', 'shot.JPG']) {
      const image = path.join(path.dirname(fixture.text), name)
      writeFileSync(image, 'image bytes')
      expect(() => assertNoPackagedDesignImages(fixture.proof, fixture.entry)).toThrow(
        'Design reference image was packaged',
      )
      rmSync(image)
    }
    expect(() =>
      assertNoPackagedDesignImages(fixture.proof, path.resolve('dist', 'index.js')),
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
})
