import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { openProjectFile, opensForLooking, tooWide } from './open-project-file.js'

/** The desktop handler of harness:openProjectFile: the shell's two calls recorded, the home folder elsewhere. */
const recorders = () => ({
  openPath: vi.fn(async (_file: string) => ''),
  showItemInFolder: vi.fn((_file: string) => {}),
  homedir: () => path.join(os.tmpdir(), 'not-the-chat-folder'),
})

describe('openProjectFile', () => {
  let root: string
  let deps = recorders()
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

  it('reads only the last extension, in any case', () => {
    expect(opensForLooking('a.txt.PDF')).toBe(true)
    expect(opensForLooking('a.pdf.exe')).toBe(false)
    expect(opensForLooking('.pdf')).toBe(false)
    expect(opensForLooking('noext')).toBe(false)
  })
})
