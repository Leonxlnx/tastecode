import type { HighlightOptions } from 'streamdown'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { HighlighterRequest, HighlighterResponse } from './highlighter-protocol.js'
import { DARK_THEME, LIGHT_THEME } from './highlighter-config.js'
import { shikiPlugin } from './highlighter.js'

const workerRequests: HighlighterRequest[] = []

class SyntaxWorker {
  onmessage: ((event: MessageEvent<HighlighterResponse>) => void) | null = null
  onerror: (() => void) | null = null

  postMessage(request: HighlighterRequest): void {
    workerRequests.push(request)
    queueMicrotask(() => {
      const response: HighlighterResponse =
        request.type === 'warm'
          ? { type: 'warmed', id: request.id }
          : {
              type: 'highlighted',
              id: request.id,
              result: {
                tokens: [[{ content: request.code, htmlStyle: { color: '#cf222e' } }]],
              },
            }
      this.onmessage?.({ data: response } as MessageEvent<HighlighterResponse>)
    })
  }

  terminate(): void {}
}

beforeAll(() => {
  vi.useFakeTimers()
  vi.stubGlobal('Worker', SyntaxWorker)
})

afterAll(async () => {
  await vi.runAllTimersAsync()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('syntax highlighter loading', () => {
  it.each([
    { language: '', code: 'first\nsecond' },
    { language: 'bad label', code: 'x' },
    { language: 'cpp', code: 'x'.repeat(65_537) },
  ])('keeps a cold plain fence out of the worker ($language)', async ({ code, language }) => {
    vi.resetModules()
    workerRequests.length = 0
    const loaded = vi.fn()
    vi.doMock('./highlighter-runtime.js', async (importOriginal) => {
      loaded()
      return importOriginal()
    })
    const { shikiPlugin: cold } = await import('./highlighter.js')
    const options = { code, language, themes: [LIGHT_THEME, DARK_THEME] } as HighlightOptions
    const callback = vi.fn()
    expect(cold.highlight(options, callback)).toEqual({
      tokens: code.split('\n').map((content) => [{ content }]),
    })
    await vi.dynamicImportSettled()
    expect(loaded).not.toHaveBeenCalled()
    expect(workerRequests).toHaveLength(0)
    expect(callback).not.toHaveBeenCalled()

    const eligible = { ...options, language: 'cpp', code: 'x'.repeat(65_536) } as const
    await new Promise<void>((resolve) =>
      cold.highlight(eligible, (result) => {
        callback(result)
        resolve()
      }),
    )
    expect(workerRequests.map((request) => request.type)).toEqual(['warm', 'highlight'])
    expect(loaded).toHaveBeenCalledOnce()
    expect(callback).toHaveBeenCalledOnce()
    vi.doUnmock('./highlighter-runtime.js')
    workerRequests.length = 0
  })

  it('keeps code plain while its worker loads, then updates every waiting block', async () => {
    const code = 'const answer: number = 42'
    const options = {
      code,
      language: 'typescript',
      themes: [LIGHT_THEME, DARK_THEME],
    } as const
    let resolveHighlighted:
      | ((result: {
          tokens: Array<Array<{ content: string; htmlStyle?: Record<string, string> }>>
        }) => void)
      | undefined
    const highlighted = new Promise<{
      tokens: Array<Array<{ content: string; htmlStyle?: Record<string, string> }>>
    }>((resolve) => {
      resolveHighlighted = resolve
    })
    let resolveDuplicate:
      | ((result: {
          tokens: Array<Array<{ content: string; htmlStyle?: Record<string, string> }>>
        }) => void)
      | undefined
    const duplicate = new Promise<{
      tokens: Array<Array<{ content: string; htmlStyle?: Record<string, string> }>>
    }>((resolve) => {
      resolveDuplicate = resolve
    })
    const initial = shikiPlugin.highlight(options as never, resolveHighlighted as never) as {
      tokens: Array<Array<{ content: string; htmlStyle?: Record<string, string> }>>
    }
    const duplicateInitial = shikiPlugin.highlight(options as never, resolveDuplicate as never)
    expect(
      initial.tokens
        .flat()
        .map((token) => token.content)
        .join(''),
    ).toBe(code)
    expect(initial.tokens.flat().some((token) => token.htmlStyle)).toBe(false)
    expect(duplicateInitial?.tokens.flat().some((token) => token.htmlStyle)).toBe(false)

    const [result, duplicateResult] = await Promise.all([highlighted, duplicate])
    expect(
      result.tokens
        .flat()
        .map((token) => token.content)
        .join(''),
    ).toBe(code)
    expect(result.tokens.flat().some((token) => token.htmlStyle)).toBe(true)
    expect(duplicateResult).toEqual(result)
    expect(workerRequests.map((request) => request.type)).toEqual(['warm', 'highlight'])
    expect(workerRequests[0]).toMatchObject({ type: 'warm', languages: ['typescript'] })
  })
})
