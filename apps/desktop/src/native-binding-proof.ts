import { randomUUID } from 'node:crypto'
import { closeSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runCli } from '@harness/proc/cli'

const PTY_MARKER = 'TASTECODE_NATIVE_PTY_OK'
const CREDENTIAL_SERVICE = 'TasteCode Native Binding Proof'

interface Disposable {
  dispose(): void
}

interface PtyProcess {
  write(data: string): void
  onData(listener: (data: string) => void): Disposable
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): Disposable
  resize(columns: number, rows: number): void
  kill(): void
}

export interface PtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name: string
      cols: number
      rows: number
      cwd: string
      env: Record<string, string>
    },
  ): PtyProcess
}

interface KeyringEntry {
  getPassword(): string | null
  setPassword(value: string): void
  deletePassword(): void
}

export interface KeyringModule {
  Entry: new (service: string, account: string) => KeyringEntry
}

interface NoiseKeyPair {
  publicKey: Buffer
  privateKey: Buffer
}

interface NoiseSession {
  send: { encrypt(plaintext: Buffer): Buffer }
  receive: { decrypt(ciphertext: Buffer): Buffer }
}

/** The parts of the server's phone-noise module the proof drives. */
export interface PhoneNoiseModule {
  generateNoiseKeyPair(): NoiseKeyPair
  NoiseInitiator: new (options: { staticKey: NoiseKeyPair; remoteStaticKey: Buffer }) => {
    writeMessage1(payload: Buffer): Buffer
    readMessage2(message: Buffer): { payload: Buffer; session: NoiseSession }
  }
  NoiseResponder: new (options: { staticKey: NoiseKeyPair }) => {
    readMessage1(message: Buffer): { remoteStaticKey: Buffer; payload: Buffer }
    writeMessage2(payload: Buffer): { message: Buffer; session: NoiseSession }
  }
}

export interface PackagedNativeModules {
  pty: PtyModule
  keyring: KeyringModule
  phoneNoise: PhoneNoiseModule
  moduleEntries: string[]
  nativeBindings: string[]
  designEntry: string
}

function environment(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => entry[1] !== undefined,
    ),
  )
}

function canonicalPath(pathname: string): string {
  return pathname
    .replaceAll('\\', '/')
    .replaceAll(/\/{2,}/g, '/')
    .toLowerCase()
}

function archiveRoot(proofFile: string): string | undefined {
  const match = /[\\/]app\.asar[\\/]/i.exec(proofFile)
  return match ? proofFile.slice(0, match.index + match[0].length - 1) : undefined
}

function isInsideArchive(pathname: string, archive: string): boolean {
  const normalized = canonicalPath(pathname)
  const canonicalArchive = canonicalPath(archive)
  const packed = `${canonicalArchive}/`
  const unpacked = `${canonicalArchive}.unpacked/`
  return normalized.startsWith(packed) || normalized.startsWith(unpacked)
}

export function assertPackagedDesignReferences(proofFile: string, designEntry: string): number {
  const archive = archiveRoot(proofFile)
  const referenceRoot = path.resolve(path.dirname(designEntry), '..', 'references', 'directions')
  if (!archive || !isInsideArchive(referenceRoot, archive)) {
    throw new Error('Design references must resolve inside the packaged application')
  }
  let imageCount = 0
  let entryCount = 0
  function visit(directory: string): void {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (++entryCount > 2_048) throw new Error('too many packaged Design reference entries')
      const filename = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        visit(filename)
        continue
      }
      if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.webp') {
        throw new Error(`unexpected packaged Design reference: ${filename}`)
      }
      const descriptor = openSync(filename, 'r')
      try {
        const header = Buffer.alloc(12)
        if (
          readSync(descriptor, header, 0, header.length, 0) !== header.length ||
          header.toString('ascii', 0, 4) !== 'RIFF' ||
          header.toString('ascii', 8, 12) !== 'WEBP'
        ) {
          throw new Error(`invalid packaged Design reference image: ${filename}`)
        }
      } finally {
        closeSync(descriptor)
      }
      imageCount++
    }
  }
  visit(referenceRoot)
  if (imageCount === 0) throw new Error('packaged Design references are missing')
  return imageCount
}

export function assertPackagedNativeModules(
  proofFile: string,
  modules: Pick<PackagedNativeModules, 'moduleEntries' | 'nativeBindings'>,
): void {
  const archive = archiveRoot(proofFile)
  if (!archive) throw new Error('native proof must execute from the packaged app.asar')
  for (const entry of modules.moduleEntries) {
    if (!isInsideArchive(entry, archive)) {
      throw new Error(`native module entry resolved outside the packaged application: ${entry}`)
    }
  }
  const packagedBindings = modules.nativeBindings.filter((binding) =>
    isInsideArchive(binding, archive),
  )
  if (!packagedBindings.some((binding) => binding.toLowerCase().includes('node-pty'))) {
    throw new Error('the packaged node-pty native binding was not loaded')
  }
  if (!packagedBindings.some((binding) => binding.toLowerCase().includes('keyring'))) {
    throw new Error('the packaged keyring native binding was not loaded')
  }
}

async function loadPackagedNativeModules(): Promise<PackagedNativeModules> {
  const desktopRequire = createRequire(import.meta.url)
  // These bindings belong to the packaged server workspace. Resolve from its
  // entry so pnpm's strict dependency layout is exercised exactly as it is by
  // the real server instead of relying on accidental desktop-level hoisting.
  const serverEntry = desktopRequire.resolve('@harness/server')
  const serverRequire = createRequire(serverEntry)
  const before = new Set(Object.keys(serverRequire.cache))
  const serverDirectory = path.dirname(serverEntry)
  const { dependencies } = JSON.parse(
    readFileSync(path.join(serverDirectory, '..', 'package.json'), 'utf8'),
  ) as { dependencies: Record<string, string> }
  // Exercise the actual ESM entries after release-only files are excluded. This
  // catches a future adapter importing a removed SDK variant or generated file.
  const runtimeEntries = Object.keys(dependencies)
    .filter((name) => name.startsWith('@harness/'))
    .map((name) => serverRequire.resolve(name))
  for (const entry of runtimeEntries) await import(pathToFileURL(entry).href)
  const pty: PtyModule = serverRequire('node-pty')
  const keyring: KeyringModule = serverRequire('@napi-rs/keyring')
  const phoneNoise = (await import(
    pathToFileURL(path.join(serverDirectory, 'phone-noise.js')).href
  )) as PhoneNoiseModule
  return {
    pty,
    keyring,
    phoneNoise,
    moduleEntries: [
      ...runtimeEntries,
      serverRequire.resolve('node-pty'),
      serverRequire.resolve('@napi-rs/keyring'),
    ],
    designEntry: serverRequire.resolve('@harness/design-agent'),
    get nativeBindings() {
      return Object.keys(serverRequire.cache).filter(
        (modulePath) => !before.has(modulePath) && path.extname(modulePath) === '.node',
      )
    },
  }
}

export async function provePtyBinding(pty: PtyModule, platform = process.platform): Promise<void> {
  const shell = platform === 'win32' ? (process.env.ComSpec ?? 'cmd.exe') : '/bin/sh'
  // Require an input round trip; a spawn-only echo misses broken PTY writes.
  const args = platform === 'win32' ? ['/d', '/q'] : []
  const child = pty.spawn(shell, args, {
    name: 'xterm-256color',
    cols: 80,
    rows: 24,
    cwd: process.cwd(),
    env: environment(),
  })
  let output = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  let dataSubscription: Disposable | undefined
  let exitSubscription: Disposable | undefined

  try {
    const exit = new Promise<{ exitCode: number; signal?: number }>((resolve, reject) => {
      dataSubscription = child.onData((data) => {
        output = `${output}${data}`.slice(-4_096)
      })
      exitSubscription = child.onExit((event) => resolve(event))
      timer = setTimeout(() => {
        child.kill()
        reject(new Error('packaged PTY proof timed out'))
      }, 10_000)
    })
    child.resize(100, 30)
    const newline = platform === 'win32' ? '\r' : '\n'
    // Never send the complete marker: terminal input echo must not pass the proof.
    const command =
      platform === 'win32'
        ? `set TASTECODE_PROOF=OK${newline}echo TASTECODE_NATIVE_PTY_%TASTECODE_PROOF%`
        : 'printf "TASTECODE_NATIVE_PTY_%s\\n" OK'
    child.write(`${command}${newline}exit${newline}`)
    const result = await exit
    if (result.exitCode !== 0) throw new Error(`packaged PTY exited with code ${result.exitCode}`)
    if (!output.includes(PTY_MARKER))
      throw new Error('packaged PTY did not return its proof marker')
  } finally {
    if (timer) clearTimeout(timer)
    dataSubscription?.dispose()
    exitSubscription?.dispose()
    try {
      child.kill()
    } catch {
      // A naturally exited PTY may already have released its native handle.
    }
  }
}

export function proveKeyringBinding(keyring: KeyringModule): void {
  const account = `native-proof-${process.platform}-${process.arch}-${randomUUID()}`
  const password = `proof-${randomUUID()}`
  const entry = new keyring.Entry(CREDENTIAL_SERVICE, account)
  let stored = false

  try {
    entry.setPassword(password)
    stored = true
    if (entry.getPassword() !== password) throw new Error('packaged keyring read-back failed')
    entry.deletePassword()
    stored = false
    if (entry.getPassword() !== null) throw new Error('packaged keyring deletion failed')
  } finally {
    if (stored) {
      try {
        entry.deletePassword()
      } catch {
        // The proof must preserve the original failure while still attempting cleanup.
      }
    }
  }
}

/**
 * A whole phone-link handshake and one frame each way, inside Electron. Its crypto is
 * BoringSSL, which lacks ciphers Node has: a link that works under `pnpm dev` can still fail
 * in every packaged build (ChaCha20-Poly1305 did, with "Unknown cipher").
 */
export function provePhoneLinkCipher(noise: PhoneNoiseModule): void {
  try {
    const phone = noise.generateNoiseKeyPair()
    const computer = noise.generateNoiseKeyPair()
    const initiator = new noise.NoiseInitiator({
      staticKey: phone,
      remoteStaticKey: computer.publicKey,
    })
    const responder = new noise.NoiseResponder({ staticKey: computer })
    const hello = responder.readMessage1(initiator.writeMessage1(Buffer.from('hello')))
    if (!hello.remoteStaticKey.equals(phone.publicKey) || hello.payload.toString() !== 'hello') {
      throw new Error('the first handshake message did not round-trip')
    }
    const reply = responder.writeMessage2(Buffer.from('welcome'))
    const welcome = initiator.readMessage2(reply.message)
    if (welcome.payload.toString() !== 'welcome') {
      throw new Error('the second handshake message did not round-trip')
    }
    const frame = Buffer.from('{"proof":"phone link"}')
    const toComputer = reply.session.receive.decrypt(welcome.session.send.encrypt(frame))
    const toPhone = welcome.session.receive.decrypt(reply.session.send.encrypt(frame))
    if (!toComputer.equals(frame) || !toPhone.equals(frame)) {
      throw new Error('a transport frame did not round-trip')
    }
  } catch (error) {
    throw new Error(
      `packaged phone link encryption failed: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

export async function runNativeBindingProof(
  options: { proofFile?: string; modules?: PackagedNativeModules } = {},
): Promise<void> {
  const proofFile = options.proofFile ?? fileURLToPath(import.meta.url)
  if (!process.versions.electron || process.env.ELECTRON_RUN_AS_NODE !== '1') {
    throw new Error('native proof must run through the packaged Electron executable in Node mode')
  }
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    throw new Error('native proof is a Windows and macOS release gate')
  }
  const modules = options.modules ?? (await loadPackagedNativeModules())
  assertPackagedDesignReferences(proofFile, modules.designEntry)
  if (process.platform === 'win32') {
    // Exercise the provider launcher inside Electron, where inherited PATH may be spelled Path.
    const result = await runCli('cmd.exe', ['/d', '/c', 'echo TASTECODE_CLI_PATH_OK'])
    if (result.code !== 0 || result.stdout.trim() !== 'TASTECODE_CLI_PATH_OK') {
      throw new Error('packaged Windows provider launcher could not start a system command')
    }
  }
  await provePtyBinding(modules.pty)
  assertPackagedNativeModules(proofFile, modules)
  proveKeyringBinding(modules.keyring)
  provePhoneLinkCipher(modules.phoneNoise)
}

const isEntryPoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href

if (isEntryPoint) {
  runNativeBindingProof()
    .then(() => process.stdout.write('packaged PTY, keyring and phone link proofs passed\n'))
    .catch((error) => {
      process.stderr.write(
        `[native-proof] ${error instanceof Error ? error.message : String(error)}\n`,
      )
      process.exitCode = 1
    })
}
