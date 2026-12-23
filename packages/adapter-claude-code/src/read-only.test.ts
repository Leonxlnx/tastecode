import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readOnlyOptions } from './read-only.js'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true })
})

/** A config folder and a project, with what each settings file holds. */
function folders(files: { user?: string; project?: string; local?: string }) {
  const root = mkdtempSync(path.join(tmpdir(), 'harness-claude-read-only-'))
  directories.push(root)
  const config = path.join(root, 'config')
  const project = path.join(root, 'project')
  mkdirSync(config)
  mkdirSync(path.join(project, '.claude'), { recursive: true })
  const put = (file: string, text: string | undefined) => {
    if (text !== undefined) writeFileSync(file, text)
  }
  put(path.join(config, 'settings.json'), files.user)
  put(path.join(project, '.claude', 'settings.json'), files.project)
  put(path.join(project, '.claude', 'settings.local.json'), files.local)
  return [config, project] as const
}

describe('a session held to reading', () => {
  it('leaves out what the user allows and keeps what they deny or have asked about', async () => {
    const options = await readOnlyOptions(
      ...folders({
        user: '\uFEFF{"permissions":{"allow":["Bash(npm run *)","Edit"],"deny":["Read(./.env)"]}}',
        project: '{"permissions":{"deny":["Read(./.env)","WebFetch"],"ask":["Bash(git log *)"]}}',
        local: '{"permissions":{"allow":["Write"],"deny":"not a list"},"model":"opus"}',
      }),
    )
    expect(options).toEqual({
      disallowedTools: ['Edit', 'Write', 'NotebookEdit'],
      managedSettings: {
        allowManagedPermissionRulesOnly: true,
        permissions: { ask: ['Bash(git log *)'], deny: ['Read(./.env)', 'WebFetch'] },
        sandbox: { autoAllowBashIfSandboxed: false },
      },
    })
  })

  it('holds without settings, and with a file that cannot be read', async () => {
    for (const files of [{}, { user: '{ not json', project: '[]', local: '{"permissions":1}' }]) {
      const { managedSettings } = await readOnlyOptions(...folders(files))
      expect(managedSettings).toMatchObject({
        allowManagedPermissionRulesOnly: true,
        permissions: { ask: [], deny: [] },
      })
    }
  })
})
