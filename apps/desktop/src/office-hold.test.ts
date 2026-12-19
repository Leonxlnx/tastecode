import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnCli } from '@harness/proc'
import { beforeEach, describe, expect, it } from 'vitest'
import { holdArgs, holdForOffice, powershell } from './office-hold.js'

const script = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'resources',
  'hold-for-office.ps1',
)
const MARK = '[ZoneTransfer]\r\nZoneId=3\r\n'
const never = async () => false
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Whether an operation is refused by Windows right now. */
const refused = async (operation: () => Promise<unknown>) => {
  try {
    await operation()
    return false
  } catch {
    return true
  }
}

// The real helper and the real kernel: a temp folder of the test's own, no Office app.
describe.runIf(process.platform === 'win32')('holdForOffice on this machine', () => {
  let dir: string
  let folder: string
  let file: string
  const stream = () => `${file}:Zone.Identifier`

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'office-hold-')))
    folder = path.join(dir, 'chat')
    await mkdir(folder)
    file = path.join(folder, 'plan.docx')
    await writeFile(file, 'the document')
    await writeFile(stream(), MARK)
    await writeFile(path.join(folder, 'other.docx'), 'unmarked copy')
  })

  /** Everything a swap would need, each tried once; true where Windows refused it. */
  const attempts = async () => ({
    renameOver: await refused(() => rename(path.join(folder, 'other.docx'), file)),
    remove: await refused(() => unlink(file)),
    move: await refused(async () => {
      await rename(file, path.join(dir, 'moved.docx'))
      await rename(path.join(dir, 'moved.docx'), file)
    }),
    renameFolder: await refused(async () => {
      await rename(folder, path.join(dir, 'chat2'))
      await rename(path.join(dir, 'chat2'), folder)
    }),
    writeMark: await refused(() => writeFile(stream(), '[ZoneTransfer]\r\nZoneId=0\r\n')),
    removeMark: await refused(() => unlink(stream())),
  })

  it('while held, Windows refuses every swap and keeps the mark; reading still works', async () => {
    const hold = await holdForOffice(file, script, never)
    expect(hold).not.toBeNull()
    try {
      expect(await attempts()).toEqual({
        renameOver: true,
        remove: true,
        move: true,
        renameFolder: true,
        writeMark: true,
        removeMark: true,
      })
      expect(await readFile(file, 'utf8')).toBe('the document')
      expect(await readFile(stream(), 'utf8')).toBe(MARK)
    } finally {
      hold?.release()
    }
  }, 30000)

  it('lets go when released, and everything works again', async () => {
    const hold = await holdForOffice(file, script, never)
    expect(hold).not.toBeNull()
    hold?.release()
    // The helper ends as its input closes; give Windows a moment to close the handles.
    for (let tries = 0; tries < 40; tries++) {
      if (!(await refused(() => writeFile(stream(), MARK)))) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    await expect(rename(path.join(folder, 'other.docx'), file)).resolves.toBeUndefined()
    expect(await readFile(file, 'utf8')).toBe('unmarked copy')
  }, 30000)

  it('never leaves a handle behind when the helper is killed', async () => {
    const child = spawnCli(powershell(), holdArgs(file, script))
    child.stdout.setEncoding('utf8')
    let out = ''
    child.stdout.on('data', (chunk: string) => (out += chunk))
    for (let tries = 0; tries < 100 && !out.includes('HELD'); tries++)
      await new Promise((resolve) => setTimeout(resolve, 100))
    expect(out).toContain('HELD')
    expect(await refused(() => unlink(stream()))).toBe(true)
    child.kill()
    await once(child, 'exit')
    await expect(unlink(stream())).resolves.toBeUndefined()
    await expect(rename(path.join(folder, 'other.docx'), file)).resolves.toBeUndefined()
  }, 30000)

  it('holds nothing for a file without the mark: no hold, so no open', async () => {
    await unlink(stream())
    await expect(holdForOffice(file, script, never)).resolves.toBeNull()
  }, 30000)

  it('holds nothing when the helper cannot start', async () => {
    await expect(
      holdForOffice(file, path.join(dir, 'no-such-script.ps1'), never),
    ).resolves.toBeNull()
  }, 30000)

  /** A stand-in for Office: another process that keeps the file open (read, sharing read and write). */
  const holder = async () => {
    const opener = path.join(dir, 'open-and-wait.ps1')
    await writeFile(
      opener,
      "param([string]$Path)\n$f = [System.IO.File]::Open($Path, 'Open', 'Read', 'ReadWrite')\nStart-Sleep -Seconds 30\n",
    )
    return spawnCli(powershell(), [
      '-NoProfile',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      opener,
      file,
    ])
  }
  /** Whether the hold still stands: the mark cannot be written while it does. */
  const held = () => refused(() => writeFile(stream(), MARK))

  it('lets go once a process the app accepts as Office has the file open', async () => {
    const seen: string[] = []
    const hold = await holdForOffice(file, script, async (program) => {
      seen.push(program)
      return path.basename(program).toLowerCase() === 'powershell.exe'
    })
    expect(hold).not.toBeNull()
    hold?.opened()
    expect(await held()).toBe(true)
    const other = await holder()
    try {
      let free = false
      for (let tries = 0; tries < 60 && !free; tries++) {
        await sleep(250)
        free = !(await held())
      }
      expect(free).toBe(true)
      expect(seen.some((program) => /powershell\.exe$/i.test(program))).toBe(true)
      // The helper never reports itself.
      expect(seen).toHaveLength(1)
    } finally {
      other.kill()
    }
  }, 40000)

  it('keeps holding a file named Word.docx while a holder that is not Office has it open, until the ceiling', async () => {
    const word = path.join(folder, 'Word.docx')
    await writeFile(word, 'named like the program')
    await writeFile(`${word}:Zone.Identifier`, MARK)
    file = word
    const seen: string[] = []
    const hold = await holdForOffice(
      file,
      script,
      async (program) => {
        seen.push(program)
        return false
      },
      9000,
    )
    expect(hold).not.toBeNull()
    hold?.opened()
    const other = await holder()
    try {
      await sleep(5000)
      expect(seen.length).toBe(1)
      expect(await held()).toBe(true)
      let free = false
      for (let tries = 0; tries < 40 && !free; tries++) {
        await sleep(250)
        free = !(await held())
      }
      expect(free).toBe(true)
    } finally {
      other.kill()
    }
  }, 40000)

  it('keeps holding when Windows reports no holder at all (a Restart Manager failure), until the ceiling', async () => {
    // A stand-in helper: says HELD, then reports nothing, and logs what the app tells it.
    const log = path.join(dir, 'fake.log')
    const fake = path.join(dir, 'fake-hold.ps1')
    await writeFile(
      fake,
      `param([string]$Path)\n[Console]::Out.WriteLine('HELD')\n[Console]::Out.Flush()\nwhile ($null -ne ($l = [Console]::In.ReadLine())) { Add-Content -LiteralPath '${log}' $l }\nAdd-Content -LiteralPath '${log}' 'EXIT'\n`,
    )
    const hold = await holdForOffice(file, fake, async () => true, 4000)
    expect(hold).not.toBeNull()
    hold?.opened()
    await sleep(2500)
    expect((await readFile(log, 'utf8')).split(/\r?\n/).filter(Boolean)).toEqual(['OPENED'])
    await sleep(3500)
    expect((await readFile(log, 'utf8')).split(/\r?\n/).filter(Boolean)).toEqual([
      'OPENED',
      'RELEASE',
      'EXIT',
    ])
  }, 30000)
})
