import { expect, it } from 'vitest'
import { acpAccount } from './account.js'

it('does not assume an unknown agent is authenticated', async () => {
  expect(await acpAccount('unregistered')).toEqual({ signedIn: false })
})
