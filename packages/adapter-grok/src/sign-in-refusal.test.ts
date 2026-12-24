import { describe, expect, it } from 'vitest'
import { GROK_SIGN_IN_AGAIN, grokSignInRefusal, grokSignInRefusalFromData } from './adapter.js'

describe('grokSignInRefusalFromData', () => {
  it('formats structured 401 refusals from xAI with sign-in guidance and strips diagnostics', () => {
    const message =
      'Unauthorized (401) from https://api.x.ai/v1/chat/completions: token expired\n\n  Model:     grok-4.6\n  Auth:      OAuth\n  Available: grok-4.6, grok-4.5'
    expect(grokSignInRefusalFromData({ message, http_status: 401 })).toBe(
      `Unauthorized (401) from https://api.x.ai/v1/chat/completions: token expired ${GROK_SIGN_IN_AGAIN}`,
    )
    expect(
      grokSignInRefusal(`Internal error: ${JSON.stringify({ message, http_status: 401 })}`),
    ).toBe(grokSignInRefusalFromData({ message, http_status: 401 }))
  })

  it('omits Grok sign-in guidance for third-party 401s unless Grok asks for grok login, and ignores non-401', () => {
    const thirdParty =
      'Unauthorized (401) from https://api.kilo.ai/v1/chat/completions: bad key\n\n  Model: kilo'
    expect(grokSignInRefusalFromData({ message: thirdParty, http_status: 401 })).toBe(
      'Unauthorized (401) from https://api.kilo.ai/v1/chat/completions: bad key',
    )
    expect(grokSignInRefusalFromData({ message: thirdParty, http_status: 500 })).toBeUndefined()
    expect(grokSignInRefusalFromData({ message: '   ', http_status: 401 })).toBeUndefined()
  })
})
