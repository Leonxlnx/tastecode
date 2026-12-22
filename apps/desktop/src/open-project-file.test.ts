import {
  chmod,
  link,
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
  isOfficeCommand,
  isOfficeHandler,
  markFromInternet,
  officeOpens,
  openProjectFile,
  opensForLooking,
  opensWhenMarked,
  tooWide,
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
type Deps = ReturnType<typeof recorders> &
  Pick<
    OpenFileDeps,
    | 'markFromInternet'
    | 'officeOpens'
    | 'markedExactly'
    | 'holdForOffice'
    | 'officeCommand'
    | 'startProgram'
    | 'log'
  >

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
    const OFFICE = ['notes.docx', 'sheet.xlsx', 'deck.pptx']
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
      'notes.odt',
      'sheet.ods',
      'deck.odp',
    ]
    /** The Windows path with the mark recorded in order with the open. */
    const onWindows = (marks = true) => {
      const order: string[] = []
      deps.platform = 'win32'
      deps.officeOpens = vi.fn(async (_extension: string) => true)
      deps.markFromInternet = vi.fn(async (file: string) => {
        order.push(`mark ${file}`)
        return marks
      })
      deps.markedExactly = vi.fn(async (file: string) => {
        order.push(`check mark ${file}`)
        return true
      })
      deps.holdForOffice = vi.fn(async (file: string) => {
        order.push(`hold ${file}`)
        return {
          opened: () => order.push('opened'),
          release: () => order.push('release'),
        }
      })
      deps.openPath.mockImplementation(async (file: string) => {
        order.push(`open ${file}`)
        return ''
      })
      return order
    }
    /** What a successful open does, in order. */
    const opens = (file: string) => [
      `mark ${file}`,
      `hold ${file}`,
      `check mark ${file}`,
      `open ${file}`,
      'opened',
    ]

    beforeEach(async () => {
      for (const name of [...OFFICE, ...LEGACY]) await writeFile(at(name), 'x')
    })

    it('on Windows opens each of the three once it is marked, the mark first', async () => {
      for (const name of OFFICE) {
        const order = onWindows()
        await expect(openProjectFile(at(name), root, deps)).resolves.toBe('')
        expect(order).toEqual(opens(at(name)))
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
      expect(order).toEqual(opens(at('real', 'memo.docx')))
    })

    it('shows them in their folder when Microsoft Office is not their program, and marks nothing', async () => {
      for (const name of OFFICE) {
        const order = onWindows()
        deps.officeOpens = vi.fn(async (_extension: string) => false)
        await expect(openProjectFile(at(name), root, deps)).resolves.toBe('shown')
        expect(order).toEqual([])
        expect(deps.officeOpens).toHaveBeenCalledWith(path.extname(name))
      }
    })

    it('never marks or opens a file with a second name (a hard link may lead outside)', async () => {
      const outside = await realpath(await mkdtemp(path.join(os.tmpdir(), 'open-office-hard-')))
      await writeFile(path.join(outside, 'secret.docx'), 'x')
      await link(path.join(outside, 'secret.docx'), at('linked.docx'))
      const order = onWindows()
      await expect(openProjectFile(at('linked.docx'), root, deps)).resolves.toBe('shown')
      expect(order).toEqual([])
    })

    it('writes one line to the app log when the hold starts, and when it cannot', async () => {
      const lines: string[] = []
      onWindows()
      deps.log = (text) => void lines.push(text)
      await expect(openProjectFile(at('notes.docx'), root, deps)).resolves.toBe('')
      expect(lines).toEqual(['Office hold on a .docx started'])
      deps.holdForOffice = vi.fn(async () => null)
      await expect(openProjectFile(at('notes.docx'), root, deps)).resolves.toBe('shown')
      expect(lines.at(-1)).toBe('Office hold on a .docx could not start: shown in its folder')
      expect(lines.join('\n')).not.toContain(root)
    })

    it('opens nothing without a hold, and lets go when a check under the hold fails', async () => {
      for (const name of OFFICE) {
        const order = onWindows()
        deps.holdForOffice = vi.fn(async (file: string) => {
          order.push(`hold ${file}`)
          return null
        })
        await expect(openProjectFile(at(name), root, deps)).resolves.toBe('shown')
        expect(order).toEqual([`mark ${at(name)}`, `hold ${at(name)}`])
      }
      const order = onWindows()
      deps.markedExactly = vi.fn(async (file: string) => {
        order.push(`check mark ${file}`)
        return false
      })
      await expect(openProjectFile(at('notes.docx'), root, deps)).resolves.toBe('shown')
      expect(order).toEqual([
        `mark ${at('notes.docx')}`,
        `hold ${at('notes.docx')}`,
        `check mark ${at('notes.docx')}`,
        'release',
      ])
      expect(deps.openPath).not.toHaveBeenCalled()
    })

    it('makes the last checks while held: a file swapped before the hold is not opened', async () => {
      await writeFile(at('other.docx'), 'y')
      const order = onWindows()
      deps.holdForOffice = vi.fn(async (file: string) => {
        // The swap lands just before Windows holds the file.
        await rename(at('other.docx'), file)
        order.push(`hold ${file}`)
        return { opened: () => order.push('opened'), release: () => order.push('release') }
      })
      await expect(openProjectFile(at('notes.docx'), root, deps)).resolves.toBe('shown')
      expect(order).toEqual([`mark ${at('notes.docx')}`, `hold ${at('notes.docx')}`, 'release'])
      expect(deps.openPath).not.toHaveBeenCalled()
    })

    it('lets go at once when the default app fails to start', async () => {
      const order = onWindows()
      deps.openPath.mockImplementation(async (file: string) => {
        order.push(`open ${file}`)
        return 'no app'
      })
      await expect(openProjectFile(at('notes.docx'), root, deps)).resolves.toBe('failed')
      expect(order.at(-1)).toBe('release')
    })

    it('holds nothing and opens nothing without the helper script', async () => {
      onWindows()
      delete deps.holdForOffice
      await expect(openProjectFile(at('notes.docx'), root, deps)).resolves.toBe('shown')
      expect(deps.openPath).not.toHaveBeenCalled()
    })

    it('starts the verified program itself with the file as its own argument, even a name starting with -', async () => {
      await writeFile(at('-n.docx'), 'x')
      const order = onWindows()
      delete deps.officeOpens
      deps.officeCommand = vi.fn(async () => '"C:\\Office\\WINWORD.EXE" /n "%1"')
      const started: string[][] = []
      deps.startProgram = vi.fn(async (program: string, args: string[]) => {
        started.push([program, ...args])
        return { pid: 1, started: 0, program, running: () => true }
      })
      await expect(openProjectFile(at('-n.docx'), root, deps)).resolves.toBe('')
      expect(started).toEqual([['C:\\Office\\WINWORD.EXE', '/n', at('-n.docx')]])
      expect(path.isAbsolute(started[0]?.[2] ?? '')).toBe(true)
      expect(deps.openPath).not.toHaveBeenCalled()
      expect(order.at(-1)).toBe('opened')
    })

    it('shows a file in its folder when the verified command takes it by DDE: no shell, no app chooser', async () => {
      const order = onWindows()
      delete deps.officeOpens
      deps.officeCommand = vi.fn(
        async () =>
          '"C:\\AppV\\sftdde.exe" "Microsoft Excel Starter 2010 9014006604070000" Excel /dde',
      )
      await expect(openProjectFile(at('sheet.xlsx'), root, deps)).resolves.toBe('shown')
      expect(order).toEqual([])
      expect(deps.openPath).not.toHaveBeenCalled()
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

describe('isOfficeCommand and officeOpens', () => {
  const word = '"C:\\Program Files\\Microsoft Office\\root\\Office16\\WINWORD.EXE" /n "%1" /o "%u"'
  it("accepts only Office's own program in the class's open command", () => {
    expect(isOfficeCommand('.docx', word)).toBe(true)
    expect(isOfficeCommand('.xlsx', 'C:\\Office\\EXCEL.EXE /dde')).toBe(true)
    expect(isOfficeCommand('.pptx', '"D:\\o\\POWERPNT.EXE" "%1"')).toBe(true)
    expect(isOfficeCommand('.docx', '"C:\\Suite\\writer.exe" "%1"')).toBe(false)
    expect(isOfficeCommand('.docx', '"C:\\x\\cvh.exe" "Microsoft Word Starter" /n "%1"')).toBe(
      false,
    )
    expect(isOfficeCommand('.docx', '"C:\\Office\\EXCEL.EXE" "%1"')).toBe(false)
    expect(isOfficeCommand('.docx', '"C:\\evil\\WINWORD.EXE.bat" "%1"')).toBe(false)
    expect(isOfficeCommand('.docx', null)).toBe(false)
  })

  it('needs both an Office class and its program; anything unreadable is no', async () => {
    const registry =
      (values: Record<string, string>) => async (key: string, value: string | null) =>
        values[`${key}|${value ?? ''}`] ?? null
    const exts = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\.docx'
    const office = {
      [`${exts}\\UserChoice|ProgId`]: 'Word.Document.12',
      'HKCR\\Word.Document.12\\shell\\open\\command|': word,
    }
    await expect(officeOpens('.docx', registry(office))).resolves.toBe(true)
    // An Office-compatible suite that took over Word's class name.
    await expect(
      officeOpens(
        '.docx',
        registry({
          ...office,
          'HKCR\\Word.Document.12\\shell\\open\\command|': '"C:\\S\\w.exe" "%1"',
        }),
      ),
    ).resolves.toBe(false)
    // No open command readable.
    await expect(
      officeOpens('.docx', registry({ [`${exts}\\UserChoice|ProgId`]: 'Word.Document.12' })),
    ).resolves.toBe(false)
    // The machine's class when the person chose nothing.
    await expect(
      officeOpens(
        '.docx',
        registry({
          'HKCR\\.docx|': 'Word.Document.12',
          'HKCR\\Word.Document.12\\shell\\open\\command|': word,
        }),
      ),
    ).resolves.toBe(true)
    await expect(officeOpens('.docx', registry({}))).resolves.toBe(false)
  })
})

describe('isOfficeHandler', () => {
  it("accepts only Microsoft Office's own class for the type, every one of them", () => {
    expect(isOfficeHandler('.docx', ['Word.Document.12'])).toBe(true)
    expect(isOfficeHandler('.xlsx', ['Excel.Sheet.12'])).toBe(true)
    expect(isOfficeHandler('.pptx', ['PowerPoint.Show.12'])).toBe(true)
    expect(isOfficeHandler('.docx', ['Word.Document.12', 'LibreOffice.WriterDocument.1'])).toBe(
      false,
    )
    expect(isOfficeHandler('.docx', ['Excel.Sheet.12'])).toBe(false)
    expect(isOfficeHandler('.docx', ['Applications\\soffice.exe'])).toBe(false)
    expect(isOfficeHandler('.docx', ['Word.Document.12.evil'])).toBe(false)
    expect(isOfficeHandler('.docx', [])).toBe(false)
    expect(isOfficeHandler('.odt', ['Word.OpenDocumentText.12'])).toBe(false)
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
    expect(await readFile(stream(), 'utf8')).toBe('[ZoneTransfer]\r\nZoneId=3\r\n')
    expect(await readFile(file, 'utf8')).toBe('the document')
  })

  it('keeps nothing already there and writes the stream whole, any stream', async () => {
    for (const planted of [
      '[ZoneTransfer]\r\nZoneId=4\r\nHostUrl=https://example.invalid/\r\n',
      '\uFEFF[ZoneTransfer]\r\nZoneId=4\r\n',
      '[ZoneTransfer]\r\nZoneId=3\r\nReferrerUrl=https://example.invalid/\r\n',
      '[Other]\r\nZoneId=3\r\n[ZoneTransfer]\r\nZoneId=0\r\n',
      '[ZoneTransfer]\r\nZoneId=1\r\n',
    ]) {
      await writeFile(stream(), planted)
      await expect(markFromInternet(file)).resolves.toBe(true)
      expect(await readFile(stream(), 'utf8')).toBe('[ZoneTransfer]\r\nZoneId=3\r\n')
    }
  })

  it('fails on a read-only file without a mark, so it is not opened', async () => {
    await chmod(file, 0o444)
    try {
      await expect(markFromInternet(file)).resolves.toBe(false)
    } finally {
      await chmod(file, 0o666)
    }
  })

  it('finds no Office for a type nobody registered', async () => {
    await expect(officeOpens('.no-such-type-here')).resolves.toBe(false)
  })

  it('fails for a file that is not there', async () => {
    await expect(markFromInternet(`${file}.missing`)).resolves.toBe(false)
  })
})
