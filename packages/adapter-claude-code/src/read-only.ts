import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Options } from '@anthropic-ai/claude-agent-sdk'
import { staysOnThisComputer } from '@harness/proc/network-links'
import { z } from 'zod'

const Rules = z.array(z.string()).catch([])
const SettingsSchema = z.object({ permissions: z.object({ ask: Rules, deny: Rules }) })
type RestrictingRules = z.infer<typeof SettingsSchema>['permissions']

/** What a settings file denies or has asked about; one that cannot be read has no rules. A link
 * that came with the `project` is only followed to a place on this computer. */
async function restrictingRules(file: string, project?: string): Promise<RestrictingRules> {
  try {
    if (project !== undefined && !(await staysOnThisComputer(file, project)))
      return { ask: [], deny: [] }
    const source = (await readFile(file, 'utf8')).replace(/^\uFEFF/, '')
    return SettingsSchema.parse(JSON.parse(source)).permissions
  } catch {
    return { ask: [], deny: [] }
  }
}

/**
 * What holds a session to reading, whatever the user's own settings allow. Asking first is not
 * enough: an edit or a command that one of their allow rules covers runs unasked, and so does
 * any command in their sandbox. So the tools that edit are out, and no allow rule counts, while
 * Claude Code goes on running commands that only read. The switch for that leaves out the rules
 * that restrict as well, so those are handed over here.
 *
 * On a computer whose administrator manages Claude Code, that policy stands in place of this
 * one: the tools that edit stay out, but the user's allow rules count.
 */
export async function readOnlyOptions(
  configDir: string,
  workspacePath: string,
): Promise<Pick<Options, 'disallowedTools' | 'managedSettings'>> {
  const project = path.join(workspacePath, '.claude')
  const rules = await Promise.all([
    restrictingRules(path.join(configDir, 'settings.json')),
    restrictingRules(path.join(project, 'settings.json'), workspacePath),
    restrictingRules(path.join(project, 'settings.local.json'), workspacePath),
  ])
  const all = (kind: keyof RestrictingRules) => [...new Set(rules.flatMap((one) => one[kind]))]
  return {
    disallowedTools: ['Edit', 'Write', 'NotebookEdit'],
    managedSettings: {
      allowManagedPermissionRulesOnly: true,
      permissions: { ask: all('ask'), deny: all('deny') },
      sandbox: { autoAllowBashIfSandboxed: false },
    },
  }
}
