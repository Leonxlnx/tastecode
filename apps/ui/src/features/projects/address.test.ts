import { describe, expect, it } from 'vitest'
import { repoAddress, repoName } from './address'

describe('what a person puts in to clone', () => {
  it.each([
    ['https://github.com/owner/name', 'https://github.com/owner/name'],
    ['https://github.com/owner/name.git', 'https://github.com/owner/name.git'],
    ['  owner/name ', 'https://github.com/owner/name'],
    ['github.com/owner/name', 'https://github.com/owner/name'],
    ['www.github.com/owner/name/', 'https://github.com/owner/name'],
    // A page of it, from the browser.
    ['https://github.com/owner/name/tree/main/src', 'https://github.com/owner/name'],
    ['https://github.com/owner/name/pull/12#discussion', 'https://github.com/owner/name'],
    ['https://github.com/owner/name?tab=readme-ov-file', 'https://github.com/owner/name'],
    // A line from a guide.
    ['git clone https://github.com/owner/name.git', 'https://github.com/owner/name.git'],
    ['git clone --depth=1 git@github.com:owner/name.git shop', 'git@github.com:owner/name.git'],
    ['gh repo clone owner/name', 'https://github.com/owner/name'],
    ['gh repo clone owner/name -- --depth 1', 'https://github.com/owner/name'],
    // What an option takes is not the repository.
    ['git clone -b release/1.0 https://github.com/owner/name', 'https://github.com/owner/name'],
    ['git clone --depth 1 https://github.com/owner/name', 'https://github.com/owner/name'],
    ['$ git clone "https://github.com/owner/name"', 'https://github.com/owner/name'],
    // Elsewhere an address is taken as it is: groups go as deep as they like there.
    ['https://gitlab.com/group/sub/name', 'https://gitlab.com/group/sub/name'],
    ['https://gitlab.com/group/name/-/tree/main', 'https://gitlab.com/group/name'],
    ['https://git.example.invalid/name', 'https://git.example.invalid/name'],
    ['ssh://git@example.invalid/name', 'ssh://git@example.invalid/name'],
  ])('%s', (typed, address) => {
    expect(repoAddress(typed)).toBe(address)
  })

  it.each([
    '',
    'shop',
    'https://',
    'https://github.com/owner',
    './shop',
    '~/shop',
    '../shop',
    'a/b/c',
    'git clone -b release/1.0',
    'git clone feature/login shop',
  ])('is no repository yet: "%s"', (typed) => {
    expect(repoAddress(typed)).toBeNull()
  })

  it('names the folder as git would', () => {
    expect(repoName('https://github.com/owner/name.git')).toBe('name')
    expect(repoName('git@github.com:owner/name.git')).toBe('name')
  })
})
