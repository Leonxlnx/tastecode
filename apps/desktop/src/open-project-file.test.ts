import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  symlink,
  writeFile,
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  markFromInternet,
  openProjectFile,
  opensForLooking,
  opensWhenMarked,
  tooWide,
  zoneOf,
  type OpenFileDeps,
} from './open-project-file.js'

/** The desktop handler of harness:openProjectFile: the shell's two calls recorded, the home folder elsewhere. */
const recorders = () => ({
  openPath: vi.fn(async (_file: string) => ''),
  showItemInFolder: vi.fn((_file: string) => {}),
  homedir: () => path.join(os.tmpdir(), 'not-the-chat-folder'),
  // Office documents open only on Windows and only once marked: the tests below say which.
  platform: 'linux' as NodeJS.Platform,
})
type Deps = ReturnType<typeof recorders> & Pick<OpenFileDeps, 'markFromInternet'>

describe('openProjectFile', () => {
  let root: string
  let deps: Deps = recorders()
  const at = (...parts: string[]) => path.join(root, ...parts)

  beforeEach(async () => {
    root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'open-project-file-')))
    deps = recorders()
    for (const name of [
      'report.pdf',
      'photo.PNG',
      'page.html',
      'tune.mp3',
      'notes.docx',
      'guide.chm',
      'check.py',
      'macro.docm',
      'setup.exe',
      'run.cmd',
      'link.lnk',
      'tool.desktop',
      'script.terminal',
      'Makefile',
      'archive.zip',
      'data.csv',
      'readme.md',
    ])
      await writeFile(at(name), 'x')
    await mkdir(at('Report.app', 'Contents', 'MacOS'), { recursive: true })
    await writeFile(at('Report.app', 'Contents', 'MacOS', 'Report'), '#!/bin/sh\n')
    await mkdir(at('docs.pdf'))
  })

  it('opens pictures, PDF, pages and media with their app', async () => {
    for (const name of ['report.pdf', 'photo.PNG', 'page.html', 'tune.mp3']) {
      deps.openPath.mockClear()
      await expect(openProjectFile(at(name), root, deps)).resolves.toBe('')
      expect(deps.openPath).toHaveBeenCalledWith(at(name))
    }
    expect(deps.showItemInFolder).not.toHaveBeenCalled()
  })

  it('shows every other type in its folder instead, unknown types and no extension included', async () => {
    for (const name of [
      'notes.docx',
      'guide.chm',
      'check.py',
      'macro.docm',
      'setup.exe',
      'run.cmd',
      'link.lnk',
      'tool.desktop',
      'script.terminal',
      'Makefile',
      'archive.zip',
      'data.csv',
      'readme.md',
    ]) {
      deps.showItemInFolder.mockClear()
      await expect(openProjectFile(at(name), root, deps)).resolves.toBe('shown')
      expect(deps.showItemInFolder).toHaveBeenCalledWith(at(name))
    }
    expect(deps.openPath).not.toHaveBeenCalled()
  })

  it('never opens a folder: an app bundle and a folder named like a document are shown', async () => {
    await expect(openProjectFile(at('Report.app'), root, deps)).resolves.toBe('shown')
    await expect(openProjectFile(at('docs.pdf'), root, deps)).resolves.toBe('shown')
    expect(deps.openPath).not.toHaveBeenCalled()
    expect(deps.showItemInFolder).toHaveBeenCalledWith(at('Report.app'))
  })

  it('refuses a path outside the chat folder, .. included', async () => {
    await expect(openProjectFile(path.join(root, '..', 'x.pdf'), root, deps)).rejects.toThrow()
    await expect(openProjectFile(at('missing.pdf'), root, deps)).rejects.toThrow()
    expect(deps.openPath).not.toHaveBeenCalled()
  })

  it('opens nothing when the chat folder is the home folder', async () => {
    deps.homedir = () => root
    await expect(openProjectFile(at('report.pdf'), root, deps)).resolves.toBe('shown')
    expect(deps.openPath).not.toHaveBeenCalled()
  })

  it('opens nothing when the chat folder holds the home folder: home, above it, a drive root', async () => {
    deps.homedir = () => path.join(root, 'someone')
    await expect(openProjectFile(at('report.pdf'), root, deps)).resolves.toBe('shown')
    expect(deps.openPath).not.toHaveBeenCalled()
    const home = path.join(path.parse(root).root, 'Users', 'someone')
    expect(tooWide(path.join(path.parse(root).root, 'Users'), home)).toBe(true)
    expect(tooWide(home, home)).toBe(true)
    expect(tooWide(path.parse(root).root, home)).toBe(true)
    expect(tooWide(path.join(home, 'work', 'site'), home)).toBe(false)
    expect(tooWide(path.join(path.parse(root).root, 'Users', 'someone-else'), home)).toBe(false)
  })

  describe('Office documents', () => {
    const OFFICE = ['notes.docx', 'sheet.xlsx', 'deck.pptx', 'notes.odt', 'sheet.ods', 'deck.odp']
    const LEGACY = [
      'old.doc',
      'old.xls',
      'old.ppt',
      'macro.docm',
      'macro.xlsm',
      'macro.pptm',
      'text.rtf',
      'addin.xlam',
      'tmpl.dotm',
    ]
    /** The Windows path with the mark recorded in order with the open. */
    const onWindows = (marks = true) => {
      const order: string[] = []
      deps.platform = 'win32'
      deps.markFromInternet = vi.fn(async (file: string) => {
        order.push(`mark ${file}`)
        return marks
      })
      deps.openPath.mockImplementation(async (file: string) => {
        order.push(`open ${file}`)
        return ''
      })
      return order
    }

    beforeEach(async () => {
      for (const name of [...OFFICE, ...LEGACY]) await writeFile(at(name), 'x')
    })

    it('on Windows opens each of the six once it is marked, the mark first', async () => {
      for (const name of OFFICE) {
        const order = onWindows()
        await expect(openProjectFile(at(name), root, deps)).resolves.toBe('')
        expect(order).toEqual([`mark ${at(name)}`, `open ${at(name)}`])
      }
      expect(deps.showItemInFolder).not.toHaveBeenCalled()
    })

    it('on Windows shows the file in its folder when the mark fails', async () => {
      for (const name of OFFICE) {
        const order = onWindows(false)
        deps.showItemInFolder.mockClear()
        await expect(openProjectFile(at(name), root, deps)).resolves.toBe('shown')
        expect(order).toEqual([`mark ${at(name)}`])
        expect(deps.showItemInFolder).toHaveBeenCalledWith(at(name))
      }
    })

    it('on macOS and Linux shows them in their folder and marks nothing', async () => {
      for (const platform of ['darwin', 'linux'] as const) {
        for (const name of OFFICE) {
          const order = onWindows()
          deps.platform = platform
          await expect(openProjectFile(at(name), root, deps)).resolves.toBe('shown')
          expect(order).toEqual([])
        }
      }
      expect(opensWhenMarked('a.docx', 'darwin')).toBe(false)
      expect(opensWhenMarked('a.docx', 'linux')).toBe(false)
      expect(opensWhenMarked('a.DOCX', 'win32')).toBe(true)
    })

    it('keeps legacy and macro types off on every platform', async () => {
      for (const name of LEGACY) {
        const order = onWindows()
        await expect(openProjectFile(at(name), root, deps)).resolves.toBe('shown')
        expect(order).toEqual([])
      }
    })

    it('marks the real path, not the path of a link to it', async () => {
      await mkdir(at('real'))
      await writeFile(at('real', 'memo.docx'), 'x')
      await symlink(at('real'), at('via'), 'junction')
      const order = onWindows()
      await expect(openProjectFile(at('via', 'memo.docx'), root, deps)).resolves.toBe('')
      expect(order).toEqual([`mark ${at('real', 'memo.docx')}`, `open ${at('real', 'memo.docx')}`])
    })

    it('opens nothing when the file is swapped while it is marked', async () => {
      await writeFile(at('other.docx'), 'y')
      onWindows()
      deps.markFromInternet = vi.fn(async (file: string) => {
        await rename(at('other.docx'), file)
        return true
      })
      await expect(openProjectFile(at('notes.docx'), root, deps)).resolves.toBe('shown')
      expect(deps.openPath).not.toHaveBeenCalled()
    })

    it('still holds the other rules: outside the chat folder, home, a folder named .docx', async () => {
      const order = onWindows()
      const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'open-office-outside-')))
      await writeFile(path.join(outside, 'leak.docx'), 'x')
      await expect(openProjectFile(path.join(outside, 'leak.docx'), root, deps)).rejects.toThrow()
      await expect(openProjectFile(path.join(root, '..', 'x.docx'), root, deps)).rejects.toThrow()
      await mkdir(at('folder.docx'))
      await expect(openProjectFile(at('folder.docx'), root, deps)).resolves.toBe('shown')
      deps.homedir = () => root
      await expect(openProjectFile(at('notes.docx'), root, deps)).resolves.toBe('shown')
      expect(order).toEqual([])
    })
  })

  it('reads only the last extension, in any case', () => {
    expect(opensForLooking('a.txt.PDF')).toBe(true)
    expect(opensForLooking('a.pdf.exe')).toBe(false)
    expect(opensForLooking('.pdf')).toBe(false)
    expect(opensForLooking('noext')).toBe(false)
  })
})

describe('zoneOf', () => {
  it('reads the zone of a Zone.Identifier text', () => {
    expect(zoneOf('[ZoneTransfer]\r\nZoneId=3\r\n')).toBe(3)
    expect(zoneOf('[ZoneTransfer]\nHostUrl=https://x\nZoneId = 4\n')).toBe(4)
    expect(zoneOf('[ZoneTransfer]\r\n')).toBeNull()
    expect(zoneOf('')).toBeNull()
  })
})

// The mark itself, on this machine's disk: an NTFS stream next to the file's data.
describe.runIf(process.platform === 'win32')('markFromInternet on NTFS', () => {
  let file: string
  const stream = () => `${file}:Zone.Identifier`

  beforeEach(async () => {
    const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mark-from-internet-')))
    file = path.join(dir, 'notes.docx')
    await writeFile(file, 'the document')
  })

  it('writes ZoneId=3 and reads it back, the document untouched', async () => {
    await expect(markFromInternet(file)).resolves.toBe(true)
    expect(zoneOf(await readFile(stream(), 'utf8'))).toBe(3)
    expect(await readFile(file, 'utf8')).toBe('the document')
  })

  it('keeps a stricter mark and an equal one as they are', async () => {
    const restricted = '[ZoneTransfer]\r\nZoneId=4\r\nHostUrl=https://example.invalid/\r\n'
    await writeFile(stream(), restricted)
    await expect(markFromInternet(file)).resolves.toBe(true)
    expect(await readFile(stream(), 'utf8')).toBe(restricted)
    const internet = '[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://example.invalid/\r\n'
    await writeFile(stream(), internet)
    await expect(markFromInternet(file)).resolves.toBe(true)
    expect(await readFile(stream(), 'utf8')).toBe(internet)
  })

  it('raises a weaker mark to the internet zone', async () => {
    await writeFile(stream(), '[ZoneTransfer]\r\nZoneId=1\r\n')
    await expect(markFromInternet(file)).resolves.toBe(true)
    expect(zoneOf(await readFile(stream(), 'utf8'))).toBe(3)
  })

  it('fails on a read-only file without a mark, so it is not opened', async () => {
    await chmod(file, 0o444)
    try {
      await expect(markFromInternet(file)).resolves.toBe(false)
    } finally {
      await chmod(file, 0o666)
    }
  })

  it('fails for a file that is not there', async () => {
    await expect(markFromInternet(`${file}.missing`)).resolves.toBe(false)
  })
})
