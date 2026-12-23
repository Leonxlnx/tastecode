import { describe, expect, it } from 'vitest'
import { linkOf, linkSettings, parseSettings } from './branch-link.js'

const set = (values: { [key: string]: string }) =>
  parseSettings(
    Object.entries(values)
      .map(([key, value]) => `${key}\n${value}\u0000`)
      .join(''),
  )
const origin = { 'remote.origin.url': 'https://github.com/org/project.git' }

describe('where a branch belongs, from its own settings', () => {
  it('is nowhere else for a branch of this repository', () => {
    expect(linkOf(set(origin), 'fix')).toEqual({})
    expect(
      linkOf(
        set({ ...origin, 'branch.fix.remote': 'origin', 'branch.fix.merge': 'refs/heads/fix' }),
        'fix',
      ),
    ).toEqual({})
    // git's own name for this very repository.
    expect(
      linkOf(set({ 'branch.fix.remote': '.', 'branch.fix.merge': 'refs/heads/main' }), 'fix'),
    ).toEqual({})
  })

  it("is the fork gh wrote the address of, and that fork's branch", () => {
    const settings = set({
      ...origin,
      'branch.mara/main.remote': 'https://github.com/mara/project.git',
      'branch.mara/main.pushremote': 'https://github.com/mara/project.git',
      'branch.mara/main.merge': 'refs/heads/main',
    })
    expect(linkOf(settings, 'mara/main')).toEqual({
      address: 'https://github.com/mara/project.git',
      repository: 'mara/project',
      branch: 'main',
    })
  })

  it('is a remote other than origin only under its own name there', () => {
    const settings = (branch: string, merge: string) =>
      set({
        ...origin,
        'remote.mara.url': 'git@github.com:mara/project.git',
        [`branch.${branch}.remote`]: 'mara',
        [`branch.${branch}.merge`]: `refs/heads/${merge}`,
      })
    expect(linkOf(settings('fix', 'fix'), 'fix')).toEqual({
      repository: 'mara/project',
      branch: 'fix',
    })
    // Started from theirs: a branch of your own.
    expect(linkOf(settings('fix', 'main'), 'fix')).toEqual({})
  })

  it('is a pull request nobody else may push to', () => {
    expect(
      linkOf(
        set({ ...origin, 'branch.fix.remote': 'origin', 'branch.fix.merge': 'refs/pull/12/head' }),
        'fix',
      ),
    ).toEqual({ pull: 12, repository: 'org/project' })
  })

  it("reads only that branch's settings, whatever is in its name", () => {
    const pattern = new RegExp(linkSettings('fix(a).b+{c}|$d').at(-1)!)
    expect(pattern.test('branch.fix(a).b+{c}|$d.remote')).toBe(true)
    expect(pattern.test('branch.fix(a)xb+{c}|$d.remote')).toBe(false)
    expect(pattern.test('branch.other.remote')).toBe(false)
    expect(pattern.test('remote.origin.url')).toBe(true)
  })
})
