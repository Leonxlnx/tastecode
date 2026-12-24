import { expect, it } from 'vitest'
import { acpAccount } from './account.js'

it('does not assume an unknown agent or one without a probe is authenticated', async () => {
  expect(await acpAccount('unregistered')).toEqual({ signedIn: false })
  expect(await acpAccount('qwen')).toEqual({ signedIn: false })
})
