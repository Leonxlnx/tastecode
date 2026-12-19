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
    const hold = await holdForOffice(file, script)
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
    const hold = await holdForOffice(file, script)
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
    await expect(holdForOffice(file, script)).resolves.toBeNull()
  }, 30000)

  it('holds nothing when the helper cannot start', async () => {
    await expect(holdForOffice(file, path.join(dir, 'no-such-script.ps1'))).resolves.toBeNull()
  }, 30000)
})
