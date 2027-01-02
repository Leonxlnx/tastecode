import { describe, expect, it } from 'vitest'
import { whyFailed } from './whyFailed'

describe('why a turn failed', () => {
  const cases: [error: string, said: RegExp][] = [
    ['stream disconnected before completion: error sending request', /connection was lost/],
    ['request to https://api.example.com failed, reason: getaddrinfo ENOTFOUND', /connection/],
    ['TypeError: fetch failed', /connection was lost/],
    ['[unknown] Premature close', /connection was lost/],
    ['[unavailable] http/2 stream closed with error code NGHTTP2_CANCEL', /connection was lost/],
    ['API Error: 529 {"type":"overloaded_error","message":"Overloaded"}', /very busy/],
    ['unexpected status 503 Service Unavailable', /very busy/],
    ['429 Too Many Requests', /Too many requests/],
    ['API Error: 500 Internal server error', /service had a problem/],
    ['prompt is too long: 210044 tokens > 200000 maximum', /too long for the model/],
    ['Your input exceeds the context window of this model', /too long for the model/],
    ['The model `large-2` does not exist or you do not have access to it', /can’t be used/],
    ['400 Bad Request: {"error":{"message":"The model x-1 does not exist"}}', /can’t be used/],
    ['The process exited with code 1', /stopped unexpectedly/],
  ]
  for (const [error, said] of cases)
    it(`says it in plain words: ${error}`, () => {
      const why = whyFailed(error)
      expect(why.said).toMatch(said)
      expect(why.next).toBeTruthy()
      // The agent's own words are still there to read and to pass on.
      expect(why.own).toBe(error)
    })

  it('leaves what is plain already, and what it does not know, as it came', () => {
    for (const error of [
      'The agent is signed out. Sign in again in Settings › Accounts.',
      'No more credit.',
      'MCP error -32000: Connection closed',
      '400 Bad Request: {"error":{"message":"messages: at least one is required"}}',
      'The agent stopped answering',
      'It read 500 files and then gave up.',
    ])
      expect(whyFailed(error)).toEqual({ said: error })
  })

  it('says something where the agent gave no reason', () => {
    expect(whyFailed(undefined).said).toMatch(/went wrong/)
    expect(whyFailed('  ').said).toMatch(/went wrong/)
  })
})
