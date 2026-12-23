import type { PullRequestCheck, PullRequestDetail } from '@yolren/contracts'
import { describe, expect, it } from 'vitest'
import { checksOf, unread } from './checks'

type State = PullRequestCheck['state']
const read = (
  states: State[],
  rollup: PullRequestDetail['rollup'],
  checksTotal = states.length,
) => ({ checks: states.map((state, at) => ({ name: `check ${at}`, state })), rollup, checksTotal })

describe('what the checks of a pull request come to', () => {
  it('counts them when it has them all', () => {
    expect(checksOf(read(['failing', 'passing', 'pending'], 'failing'))).toEqual({
      state: 'failing',
      title: '1 check failing',
      about: '1 passed, 1 failed',
    })
    expect(checksOf(read(['pending', 'passing', 'skipped'], 'pending'))).toEqual({
      state: 'pending',
      title: 'Checks are running',
      about: '1 of 2 done',
    })
    expect(checksOf(read(['passing', 'passing'], 'passing'))).toEqual({
      state: 'passing',
      title: 'All checks passed',
      about: '2 checks',
    })
    expect(checksOf(read([], ''))).toBeNull()
  })

  it('never says they passed when one that was not read fails or runs', () => {
    const first = Array.from({ length: 100 }, (): State => 'passing')
    const failing = read(first, 'failing', 140)
    expect(checksOf(failing)).toEqual({
      state: 'failing',
      title: 'Checks failing',
      about: '100 passed, 0 failed, 40 more on GitHub',
    })
    expect(unread(failing)).toBe(40)
    expect(checksOf(read(first, 'pending', 140))).toMatchObject({ state: 'pending' })
    expect(checksOf(read(first, 'passing', 140))).toMatchObject({
      state: 'passing',
      about: '100 checks, 40 more on GitHub',
    })
  })
})
