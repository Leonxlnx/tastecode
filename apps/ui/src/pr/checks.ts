/**
 * What a pull request's checks come to, for its page. The host reads the first hundred of them
 * and GitHub's own fold of all: where the two differ, a check that isn't among those read
 * decides, and GitHub's word stands.
 */
import type { PullRequestDetail } from '@yolren/contracts'

type Counted = Pick<PullRequestDetail, 'checks' | 'checksTotal' | 'rollup'>

const checksWord = (n: number) => `${n} ${n === 1 ? 'check' : 'checks'}`

/** How many of its checks aren't listed here. */
export const unread = (detail: Counted) => Math.max(0, detail.checksTotal - detail.checks.length)

export function checksOf(detail: Counted): {
  state: 'failing' | 'pending' | 'passing'
  title: string
  about: string
} | null {
  if (detail.checks.length === 0 && detail.rollup === '') return null
  const count = (state: string) => detail.checks.filter((check) => check.state === state).length
  const failing = count('failing')
  const passing = count('passing')
  const more = unread(detail)
  const rest = more > 0 ? `, ${more} more on GitHub` : ''
  if (failing > 0 || detail.rollup === 'failing')
    return {
      state: 'failing',
      title: failing > 0 && more === 0 ? `${checksWord(failing)} failing` : 'Checks failing',
      about: `${passing} passed, ${failing} failed${rest}`,
    }
  if (count('pending') > 0 || detail.rollup === 'pending')
    return {
      state: 'pending',
      title: 'Checks are running',
      about: `${passing} of ${detail.checks.length - count('skipped')} done${rest}`,
    }
  return { state: 'passing', title: 'All checks passed', about: `${checksWord(passing)}${rest}` }
}
