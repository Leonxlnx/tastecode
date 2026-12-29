import { expect, it } from 'vitest'
import { linkIssue } from './errors'

it.each([
  ['local_network_denied', 'Local Network is off', 'settings'],
  ['offline', 'No network', 'retry'],
  ['refused', 'Syntax isn’t answering', 'retry'],
  ['link_timeout', 'Link timed out', 'retry'],
  ['closed', 'Connection closed', 'retry'],
  ['disabled', 'Phone access is off', 'retry'],
  ['not_paired', 'Phone no longer paired', 'scan'],
  ['pairing_used', 'Code already used', 'scan'],
  ['pairing_expired', 'Code no longer valid', 'scan'],
  ['update_required', 'Versions don’t match', 'retry'],
  ['wrong_computer', 'Computer not verified', 'retry'],
  ['bad_key', 'Couldn’t pair', 'scan'],
  ['bad_hello', 'Couldn’t pair', 'scan'],
  ['keychain', 'Couldn’t save pairing', 'scan'],
  ['integrity', 'Secure link interrupted', 'retry'],
  ['encrypt', 'Secure link interrupted', 'retry'],
  ['timeout', 'No address answered', 'retry'],
  ['unreachable', 'No address answered', 'retry'],
  ['not_found', 'No address answered', 'retry'],
  ['no_address', 'No address answered', 'retry'],
  ['unknown', 'Couldn’t connect', 'retry'],
])('%s gives one recovery action', (code, title, action) => {
  expect(linkIssue(code!)).toMatchObject({ title, action, message: expect.stringMatching(/\.$/) })
})

it('does not claim the shared desktop refusal proves expiry or reuse', () => {
  expect(linkIssue('pairing_expired').message).toContain('expired, was used or was cancelled')
})
