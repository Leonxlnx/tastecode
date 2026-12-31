import { describe, expect, it } from 'vitest'
import { readableApiError, signedOutError } from './api-error.js'

describe('signedOutError', () => {
  it('tells a sign-in error from any other', () => {
    expect(signedOutError('Invalid API key · Please run /login')).toBe(true)
    expect(signedOutError('API Error: 401 {"type":"error"}')).toBe(true)
    expect(
      signedOutError('API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}'),
    ).toBe(false)
    expect(signedOutError('Claude Code ended the turn without an answer.')).toBe(false)
  })
})

describe('readableApiError', () => {
  it.each([
    [
      'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your rate limit."}}',
      "Claude's rate limit was reached: This request would exceed your rate limit. Try again in a few minutes.",
    ],
    [
      'API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"Extra usage is required for long context requests"}}',
      "Claude's rate limit was reached: Extra usage is required for long context requests. Try again in a few minutes.",
    ],
    [
      'API Error: 429 {"type":"error","error":{"type":"rate_limit_error"}}',
      "Claude's rate limit was reached. Try again in a few minutes.",
    ],
    [
      'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      'Claude is overloaded right now. Try again in a few minutes.',
    ],
    ['API Error: 529 overloaded', 'Claude is overloaded right now. Try again in a few minutes.'],
    [
      'API Error: 500 {"type":"error","error":{"type":"api_error"}}',
      "Claude's servers had a problem (error 500). Try again in a few minutes.",
    ],
    [
      'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Claude Code 2.1.278 does not support this model; version 2.1.280 or newer is required.","details":{"error_code":"claude_code_version_too_old"}}}',
      'Claude refused the request: Claude Code 2.1.278 does not support this model; version 2.1.280 or newer is required.',
    ],
    // Signed out, or the sign-in ran out: there is no /login here, so the way back in is told.
    [
      'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. Please obtain a new token or refresh your existing token."}} · Please run /login',
      'Claude Code is signed out. Sign in again in Settings › Accounts.',
    ],
    [
      'Invalid API key · Please run /login',
      'Claude Code is signed out. Sign in again in Settings › Accounts.',
    ],
    // The CLI's hint after the JSON stays.
    [
      'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Prompt is too long"}} · Run /compact first',
      'Claude refused the request: Prompt is too long. Run /compact first.',
    ],
    // Held error texts joined one per line: the first one is told.
    [
      'API Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"First"}}\nAPI Error: 400 {"type":"error","error":{"type":"invalid_request_error","message":"Second"}}',
      'Claude refused the request: First.',
    ],
    ['API Error: 413 Request too large', 'Claude refused the request: Request too large.'],
    [
      'API Error: 403 {"type":"error","error":{"type":"permission_error"}}',
      'Claude refused the request (error 403).',
    ],
    [
      'API Error: 401 {"type":"error",',
      'Claude Code is signed out. Sign in again in Settings › Accounts.',
    ],
  ])('says %s in a sentence', (raw, sentence) => {
    expect(readableApiError(raw)).toBe(sentence)
  })

  it.each([
    'API Error: Request was aborted.',
    'Prompt is too long',
    'The answer, which mentions API Error: 429 in passing.',
    '',
  ])('leaves other text as it came: %j', (text) => {
    expect(readableApiError(text)).toBe(text)
  })
})
