import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { systemProgram } from '@harness/proc/locate'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runTool, type Tool } from './tools'

const windows = process.platform === 'win32'
let root = ''

/** A program called `name` in `folder` that prints the path it was started by. */
function program(folder: string, name: string): string {
  mkdirSync(folder, { recursive: true })
  const file = path.join(folder, windows ? `${name}.exe` : name)
  if (windows) copyFileSync(systemProgram('where'), file)
  else {
    writeFileSync(file, '#!/bin/sh\necho "$0"\n')
    chmodSync(file, 0o755)
  }
  return file
}

beforeEach(() => {
  // `where` answers with long names, and the temporary folder can have a short one.
  root = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'host-tools-')))
})
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))

describe('a tool started in an opened folder', () => {
  it('is never one from that folder, though PATH has a folder in it', async () => {
    const project = path.join(root, 'project')
    const inside = path.join(project, 'bin')
    const elsewhere = path.join(root, 'tools')
    const planted = program(inside, 'stand-in')
    const tool: Tool = {
      file: planted,
      name: 'stand-in',
      shim: false,
      env: { ...process.env, PATH: [inside, elsewhere].join(path.delimiter) },
    }
    // Nowhere else: it does not run at all.
    expect(await runTool(tool, [], { cwd: project })).toEqual({
      code: null,
      stdout: '',
      stderr: '',
    })

    const own = program(elsewhere, 'stand-in')
    // `where` lists every stand-in on its PATH, so the folder is gone from that too.
    const said = await runTool(tool, windows ? ['$PATH:stand-in.exe'] : [], { cwd: project })
    expect(said.stdout.trim()).toBe(own)
    // In any other folder PATH counts as it is.
    const other = path.join(root, 'other')
    mkdirSync(other)
    const there = await runTool(tool, windows ? ['$PATH:stand-in.exe'] : [], { cwd: other })
    expect(there.stdout).toContain(planted)
  }, 60_000)
})
