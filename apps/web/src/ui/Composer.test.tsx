// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { rememberedChipTokens, resetRememberedChipTokens } from '../composer-chip-memory.js'
import { emptyThread, reduce } from '../thread-store.js'
import type { Transport } from '../transport.js'
import { TestTransport } from '../test-transport.js'
import { Composer, composerResourceTriggerAt } from './Composer.js'
import {
  browserCommentChipText,
  composerChips,
  composerChipText,
  composerWireText,
  hasComposerChips,
} from './composer-chips.js'
import {
  browserCommentBlock,
  newBrowserCommentId,
  rememberBrowserComment,
  resetBrowserComments,
} from './browser-comments.js'

const bridge = vi.hoisted(() => ({
  isMacOS: vi.fn(() => false),
  pickFiles: vi.fn(),
  previewViewedImage: vi.fn(),
  revealPath: vi.fn(),
  savePastedFile: vi.fn(),
}))
const preloadThread = vi.hoisted(() => vi.fn())

vi.mock('../bridge.js', () => ({
  isMacOS: bridge.isMacOS,
  pickFiles: bridge.pickFiles,
  previewViewedImage: bridge.previewViewedImage,
  revealPath: bridge.revealPath,
  savePastedFile: bridge.savePastedFile,
}))
vi.mock('./LazyThread.js', () => ({ preloadThread }))

function legacyComposerResourceTriggerAt(text: string, cursor: number) {
  const beforeCursor = text.slice(0, cursor)
  const match = /(^|[\s([{])([/$@])([\w.:-]*)$/.exec(beforeCursor)
  if (!match) return undefined
  const marker = match[2]
  if (marker !== '/' && marker !== '$' && marker !== '@') return undefined
  const query = match[3] ?? ''
  const start = cursor - query.length - 1
  if (marker === '/' && text.slice(0, start).trim() !== '') return undefined
  let end = cursor
  while (end < text.length && /[\w.:-]/.test(text[end]!)) end += 1
  return { marker, query, start, end }
}

beforeEach(() => {
  localStorage.clear()
  resetRememberedChipTokens()
  resetBrowserComments()
  bridge.isMacOS.mockReturnValue(false)
  bridge.pickFiles.mockResolvedValue([])
  bridge.previewViewedImage.mockResolvedValue(undefined)
  bridge.savePastedFile.mockResolvedValue({
    path: '/tmp/pasted-image.png',
    name: 'pasted-image.png',
  })
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:pasted-image'),
  })
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('composer resource triggers', () => {
  it('finds each supported marker and its complete token', () => {
    expect(composerResourceTriggerAt('@skill', 6)).toEqual({
      marker: '@',
      query: 'skill',
      start: 0,
      end: 6,
    })
    expect(composerResourceTriggerAt('Use ($server.foo:bar-baz)', 24)).toEqual({
      marker: '$',
      query: 'server.foo:bar-baz',
      start: 5,
      end: 24,
    })
    expect(composerResourceTriggerAt('/command-name', 13)).toEqual({
      marker: '/',
      query: 'command-name',
      start: 0,
      end: 13,
    })
  })

  it('opens slash commands only at the start of the message', () => {
    expect(composerResourceTriggerAt('Run /command-name', 17)).toBeUndefined()
    expect(composerResourceTriggerAt('Use (/context', 13)).toBeUndefined()
    expect(composerResourceTriggerAt('first line\n/context', 19)).toBeUndefined()
    expect(composerResourceTriggerAt('  \n /con', 8)).toEqual({
      marker: '/',
      query: 'con',
      start: 4,
      end: 8,
    })
    expect(composerResourceTriggerAt('Ask $skill', 10)).toMatchObject({ marker: '$' })
    expect(composerResourceTriggerAt('Ask @docs', 9)).toMatchObject({ marker: '@' })
  })

  it('opens slash commands after skill and server chips, but not after a command or text', () => {
    const cook = composerChipText('$cook', 'skill')
    const docs = composerChipText('@docs', 'mcp')
    const goal = composerChipText('/goal', 'command')
    const design = composerChipText('/design', 'skill')
    const atEnd = (text: string) => composerResourceTriggerAt(text, text.length)

    const picks = `${cook} ${docs}\n /go`
    expect(atEnd(picks)).toEqual({
      marker: '/',
      query: 'go',
      start: picks.length - 3,
      end: picks.length,
    })
    // A slash token already leads, or words come first.
    expect(atEnd(`${goal} /go`)).toBeUndefined()
    expect(atEnd(`${design} /go`)).toBeUndefined()
    expect(atEnd(`${cook} fix /go`)).toBeUndefined()
    expect(atEnd(`fix ${cook} /go`)).toBeUndefined()
    // What an edit left of a cut chip is no chip.
    expect(atEnd(`${cook.slice(0, 3)} /go`)).toBeUndefined()
    expect(atEnd(`${cook.slice(3)} /go`)).toBeUndefined()
  })

  it('extends the replacement range past a cursor inside the token', () => {
    expect(composerResourceTriggerAt('Ask @skill-more now', 10)).toEqual({
      marker: '@',
      query: 'skill',
      start: 4,
      end: 15,
    })
  })

  it('rejects embedded markers and lists TasteCode commands like any other', () => {
    expect(composerResourceTriggerAt('email@example.com', 17)).toBeUndefined()
    expect(composerResourceTriggerAt('Run /side', 9)).toBeUndefined()
    expect(composerResourceTriggerAt('/btw', 4)).toEqual({
      marker: '/',
      query: 'btw',
      start: 0,
      end: 4,
    })
    expect(composerResourceTriggerAt('/feedback', 9)).toEqual({
      marker: '/',
      query: 'feedback',
      start: 0,
      end: 9,
    })
  })

  it('preserves resource names longer than the fast scan window', () => {
    const query = 'x'.repeat(300)
    expect(composerResourceTriggerAt(`@${query}`, query.length + 1)).toEqual({
      marker: '@',
      query,
      start: 0,
      end: query.length + 1,
    })
  })

  it('matches the previous parser across token boundaries and cursor positions', () => {
    const prefixes = ['', ' ', '\t', '(', '[', '{', 'a', '.', ')']
    const markers = ['/', '$', '@']
    const queries = [
      '',
      'a',
      'side',
      'btw',
      'feedback',
      'foo.bar',
      'foo-bar',
      'foo:bar',
      'foo/bar',
      'é',
    ]
    const suffixes = ['', ' rest', '-tail', ')']
    for (const prefix of prefixes) {
      for (const marker of markers) {
        for (const query of queries) {
          for (const suffix of suffixes) {
            const text = `${prefix}${marker}${query}${suffix}`
            for (let cursor = 0; cursor <= text.length; cursor += 1) {
              expect(composerResourceTriggerAt(text, cursor)).toEqual(
                legacyComposerResourceTriggerAt(text, cursor),
              )
            }
          }
        }
      }
    }
  })
})

describe('Composer loading controls', () => {
  function expectSkeleton(label: string, className: string) {
    const labelElement = screen.getByText(label)
    const status = labelElement.closest('[role="status"]') as HTMLElement
    expect(labelElement.classList.contains('visually-hidden')).toBe(true)
    expect(status.classList.contains('skeleton-group')).toBe(true)
    expect(status.classList.contains(className)).toBe(true)
    expect(status.getAttribute('aria-busy')).toBe('true')
    expect(status.hasAttribute('tabindex')).toBe(false)
    expect(status.querySelector('button, input, [tabindex]')).toBeNull()
    expect(status.querySelectorAll('.skeleton[aria-hidden="true"]').length).toBeGreaterThan(0)
    expect(screen.queryByText(/^Loading(?: models?)?…$/)).toBeNull()
    return status
  }

  it('keeps the model trigger skeleton through discovery and its first lazy load', async () => {
    const view = renderComposer(vi.fn(), { modelsLoaded: false })
    expectSkeleton('Loading model', 'composer-skeleton-model')
    expect(screen.queryByRole('button', { name: 'Model and reasoning' })).toBeNull()

    view.rerenderComposer({
      modelsLoaded: true,
      models: [
        {
          key: 'codex:model',
          provider: 'codex',
          sourceName: 'Codex',
          mark: 'openai',
          model: {
            id: 'model',
            displayName: 'Test model',
            isDefault: true,
            reasoningEfforts: [],
            serviceTiers: [],
          },
        },
      ],
    })
    expectSkeleton('Loading model', 'composer-skeleton-model')
    expect(await screen.findByRole('button', { name: 'Model and reasoning' })).toBeTruthy()
    expect(screen.queryByText('Loading model')).toBeNull()
  })

  it('removes the model placeholder when discovery finishes without models', () => {
    const view = renderComposer(vi.fn(), { modelsLoaded: false })
    expectSkeleton('Loading model', 'composer-skeleton-model')
    view.rerenderComposer({ modelsLoaded: true })
    expect(screen.queryByText('Loading model')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Model and reasoning' })).toBeNull()
  })

  it('keeps the permission frame disabled until its icon and label arrive', () => {
    const onApprovalChange = vi.fn()
    const view = renderComposer(vi.fn(), { approvalLoading: true, onApprovalChange })
    const button = screen.getByRole('button', { name: 'Permissions' }) as HTMLButtonElement
    const status = expectSkeleton('Loading permissions', 'composer-skeleton-permission')
    expect(button.contains(status)).toBe(true)
    // The compact composer hides the label; this icon keeps the chip from being an empty square.
    expect(status.querySelector('svg.composer-skeleton-permission__glyph')).not.toBeNull()
    expect(button.disabled).toBe(true)
    fireEvent.click(button)
    expect(screen.queryByRole('menu')).toBeNull()
    expect(onApprovalChange).not.toHaveBeenCalled()

    view.rerenderComposer({ approvalLoading: false })
    expect(screen.getByRole('button', { name: 'Permissions' })).toBe(button)
    expect(button.disabled).toBe(false)
    expect(button.textContent).toBe('Ask first')
    expect(screen.queryByText('Loading permissions')).toBeNull()
  })

  it('replaces the attachment slot with the real button once support is known', () => {
    const view = renderComposer(vi.fn(), {
      attachmentsLoading: true,
      attachmentsSupported: false,
    })
    const status = expectSkeleton('Loading attachments', 'composer-skeleton-attachment')
    expect(status.parentElement?.classList.contains('tools')).toBe(true)
    expect(status.previousElementSibling).toBeNull()
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull()

    view.rerenderComposer({ attachmentsLoading: false, attachmentsSupported: true })
    expect(screen.getByRole('button', { name: 'Attach files' }).previousElementSibling).toBeNull()
    expect(screen.queryByText('Loading attachments')).toBeNull()
  })

  it('keeps the voice slot through status discovery and its first lazy load', async () => {
    const view = renderComposer(vi.fn(), { voiceLoading: true })
    const status = expectSkeleton('Loading voice', 'composer-skeleton-voice')
    expect(status.querySelector('.skeleton--circle')).toBeTruthy()
    expect(status.nextElementSibling?.classList.contains('composer__send-beam')).toBe(true)
    expect(screen.queryByRole('button', { name: 'Record voice note' })).toBeNull()

    view.rerenderComposer({ voiceLoading: false, voiceAvailable: true })
    expectSkeleton('Loading voice', 'composer-skeleton-voice')
    // The voice button is a lazy chunk; a slow Windows runner needed over 1 s for it.
    expect(
      await screen.findByRole('button', { name: 'Record voice note' }, { timeout: 5000 }),
    ).toBeTruthy()
    expect(screen.queryByText('Loading voice')).toBeNull()
  })

  it('does not reserve an idle voice control while a turn is running', () => {
    renderComposer(vi.fn(), { voiceLoading: true, running: true })
    expect(screen.queryByText('Loading voice')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Record voice note' })).toBeNull()
  })

  // The new-chat context row floats above the prompt card, so the beam wraps only the card.
  it('floats the new-chat context row above the design beam', () => {
    const view = renderComposer(vi.fn(), { newSession: true })
    const beam = document.querySelector('.composer__design-beam')
    expect(document.querySelector('.composer__shelf--context')).toBeTruthy()
    expect(beam?.querySelector('.composer__shelf--context')).toBeNull()
    expect(beam?.querySelector('.composer__prompt')).toBeTruthy()

    view.rerenderComposer({ newSession: false })
    const chatBeam = document.querySelector('.composer__design-beam')
    expect(document.querySelector('.composer__shelf--context')).toBeNull()
    expect(chatBeam?.querySelector('.composer__prompt')).toBeTruthy()
  })

  it('replaces the branch placeholder in the new-session shelf', () => {
    const view = renderComposer(vi.fn(), { branchesLoading: true, branches: [] })
    const status = expectSkeleton('Loading branches', 'composer-skeleton-branch')
    expect(status.parentElement?.classList.contains('composer__shelf')).toBe(true)
    expect(screen.queryByRole('button', { name: 'Choose branch' })).toBeNull()

    view.rerenderComposer({ branchesLoading: false, branches: ['main'] })
    expect(screen.getByRole('button', { name: 'Choose branch' })).toBeTruthy()
    expect(screen.queryByText('Loading branches')).toBeNull()
  })

  it('does not offer “Choose project” before the project list has arrived', () => {
    const view = renderComposer(vi.fn(), {
      projects: [],
      projectPath: undefined,
      projectName: undefined,
      projectsLoading: true,
    })
    const project = screen.getByRole('button', { name: 'Choose project' })
    expect(project.querySelector('.skeleton')).not.toBeNull()
    expect(project.textContent).toBe('')

    view.rerenderComposer({ projectsLoading: false })
    expect(project.querySelector('.skeleton')).toBeNull()
    expect(project.textContent).toBe('Choose project')
  })

  it('removes unavailable controls after loading without leaving false placeholders', () => {
    const view = renderComposer(vi.fn(), {
      attachmentsLoading: true,
      attachmentsSupported: false,
      voiceLoading: true,
      branchesLoading: true,
      branches: [],
    })
    expectSkeleton('Loading attachments', 'composer-skeleton-attachment')
    expectSkeleton('Loading voice', 'composer-skeleton-voice')
    expectSkeleton('Loading branches', 'composer-skeleton-branch')
    view.rerenderComposer({
      attachmentsLoading: false,
      voiceLoading: false,
      branchesLoading: false,
    })
    expect(screen.queryByText(/^Loading (attachments|voice|branches)$/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Record voice note' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Choose branch' })).toBeNull()
  })

  it('does not replace known controls with placeholders during a refresh', async () => {
    renderComposer(vi.fn(), {
      attachmentsLoading: true,
      branchesLoading: true,
      voiceLoading: true,
      voiceAvailable: true,
    })
    expect(screen.getByRole('button', { name: 'Attach files' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Choose branch' })).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Record voice note' })).toBeTruthy()
    expect(screen.queryByText(/^Loading (attachments|voice|branches)$/)).toBeNull()
  })

  it('opens a non-interactive resource frame before the picker chunk arrives', async () => {
    renderComposer(vi.fn(), { transport: populatedResourceTransport() })
    const textarea = screen.getByRole('textbox', { name: 'Message' })
    textarea.focus()
    for (const [marker, name, loading] of [
      ['/', 'Commands and skills', 'Loading commands and skills…'],
      ['$', 'Skills', 'Loading skills…'],
      ['@', 'MCP servers', 'Loading MCP servers…'],
    ] as const) {
      fireEvent.change(textarea, { target: { value: marker } })
      const status = expectSkeleton(loading, 'skeleton-group')
      const list = screen.getByRole('listbox', { name })
      expect(list.classList.contains('composer-skeleton-picker__list')).toBe(true)
      expect(list.parentElement?.classList.contains('composer-skeleton-picker')).toBe(true)
      expect(textarea.getAttribute('aria-controls')).toBe(list.id)
      expect(
        Array.from(
          status.querySelectorAll<HTMLElement>('.skeleton-row__title'),
          (bar) => bar.style.width,
        ),
      ).toEqual(['108px', '76px', '132px', '92px'])
      expect(document.activeElement).toBe(textarea)
      expect(fireEvent.keyDown(textarea, { key: 'Tab' })).toBe(true)
      fireEvent.keyDown(textarea, { key: 'Escape' })
      expect(screen.queryByText(loading)).toBeNull()
    }

    fireEvent.change(textarea, { target: { value: '$skill' } })
    fireEvent.change(textarea, { target: { value: '$' } })
    expect(
      await screen.findByRole('option', { name: /Airtable CLI/ }, { timeout: 5000 }),
    ).toBeTruthy()
    expect(screen.queryByText('Loading skills…')).toBeNull()
    expect(document.activeElement).toBe(textarea)
  })
})

describe('Composer draft state', () => {
  it('keeps the native draft through unrelated rerenders and submits the latest text', () => {
    const onSend = vi.fn()
    const view = renderComposer(onSend)
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement

    fireEvent.change(composer, { target: { value: '   \n' } })
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(composer, { target: { value: 'Keep this native draft' } })
    view.rerenderComposer({ approval: 'auto' })

    expect(composer.value).toBe('Keep this native draft')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledWith('Keep this native draft', [])
    expect(composer.value).toBe('')
  })

  it('opens feedback for /feedback instead of sending it, even when no provider can send', () => {
    const onSend = vi.fn()
    const onFeedbackCommand = vi.fn()
    const onProjectRequired = vi.fn()
    renderComposer(onSend, {
      onFeedbackCommand,
      onProjectRequired,
      sendAvailability: 'setup-required',
      projectPath: undefined,
    })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement

    fireEvent.change(composer, { target: { value: '/feedback the export button does nothing' } })
    expect(screen.queryByRole('listbox')).toBeNull()
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onFeedbackCommand).toHaveBeenCalledWith('the export button does nothing')
    expect(onSend).not.toHaveBeenCalled()
    expect(onProjectRequired).not.toHaveBeenCalled()
    expect(composer.value).toBe('')
  })

  it('sends /feedback to the provider when the app does not handle it', () => {
    const onSend = vi.fn()
    renderComposer(onSend)
    const composer = screen.getByPlaceholderText('Do anything')
    fireEvent.change(composer, { target: { value: '/feedback hello' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('/feedback hello', [])
  })

  it.each(['/clear', '/new', ' /CLEAR '])(
    'starts a new chat for %s instead of sending it',
    (text) => {
      const onSend = vi.fn()
      const onNewChatCommand = vi.fn()
      renderComposer(onSend, { onNewChatCommand, projectPath: undefined })
      const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
      fireEvent.change(composer, { target: { value: text } })
      fireEvent.keyDown(composer, { key: 'Enter' })
      expect(onNewChatCommand).toHaveBeenCalledTimes(1)
      expect(onSend).not.toHaveBeenCalled()
      expect(composer.value).toBe('')
    },
  )

  it('sends /clear with more words, or with no handler, to the provider as typed', () => {
    const onSend = vi.fn()
    const onNewChatCommand = vi.fn()
    renderComposer(onSend, { onNewChatCommand })
    const composer = screen.getByPlaceholderText('Do anything')
    fireEvent.change(composer, { target: { value: '/clear the build cache' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledWith('/clear the build cache', [])
    expect(onNewChatCommand).not.toHaveBeenCalled()
  })

  it('opens the model picker for /model instead of sending it', async () => {
    const onSend = vi.fn()
    const onModelSelectorOpen = vi.fn()
    renderComposer(onSend, {
      onModelSelectorOpen,
      models: [
        {
          key: 'codex:model',
          provider: 'codex',
          sourceName: 'Codex',
          mark: 'openai',
          model: {
            id: 'model',
            displayName: 'Test model',
            isDefault: true,
            reasoningEfforts: [],
            serviceTiers: [],
          },
        },
      ],
    })
    await screen.findByRole('button', { name: 'Model and reasoning' })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: '/model' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onModelSelectorOpen).toHaveBeenCalledTimes(1)
    expect(onSend).not.toHaveBeenCalled()
    expect(composer.value).toBe('')
  })

  it('opens the model picker while an attachment is saving', async () => {
    const onSend = vi.fn()
    const onModelSelectorOpen = vi.fn()
    renderComposer(onSend, {
      onModelSelectorOpen,
      models: [
        {
          key: 'codex:model',
          provider: 'codex',
          sourceName: 'Codex',
          mark: 'openai',
          model: {
            id: 'model',
            displayName: 'Test model',
            isDefault: true,
            reasoningEfforts: [],
            serviceTiers: [],
          },
        },
      ],
    })
    await screen.findByRole('button', { name: 'Model and reasoning' })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    let finish!: (value: undefined) => void
    bridge.savePastedFile.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    fireEvent.paste(composer, { clipboardData: { files: [new File(['notes'], 'pending.txt')] } })
    expect(bridge.savePastedFile).toHaveBeenCalledOnce()
    fireEvent.change(composer, { target: { value: '/model' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onModelSelectorOpen).toHaveBeenCalledTimes(1)
    expect(onSend).not.toHaveBeenCalled()
    await act(async () => finish(undefined))
    expect(onModelSelectorOpen).toHaveBeenCalledTimes(1)
    expect(composer.value).toBe('')
  })

  it('keeps the remaining draft when a captured save rejects before readiness', async () => {
    const send = vi.fn()
    const view = renderComposer(send, { sendAvailability: 'loading' })
    const area = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    vi.stubGlobal('harness', {
      droppedFilePath: (file: File) => (file.name === 'keep.txt' ? '/work/keep.txt' : undefined),
    })
    fireEvent.drop(area, {
      dataTransfer: { files: [new File(['keep'], 'keep.txt')], types: ['Files'] },
    })
    let rejectSave!: (error: Error) => void
    bridge.savePastedFile.mockReturnValueOnce(
      new Promise((_, reject) => {
        rejectSave = reject
      }),
    )
    fireEvent.paste(area, { clipboardData: { files: [new File(['missing'], 'missing.txt')] } })
    expect(bridge.savePastedFile).toHaveBeenCalledOnce()
    fireEvent.change(area, { target: { value: 'Use both files' } })
    fireEvent.keyDown(area, { key: 'Enter' })
    await act(async () => rejectSave(new Error('save failed')))
    view.rerenderComposer({ sendAvailability: 'ready' })
    expect(send).not.toHaveBeenCalled()
    expect(area.value).toBe('Use both files')
    expect(screen.getByRole('button', { name: 'Remove keep.txt' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Remove missing.txt' })).toBeNull()
  })

  it.each([true, false])(
    'opens the ready model picker regardless of save rejection order (save first: %s)',
    async (saveFirst) => {
      const onSend = vi.fn()
      const onModelSelectorOpen = vi.fn()
      const view = renderComposer(onSend, {
        sendAvailability: 'loading',
        onModelSelectorOpen,
        models: [
          {
            key: 'codex:model',
            provider: 'codex',
            sourceName: 'Codex',
            mark: 'openai',
            model: {
              id: 'model',
              displayName: 'Test model',
              isDefault: true,
              reasoningEfforts: [],
              serviceTiers: [],
            },
          },
        ],
      })
      await screen.findByRole('button', { name: 'Model and reasoning' })
      const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
      let rejectSave!: (reason: Error) => void
      bridge.savePastedFile.mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectSave = reject
        }),
      )
      fireEvent.paste(composer, { clipboardData: { files: [new File(['notes'], 'pending.txt')] } })
      expect(bridge.savePastedFile).toHaveBeenCalledOnce()
      fireEvent.change(composer, { target: { value: '/model' } })
      fireEvent.keyDown(composer, { key: 'Enter' })
      const fail = () => act(async () => rejectSave(new Error('save failed')))
      if (saveFirst) await fail()
      expect(onModelSelectorOpen).not.toHaveBeenCalled()
      view.rerenderComposer({ sendAvailability: 'ready' })
      expect(onModelSelectorOpen).toHaveBeenCalledTimes(1)
      expect(onSend).not.toHaveBeenCalled()
      if (!saveFirst) await fail()
      expect(onModelSelectorOpen).toHaveBeenCalledTimes(1)
      expect(composer.value).toBe('')
    },
  )

  it.each([
    ['/resume', 'resume'],
    ['/continue', 'resume'],
    ['/config', 'settings'],
    ['/mcp', 'mcp'],
    ['/skills', 'skills'],
    ['/status', 'usage'],
    ['/cost', 'usage'],
    ['/logout', 'login'],
  ])('opens TasteCode’s own screen for %s instead of sending it', (text, screenName) => {
    const onSend = vi.fn()
    const onAppScreenCommand = vi.fn()
    renderComposer(onSend, { onAppScreenCommand })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: text } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onAppScreenCommand).toHaveBeenCalledWith(screenName)
    expect(onSend).not.toHaveBeenCalled()
    expect(composer.value).toBe('')
  })

  it('sends /mcp with arguments, or with no handler, to the provider as typed', () => {
    const onSend = vi.fn()
    const onAppScreenCommand = vi.fn()
    const { unmount } = renderComposer(onSend, { onAppScreenCommand })
    const composer = screen.getByPlaceholderText('Do anything')
    fireEvent.change(composer, { target: { value: '/mcp login github' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledWith('/mcp login github', [])
    expect(onAppScreenCommand).not.toHaveBeenCalled()
    unmount()
    renderComposer(onSend)
    fireEvent.change(screen.getByPlaceholderText('Do anything'), { target: { value: '/mcp' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenLastCalledWith('/mcp', [])
  })

  it.each(['/permissions', '/approvals'])(
    'opens the permissions picker for %s instead of sending it',
    async (text) => {
      const onSend = vi.fn()
      renderComposer(onSend)
      const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
      fireEvent.change(composer, { target: { value: text } })
      fireEvent.keyDown(composer, { key: 'Enter' })
      expect(onSend).not.toHaveBeenCalled()
      expect(composer.value).toBe('')
      await waitFor(() =>
        expect(
          screen.getByRole('button', { name: 'Permissions' }).getAttribute('aria-expanded'),
        ).toBe('true'),
      )
    },
  )
  it('clears the saved draft before handing the text over', () => {
    const events: string[] = []
    renderComposer((text) => events.push(`send ${text}`), {
      onDraftChange: (text) => events.push(`draft ${text}`),
    })
    const composer = screen.getByPlaceholderText('Do anything')

    fireEvent.change(composer, { target: { value: 'Keep this' } })
    fireEvent.keyDown(composer, { key: 'Enter' })

    // A parent that rejects the send on the spot saves the words again, so a
    // clear after the hand-over would wipe them.
    expect(events).toEqual(['draft Keep this', 'draft ', 'send Keep this'])
  })
})

describe('Composer docking motion', () => {
  const DOCK_EASING =
    'linear(0, 0.035, 0.117, 0.22, 0.328, 0.431, 0.526, 0.61, 0.682, 0.743, 0.794, 0.836, 0.87, 0.898, 0.921, 0.939, 0.954, 0.965, 0.974, 0.982, 0.987, 0.992, 0.995, 0.998, 1)'

  /**
   * A new chat's card is 608x104 with the project shelf 36px above it; the
   * docked bar is 808x42 at the bottom. Send sits 8px in from the card's
   * bottom-right corner in both. Rects follow the composer's class when they
   * are read, the way a real layout does.
   */
  function mockDockLayout(card = { left: 200, top: 433 }) {
    const layout = { card }
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const fresh = this.closest('.composer')?.classList.contains('is-new-session') ?? false
      const prompt = fresh
        ? { left: layout.card.left, top: layout.card.top, width: 608, height: 104 }
        : { left: 100, top: 700, width: 808, height: 42 }
      let rect = prompt
      if (this.classList.contains('composer__box')) {
        rect = fresh ? { ...prompt, top: prompt.top - 36, height: 140 } : prompt
      } else if (this.classList.contains('composer__shelf--context')) {
        rect = { left: prompt.left, top: prompt.top - 33, width: 300, height: 28 }
      } else if (this.classList.contains('composer__send-beam')) {
        rect = {
          left: prompt.left + prompt.width - 32,
          top: prompt.top + prompt.height - 32,
          width: 24,
          height: 24,
        }
      }
      return {
        x: rect.left,
        y: rect.top,
        left: rect.left,
        top: rect.top,
        right: rect.left + rect.width,
        bottom: rect.top + rect.height,
        width: rect.width,
        height: rect.height,
        toJSON: () => ({}),
      } as DOMRect
    })
    return layout
  }

  function stubAnimate() {
    let finish = () => {}
    const finished = new Promise<void>((resolve) => {
      finish = resolve
    })
    const animate = vi.fn(function (this: Element, _keyframes: unknown, _options?: unknown) {
      return { id: '', cancel: vi.fn(), finished } as unknown as Animation
    })
    const original = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')
    Object.defineProperty(Element.prototype, 'animate', {
      configurable: true,
      writable: true,
      value: animate,
    })
    return {
      animate,
      finish: () => finish(),
      restore: () => {
        if (original) Object.defineProperty(Element.prototype, 'animate', original)
        else Reflect.deleteProperty(Element.prototype, 'animate')
      },
    }
  }

  const callOn = (animate: ReturnType<typeof stubAnimate>['animate'], element: Element | null) =>
    animate.mock.calls[animate.mock.instances.indexOf(element as never)]

  it('morphs the card into the docked bar from where it stood when the chat opened', () => {
    const layout = mockDockLayout()
    const motion = stubAnimate()
    try {
      const view = renderComposer(vi.fn(), { newSession: true })
      // The card moved after mount (the heading above it loaded): the motion
      // starts from where it is at the switch, not where it first rendered.
      layout.card = { left: 236, top: 451 }
      view.rerenderComposer({ newSession: false })

      const box = document.querySelector('.composer__box')
      expect(callOn(motion.animate, box)).toEqual([
        [{ transform: 'translate3d(136px, -249px, 0)' }, { transform: 'translate3d(0, 0, 0)' }],
        { duration: 520, easing: DOCK_EASING },
      ])
      expect(callOn(motion.animate, document.querySelector('.composer__plate'))).toEqual([
        [
          { width: '608px', height: '104px' },
          { width: '808px', height: '42px' },
        ],
        { duration: 520, easing: DOCK_EASING, fill: 'forwards' },
      ])
      // Send rides the card's bottom-right corner: 200px in from the wider
      // bar's right edge and 62px below the shorter bar's bottom at the start.
      expect(callOn(motion.animate, document.querySelector('.composer__send-beam'))?.[0]).toEqual([
        { transform: 'translate(-200px, 62px)' },
        { transform: 'translate(0, 0)' },
      ])
      expect(box?.hasAttribute('data-morphing')).toBe(true)
    } finally {
      motion.restore()
    }
  })

  it('fades a copy of the project shelf out on the docking card and clears up after', async () => {
    mockDockLayout()
    const motion = stubAnimate()
    try {
      const view = renderComposer(vi.fn(), { newSession: true })
      view.rerenderComposer({ newSession: false })

      const box = document.querySelector('.composer__box')!
      const ghost = box.querySelector<HTMLElement>(':scope > .composer__shelf--leaving')
      expect(ghost?.getAttribute('aria-hidden')).toBe('true')
      // Docked, the box's top is the bar's: the copy stands 33px above it.
      expect(ghost?.style.top).toBe('-33px')
      expect(callOn(motion.animate, ghost)?.[0]).toEqual([{ opacity: 1 }, { opacity: 0 }])
      const pane = document.querySelector('.composer')!.parentElement!
      expect(pane.hasAttribute('data-composer-morph')).toBe(true)

      await act(async () => motion.finish())

      expect(box.querySelector('.composer__shelf--leaving')).toBeNull()
      expect(box.hasAttribute('data-morphing')).toBe(false)
      expect(pane.hasAttribute('data-composer-morph')).toBe(false)
    } finally {
      motion.restore()
    }
  })

  it('morphs the docked bar back into the card for a new chat', () => {
    mockDockLayout()
    const motion = stubAnimate()
    try {
      const view = renderComposer(vi.fn(), { newSession: false })
      view.rerenderComposer({ newSession: true })

      expect(callOn(motion.animate, document.querySelector('.composer__box'))?.[0]).toEqual([
        { transform: 'translate3d(-100px, 267px, 0)' },
        { transform: 'translate3d(0, 0, 0)' },
      ])
      expect(
        callOn(motion.animate, document.querySelector('.composer__shelf--context'))?.[0],
      ).toEqual([{ opacity: 0 }, { opacity: 1 }])
    } finally {
      motion.restore()
    }
  })

  it('switches at once when the system asks for reduced motion', () => {
    mockDockLayout()
    const motion = stubAnimate()
    vi.stubGlobal(
      'matchMedia',
      vi.fn((query: string) => ({ matches: query.includes('reduce'), media: query })),
    )
    try {
      const view = renderComposer(vi.fn(), { newSession: true })
      view.rerenderComposer({ newSession: false })

      expect(motion.animate).not.toHaveBeenCalled()
      expect(document.querySelector('.composer__shelf--leaving')).toBeNull()
    } finally {
      motion.restore()
    }
  })
})

describe('Composer media attachments', () => {
  it('allows native text insertion when selected prose is dropped on the textarea', () => {
    renderComposer(vi.fn())
    const area = screen.getByPlaceholderText('Do anything')
    expect(
      fireEvent.drop(area, {
        dataTransfer: { files: [], types: ['text/plain'], getData: () => 'selected prose' },
      }),
    ).toBe(true)
  })

  it.each(['text/uri-list', 'text/html', 'disabled'])('consumes uneditable drops (%s)', (type) => {
    renderComposer(vi.fn(), { disabled: type === 'disabled' })
    const area = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(
      fireEvent.drop(area, {
        dataTransfer: {
          files: [],
          types: [type === 'disabled' ? 'text/plain' : type],
          getData: () => 'content',
        },
      }),
    ).toBe(false)
    expect(area.value).toBe('')
  })

  it.each(['C:/work/my notes.txt', 'file:///C:/work/my%20notes.txt'])(
    'excludes redundant mixed-drop text (%s)',
    (text) => {
      const send = vi.fn()
      vi.stubGlobal('harness', { droppedFilePath: () => 'C:/work/my notes.txt' })
      renderComposer(send)
      const area = screen.getByPlaceholderText('Do anything')
      fireEvent.change(area, { target: { value: 'draft' } })
      fireEvent.drop(area, {
        dataTransfer: {
          files: [new File(['notes'], 'my notes.txt')],
          types: ['Files', 'text/plain'],
          getData: () => text,
        },
      })
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      expect(send).toHaveBeenCalledWith('draft', ['C:/work/my notes.txt'])
    },
  )

  it('removes metadata lines while keeping distinct prose in a file drop', () => {
    const send = vi.fn()
    vi.stubGlobal('harness', { droppedFilePath: () => 'C:/work/notes.txt' })
    renderComposer(send)
    fireEvent.drop(screen.getByPlaceholderText('Do anything'), {
      dataTransfer: {
        files: [new File(['notes'], 'notes.txt')],
        types: ['Files', 'text/plain'],
        getData: () => 'c:/work/notes.txt\nsummarize this\n\n  see notes.txt for details',
      },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(send).toHaveBeenCalledWith('summarize this\n\n  see notes.txt for details', [
      'C:/work/notes.txt',
    ])
  })

  it('opens the resource picker for fallback mixed-drop text and sends its selected chip', async () => {
    const send = vi.fn()
    vi.stubGlobal('harness', { droppedFilePath: () => '/work/notes.txt' })
    renderComposer(send, { transport: populatedResourceTransport() })
    const area = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.drop(area, {
      dataTransfer: {
        types: ['Files', 'text/plain'],
        files: [new File(['notes'], 'notes.txt')],
        getData: () => '@off',
      },
    })
    fireEvent.click(await screen.findByRole('option', { name: /Official Docs/ }))
    await findChip('mcp')
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(send).toHaveBeenCalledWith('@officialDocs', ['/work/notes.txt'])
  })

  it('keeps the text and file of a mixed drop at the caret', () => {
    const send = vi.fn()
    vi.stubGlobal('harness', { droppedFilePath: () => '/work/notes.txt' })
    renderComposer(send)
    const area = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.change(area, { target: { value: 'ab' } })
    area.setSelectionRange(1, 1)
    expect(
      fireEvent.drop(area, {
        dataTransfer: {
          files: [new File(['notes'], 'notes.txt')],
          types: ['Files', 'text/plain'],
          getData: () => 'XYZ',
        },
      }),
    ).toBe(false)
    expect(area.value).toBe('aXYZb')
    expect(area.selectionStart).toBe(4)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(send).toHaveBeenCalledWith('aXYZb', ['/work/notes.txt'])
  })

  it.each([
    ['C:\\work\\notes.txt', '"C:\\work\\notes.txt"'],
    ['C:\\work\\notes.txt', '"c:/work/notes.txt"'],
    ['C:\\work\\notes.txt', "'file:///C:/work/notes.txt'"],
    ['/work/notes.txt', '"/work/notes.txt"'],
    ['/work/notes.txt', '"file:///work/notes.txt"'],
  ])('removes a quoted path line of %s from a mixed drop (%s)', (path, line) => {
    const send = vi.fn()
    vi.stubGlobal('harness', { droppedFilePath: () => path })
    renderComposer(send)
    const area = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.drop(area, {
      dataTransfer: {
        files: [new File(['notes'], 'notes.txt')],
        types: ['Files', 'text/plain'],
        getData: () => `${line}\nsummarize this`,
      },
    })
    expect(area.value).toBe('summarize this')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(send).toHaveBeenCalledWith('summarize this', [path])
  })

  it('keeps sentences that quote the dropped file name', () => {
    const send = vi.fn()
    vi.stubGlobal('harness', { droppedFilePath: () => '/work/notes.txt' })
    renderComposer(send)
    const area = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    const prose = 'see "notes.txt" for details\n"notes.txt" or "notes.md"'
    fireEvent.drop(area, {
      dataTransfer: {
        files: [new File(['notes'], 'notes.txt')],
        types: ['Files', 'text/plain'],
        getData: () => `/work/notes.txt\n${prose}`,
      },
    })
    expect(area.value).toBe(prose)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(send).toHaveBeenCalledWith(prose, ['/work/notes.txt'])
  })

  it.each(['/repo/a\\b', 'file:///repo/a%5Cb'])(
    'keeps a POSIX line that only matches the dropped path with backslashes as separators (%s)',
    (line) => {
      const send = vi.fn()
      vi.stubGlobal('harness', { droppedFilePath: () => '/repo/a/b' })
      renderComposer(send)
      const area = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
      fireEvent.drop(area, {
        dataTransfer: {
          files: [new File(['b'], 'b')],
          types: ['Files', 'text/plain'],
          getData: () => `${line}\nsummarize this`,
        },
      })
      expect(area.value).toBe(`${line}\nsummarize this`)
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      expect(send).toHaveBeenCalledWith(`${line}\nsummarize this`, ['/repo/a/b'])
    },
  )

  it.each([
    ['https://example.com/a/photo.png', ''],
    ['https://example.com/a/photo.png\ncompare this', 'compare this'],
    ['https://example.com/other.png\ncompare this', 'https://example.com/other.png\ncompare this'],
  ])(
    'leaves out the text that only repeats the URL of a dragged file without a path (%j)',
    async (text, kept) => {
      vi.stubGlobal('harness', { droppedFilePath: () => undefined })
      renderComposer(vi.fn())
      const area = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
      const uriList = '# dragged image\r\nhttps://example.com/a/photo.png\r\n'
      fireEvent.drop(area, {
        dataTransfer: {
          files: [new File(['png'], 'photo.png')],
          types: ['Files', 'text/uri-list', 'text/plain'],
          getData: (type: string) => (type === 'text/uri-list' ? uriList : text),
        },
      })
      expect(area.value).toBe(kept)
      expect(await screen.findByRole('button', { name: 'Remove photo.png' })).toBeTruthy()
    },
  )

  it('keeps the whitespace left after removing the path line of a mixed drop', () => {
    const send = vi.fn()
    vi.stubGlobal('harness', { droppedFilePath: () => '/work/notes.txt' })
    renderComposer(send)
    const area = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.change(area, { target: { value: 'one two' } })
    area.setSelectionRange(3, 3)
    fireEvent.drop(area, {
      dataTransfer: {
        files: [new File(['notes'], 'notes.txt')],
        types: ['Files', 'text/plain'],
        getData: () => '/work/notes.txt\n   ',
      },
    })
    expect(area.value).toBe('one    two')
    expect(area.selectionStart).toBe(6)
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(send).toHaveBeenCalledWith('one    two', ['/work/notes.txt'])
  })

  it('attaches native drops larger than 25 MiB without copying them', () => {
    const onSend = vi.fn()
    const nativeLookup = vi.fn(() => '/work/large.zip')
    vi.stubGlobal('harness', { droppedFilePath: nativeLookup })
    renderComposer(onSend)
    const file = new File(['native file'], 'large.zip')
    Object.defineProperty(file, 'size', { value: 26 * 1024 * 1024 })
    fireEvent.drop(document.querySelector('.composer__box')!, {
      dataTransfer: { files: [file], types: ['Files'] },
    })
    expect(nativeLookup).toHaveBeenCalledWith(file)
    expect(bridge.savePastedFile).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledWith('', ['/work/large.zip'])
  })

  it('names a drop, not a paste, when the web build cannot save the file', async () => {
    bridge.savePastedFile.mockResolvedValueOnce(undefined)
    renderComposer(vi.fn())
    fireEvent.drop(document.querySelector('.composer__box')!, {
      dataTransfer: { files: [new File(['notes'], 'notes.txt')], types: ['Files'] },
    })
    expect(await screen.findByText('Dropping files is available in the desktop app.')).toBeTruthy()

    bridge.savePastedFile.mockResolvedValueOnce(undefined)
    fireEvent.paste(screen.getByPlaceholderText('Do anything'), {
      clipboardData: { files: [new File(['notes'], 'notes.txt')] },
    })
    expect(await screen.findByText('Pasting files is available in the desktop app.')).toBeTruthy()
  })

  it('shows the placeholder its owner gives while it is disabled', () => {
    const view = renderComposer(vi.fn())
    view.rerenderComposer({ disabled: true, placeholder: 'Stopping…' })
    expect(screen.getByPlaceholderText('Stopping…')).toBeTruthy()
    expect(screen.queryByPlaceholderText('Add a project folder first')).toBeNull()
  })

  it('keeps a pasted file registered with its original draft while saving', async () => {
    let resolve!: (value: { path: string; name: string }) => void
    bridge.savePastedFile.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    const register = vi.fn()
    const view = renderComposer(vi.fn(), {
      draftRequest: { request: 1, text: '', attachments: [] },
      onPendingAttachment: register,
    })
    fireEvent.paste(screen.getByPlaceholderText('Do anything'), {
      clipboardData: { files: [new File(['notes'], 'notes.txt')] },
    })
    expect(register).toHaveBeenCalledOnce()
    const saved = register.mock.calls[0]![0] as Promise<string | undefined>
    view.rerenderComposer({ draftRequest: { request: 2, text: 'Other chat', attachments: [] } })
    await act(async () => resolve({ path: '/saved/notes.txt', name: 'notes.txt' }))
    await expect(saved).resolves.toBe('/saved/notes.txt')
    expect(screen.queryByText('notes.txt')).toBeNull()
    expect((screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement).value).toBe(
      'Other chat',
    )
  })

  it('keeps a saved paste itself while its draft is still shown', async () => {
    let resolve!: (value: { path: string; name: string }) => void
    bridge.savePastedFile.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    const register = vi.fn()
    const onSend = vi.fn()
    renderComposer(onSend, { onPendingAttachment: register })
    fireEvent.paste(screen.getByPlaceholderText('Do anything'), {
      clipboardData: { files: [new File(['notes'], 'notes.txt')] },
    })
    await act(async () => resolve({ path: '/saved/notes.txt', name: 'notes.txt' }))
    await expect(register.mock.calls[0]![0]).resolves.toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledWith('', ['/saved/notes.txt'])
  })

  it('does not restore a removed pending paste when its save finishes', async () => {
    let resolve!: (value: { path: string; name: string }) => void
    bridge.savePastedFile.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done
      }),
    )
    const register = vi.fn()
    renderComposer(vi.fn(), { onPendingAttachment: register })
    fireEvent.paste(screen.getByPlaceholderText('Do anything'), {
      clipboardData: { files: [new File(['notes'], 'notes.txt')] },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Remove notes.txt' }))
    await act(async () => resolve({ path: '/saved/notes.txt', name: 'notes.txt' }))
    await expect(register.mock.calls[0]![0]).resolves.toBeUndefined()
    expect(screen.queryByText('notes.txt')).toBeNull()
  })

  it('previews a pasted image and sends its materialized path', async () => {
    const onSend = vi.fn()
    renderComposer(onSend)
    const composer = screen.getByPlaceholderText('Do anything')
    const image = new File(['image bytes'], 'Screenshot.png', { type: 'image/png' })

    fireEvent.paste(composer, { clipboardData: { files: [image] } })

    expect(screen.getByRole('button', { name: 'Open Screenshot.png' })).toBeTruthy()
    expect(bridge.savePastedFile).toHaveBeenCalledWith(image)
    fireEvent.change(composer, { target: { value: 'What is in this image?' } })
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onSend).toHaveBeenCalledWith('What is in this image?', ['/tmp/pasted-image.png'])
    expect(screen.queryByRole('button', { name: 'Open Screenshot.png' })).toBeNull()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:pasted-image')
  })

  it('removes a pasted image before sending', () => {
    renderComposer(vi.fn())
    const composer = screen.getByPlaceholderText('Do anything')
    const image = new File(['image bytes'], 'Screenshot.png', { type: 'image/png' })

    fireEvent.paste(composer, { clipboardData: { files: [image] } })
    fireEvent.click(screen.getByRole('button', { name: 'Remove Screenshot.png' }))

    expect(screen.queryByRole('button', { name: 'Open Screenshot.png' })).toBeNull()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:pasted-image')
  })

  it('opens a zoomable, downloadable viewer and closes it with Escape', async () => {
    renderComposer(vi.fn())
    const composer = screen.getByPlaceholderText('Do anything')
    const image = new File(['image bytes'], 'Screenshot.png', { type: 'image/png' })

    fireEvent.paste(composer, { clipboardData: { files: [image] } })
    const open = screen.getByRole('button', { name: 'Open Screenshot.png' })
    open.focus()
    fireEvent.click(open)

    expect(await screen.findByRole('dialog', { name: 'Preview Screenshot.png' })).toBeTruthy()
    expect(screen.getByRole('img', { name: 'Screenshot.png' })).toBeTruthy()
    const download = screen.getByRole('link', { name: 'Download image' })
    expect(download.getAttribute('href')).toBe('blob:pasted-image')
    expect(download.getAttribute('download')).toBe('Screenshot.png')
    expect(screen.getByText('100%')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    expect(screen.getByText('125%')).toBeTruthy()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Preview Screenshot.png' })).toBeNull()
    expect(document.activeElement).toBe(open)
  })

  it('rejects an unsupported image before materializing it and preserves the draft', () => {
    renderComposer(vi.fn(), { attachmentsSupported: false })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    const image = new File(['image bytes'], 'Screenshot.png', { type: 'image/png' })
    fireEvent.change(composer, { target: { value: 'Keep this draft' } })

    fireEvent.paste(composer, { clipboardData: { files: [image] } })

    expect(bridge.savePastedFile).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Open Screenshot.png' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Attach files' })).toBeNull()
    expect(screen.getByRole('alert').textContent).toBe(
      'Attachments aren’t supported by this source.',
    )
    expect(composer.value).toBe('Keep this draft')
  })

  it.each([
    [
      'image',
      'reference.png',
      '/work/reference.png',
      'tastecode-attachment://preview/image',
      'tastecode-attachment://preview/image?thumbnail=1',
    ],
    [
      'video',
      'walkthrough.mp4',
      '/work/walkthrough.mp4',
      'tastecode-attachment://preview/video',
      'tastecode-attachment://preview/video?thumbnail=1',
    ],
  ] as const)(
    'previews a picked %s and opens it in the media viewer',
    async (mediaType, name, path, previewUrl, thumbnailUrl) => {
      bridge.pickFiles.mockResolvedValueOnce([{ path, name, mediaType, previewUrl, thumbnailUrl }])
      renderComposer(vi.fn())

      fireEvent.click(screen.getByRole('button', { name: 'Attach files' }))
      const open = await screen.findByRole('button', { name: `Open ${name}` })
      expect(open.querySelector('video')).toBeNull()
      expect(open.querySelector('img')?.getAttribute('src')).toBe(thumbnailUrl)
      open.focus()
      fireEvent.click(open)

      expect(await screen.findByRole('dialog', { name: `Preview ${name}` })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Show in folder' }))
      expect(bridge.revealPath).toHaveBeenCalledWith(path)
      if (mediaType === 'image') {
        expect(screen.getByRole('img', { name })).toBeTruthy()
        expect(screen.getByText('100%')).toBeTruthy()
      } else {
        const player = screen.getByLabelText(name) as HTMLVideoElement
        expect(player.tagName).toBe('VIDEO')
        expect(player.hasAttribute('controls')).toBe(false)
        expect(screen.getByRole('button', { name: 'Play video' })).toBeTruthy()
        expect(screen.getByRole('slider', { name: 'Video progress' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Mute video' })).toBeTruthy()
        expect(screen.getByRole('button', { name: 'Enter fullscreen' })).toBeTruthy()
        expect(document.querySelector('.media-viewer__identity')).toBeNull()
        expect(screen.queryByText('100%')).toBeNull()
      }

      fireEvent.keyDown(window, { key: 'Escape' })
      expect(screen.queryByRole('dialog', { name: `Preview ${name}` })).toBeNull()
      expect(document.activeElement).toBe(open)
    },
  )

  it('previews and materializes a pasted video', async () => {
    bridge.savePastedFile.mockResolvedValueOnce({
      path: '/tmp/walkthrough.mp4',
      name: 'walkthrough.mp4',
      mediaType: 'video',
      previewUrl: 'tastecode-attachment://preview/pasted-video',
      thumbnailUrl: 'tastecode-attachment://preview/pasted-video?thumbnail=1',
    })
    renderComposer(vi.fn())
    const composer = screen.getByPlaceholderText('Do anything')
    const video = new File(['video bytes'], 'walkthrough.mp4', { type: 'video/mp4' })

    fireEvent.paste(composer, { clipboardData: { files: [video] } })
    const open = screen.getByRole('button', { name: 'Open walkthrough.mp4' })
    expect(open.querySelector('video')).toBeNull()
    await waitFor(() =>
      expect(open.querySelector('img')?.getAttribute('src')).toBe(
        'tastecode-attachment://preview/pasted-video?thumbnail=1',
      ),
    )
    fireEvent.click(open)

    expect(await screen.findByRole('dialog', { name: 'Preview walkthrough.mp4' })).toBeTruthy()
    const player = screen.getByLabelText('walkthrough.mp4') as HTMLVideoElement
    expect(player.tagName).toBe('VIDEO')
    expect(player.hasAttribute('controls')).toBe(false)
    expect(bridge.savePastedFile).toHaveBeenCalledWith(video)
  })

  it('materializes a pasted non-media file and sends its path', async () => {
    const type = 'application/pdf'
    const name = 'brief.pdf'
    const path = '/tmp/brief.pdf'
    bridge.savePastedFile.mockResolvedValueOnce({ path, name })
    const onSend = vi.fn()
    renderComposer(onSend)
    const composer = screen.getByPlaceholderText('Do anything')
    const file = new File(['file bytes'], name, { type })

    fireEvent.paste(composer, { clipboardData: { files: [file] } })

    expect(await screen.findByText(name)).toBeTruthy()
    expect(bridge.savePastedFile).toHaveBeenCalledWith(file)
    fireEvent.change(composer, { target: { value: 'Inspect this attachment' } })
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    )
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onSend).toHaveBeenCalledWith('Inspect this attachment', [path])
  })
})

describe('Composer attachment-only messages', () => {
  it.each([
    ['image.png', 'image/png', false],
    ['brief.pdf', 'application/pdf', false],
    ['notes.txt', 'text/plain', true],
  ])('sends %s without text (running: %s)', async (name, type, running) => {
    const path = `/tmp/${name}`
    bridge.savePastedFile.mockResolvedValueOnce({ path, name })
    const onSend = vi.fn()
    renderComposer(onSend, { running })
    const composer = screen.getByPlaceholderText('Do anything')
    const button = screen.getByRole('button', { name: running ? 'Stop' : 'Send' })
    if (!running) expect((button as HTMLButtonElement).disabled).toBe(true)
    fireEvent.paste(composer, {
      clipboardData: { files: [new File(['file bytes'], name, { type })] },
    })
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: running ? 'Queue' : 'Send' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    )
    if (running) fireEvent.keyDown(composer, { key: 'Enter' })
    else fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(onSend).toHaveBeenCalledWith('', [path])
  })
})

describe('Composer attachment source switching', () => {
  it('keeps existing attachments removable but blocks sending them through an unsupported source', async () => {
    bridge.pickFiles.mockResolvedValue(['/work/reference.txt'])
    const onSend = vi.fn()
    const view = renderComposer(onSend)
    fireEvent.click(screen.getByRole('button', { name: 'Attach files' }))
    expect(await screen.findByText('reference.txt')).toBeTruthy()

    view.rerenderComposer({ attachmentsSupported: false })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: 'Keep this with the attachment' } })
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onSend).not.toHaveBeenCalled()
    expect(composer.value).toBe('Keep this with the attachment')
    expect(screen.getByText('reference.txt')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove reference.txt' })).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByRole('alert').textContent).toBe(
      'Remove attachments or switch to a source that supports them.',
    )
  })
})

describe('Composer attachment preview', () => {
  it('says the preview is unavailable once the attempt resolves without one', async () => {
    const settle = deferred()
    bridge.previewViewedImage.mockReturnValue(settle.promise)
    bridge.pickFiles.mockResolvedValue([{ path: '/work/dot.png', name: 'dot.png' }])
    renderComposer(vi.fn())
    fireEvent.click(screen.getByRole('button', { name: 'Attach files' }))

    const loading = await screen.findByRole('button', { name: 'Loading preview of dot.png' })
    expect((loading as HTMLButtonElement).disabled).toBe(true)

    await act(async () => settle.resolve(undefined))
    const unavailable = await screen.findByRole('button', {
      name: 'Preview unavailable for dot.png',
    })
    expect((unavailable as HTMLButtonElement).disabled).toBe(true)
    expect(bridge.previewViewedImage).toHaveBeenCalledWith('/work/dot.png')
  })

  it('opens the attachment once its preview resolves', async () => {
    bridge.previewViewedImage.mockResolvedValue({
      path: '/work/dot.png',
      name: 'dot.png',
      mediaType: 'image',
      previewUrl: 'tastecode-attachment://preview/dot',
    })
    bridge.pickFiles.mockResolvedValue([{ path: '/work/dot.png', name: 'dot.png' }])
    renderComposer(vi.fn())
    fireEvent.click(screen.getByRole('button', { name: 'Attach files' }))

    const open = await screen.findByRole('button', { name: 'Open dot.png' })
    expect((open as HTMLButtonElement).disabled).toBe(false)
    expect(bridge.previewViewedImage).toHaveBeenCalledWith('/work/dot.png')
  })

  it('keeps the preview the picker already supplied', async () => {
    bridge.pickFiles.mockResolvedValue([
      {
        path: '/work/dot.png',
        name: 'dot.png',
        mediaType: 'image',
        previewUrl: 'tastecode-attachment://preview/dot',
      },
    ])
    renderComposer(vi.fn())
    fireEvent.click(screen.getByRole('button', { name: 'Attach files' }))

    const open = await screen.findByRole('button', { name: 'Open dot.png' })
    expect((open as HTMLButtonElement).disabled).toBe(false)
    expect(bridge.previewViewedImage).not.toHaveBeenCalled()
  })
})

describe('Composer send handoff', () => {
  it('switches directly to Stop without starting a looping send animation', () => {
    const onSend = vi.fn()
    const view = renderComposer(onSend)
    const composer = screen.getByPlaceholderText('Do anything')

    fireEvent.change(composer, { target: { value: 'Ship this' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    view.rerenderComposer({ running: true })

    expect(onSend).toHaveBeenCalledWith('Ship this', [])
    const stop = screen.getByRole('button', { name: 'Stop' })
    expect(stop.querySelector('.tabler-icon-loader-2')).toBeNull()
    expect(stop.closest('.composer__send-beam')?.hasAttribute('data-active')).toBe(false)
  })
})

describe('Composer queue', () => {
  it('waits for queue deletion confirmation and preserves typing during the wait', async () => {
    let finish!: (removed: boolean) => void
    const onDeleteQueuedTurn = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve
        }),
    )
    renderComposer(vi.fn(), {
      queuedTurns: [
        { id: 'q1', text: 'Queued prompt', attachments: ['/work/notes.txt'], createdAt: 1 },
      ],
      onDeleteQueuedTurn,
    })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.click(screen.getByRole('button', { name: 'Edit Queued prompt' }))
    fireEvent.click(screen.getByRole('button', { name: 'Edit Queued prompt' }))
    expect(onDeleteQueuedTurn).toHaveBeenCalledOnce()
    expect(composer.value).toBe('')
    expect(screen.queryByRole('button', { name: 'Remove notes.txt' })).toBeNull()
    fireEvent.change(composer, { target: { value: 'Still typing' } })
    await act(async () => finish(true))
    expect(composer.value).toBe('Queued prompt\n\nStill typing')
    expect(screen.getByRole('button', { name: 'Remove notes.txt' })).toBeTruthy()
  })

  it.each([false, undefined])(
    'does not copy a prompt when deletion returns %s',
    async (removed) => {
      renderComposer(vi.fn(), {
        queuedTurns: [{ id: 'q1', text: 'Already started', attachments: [], createdAt: 1 }],
        onDeleteQueuedTurn: vi.fn(async () => removed),
      })
      fireEvent.click(screen.getByRole('button', { name: 'Edit Already started' }))
      expect((await screen.findByRole('alert')).textContent).toContain('may have already started')
      expect((screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement).value).toBe('')
    },
  )

  it('shows the server reason when a queued prompt cannot be removed or edited', async () => {
    const onDeleteQueuedTurn = vi.fn(async () => {
      throw new Error('That queued prompt already started or was removed.')
    })
    renderComposer(vi.fn(), {
      queuedTurns: [{ id: 'q1', text: 'Already started', attachments: [], createdAt: 1 }],
      onDeleteQueuedTurn,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Remove Already started from queue' }))
    expect((await screen.findByRole('alert')).textContent).toContain(
      'already started or was removed',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Edit Already started' }))
    await waitFor(() => expect(onDeleteQueuedTurn).toHaveBeenCalledTimes(2))
    expect((await screen.findByRole('alert')).textContent).toContain(
      'already started or was removed',
    )
    expect((screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement).value).toBe('')
  })

  it('shows the first queued media and restores every preview when editing', async () => {
    const previews = new Map([
      [
        '/work/reference.png',
        {
          path: '/work/reference.png',
          name: 'reference.png',
          mediaType: 'image',
          previewUrl: 'tastecode-attachment://preview/reference',
          thumbnailUrl: 'tastecode-attachment://preview/reference?thumbnail=1',
        },
      ],
      [
        '/work/walkthrough.mp4',
        {
          path: '/work/walkthrough.mp4',
          name: 'walkthrough.mp4',
          mediaType: 'video',
          previewUrl: 'tastecode-attachment://preview/walkthrough',
          thumbnailUrl: 'tastecode-attachment://preview/walkthrough?thumbnail=1',
        },
      ],
    ])
    bridge.previewViewedImage.mockImplementation(async (reference: string) =>
      previews.get(reference),
    )
    const onDeleteQueuedTurn = vi.fn(async () => true)
    renderComposer(vi.fn(), {
      running: true,
      queuedTurns: [
        {
          id: 'queued-media',
          text: 'Use these references',
          attachments: ['/work/notes.txt', '/work/reference.png', '/work/walkthrough.mp4'],
          createdAt: 1,
        },
      ],
      onDeleteQueuedTurn,
    })

    const queuedPreview = await screen.findByRole('button', {
      name: 'Open queued preview of reference.png',
    })
    expect(queuedPreview.querySelector('img')?.getAttribute('src')).toBe(
      'tastecode-attachment://preview/reference?thumbnail=1',
    )
    expect(
      screen.queryByRole('button', { name: 'Open queued preview of walkthrough.mp4' }),
    ).toBeNull()

    fireEvent.click(queuedPreview)
    expect(await screen.findByRole('dialog', { name: 'Preview reference.png' })).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Use these references' }))

    const imagePreview = await screen.findByRole('button', { name: 'Open reference.png' })
    const videoPreview = await screen.findByRole('button', { name: 'Open walkthrough.mp4' })
    expect(imagePreview.querySelector('img')?.getAttribute('src')).toBe(
      'tastecode-attachment://preview/reference?thumbnail=1',
    )
    expect(videoPreview.querySelector('img')?.getAttribute('src')).toBe(
      'tastecode-attachment://preview/walkthrough?thumbnail=1',
    )
    expect(screen.queryByText('reference.png')).toBeNull()
    expect(screen.queryByText('walkthrough.mp4')).toBeNull()
    expect(screen.getByText('notes.txt')).toBeTruthy()
    expect(onDeleteQueuedTurn).toHaveBeenCalledWith('queued-media')
  })

  it('FLIPs queue reorders with transform-only motion', async () => {
    const animate = vi.fn(() => ({ cancel: vi.fn(), finished: new Promise<void>(() => undefined) }))
    const originalAnimate = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')
    Object.defineProperty(Element.prototype, 'animate', {
      configurable: true,
      writable: true,
      value: animate,
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList.contains('composer__queue')) return queueRect(0, 44)
      const rows = Array.from(this.parentElement?.querySelectorAll('.queue-row') ?? [])
      const index = rows.indexOf(this)
      return queueRect(Math.max(0, index) * 22)
    })

    try {
      const view = renderComposer(vi.fn(), {
        newSession: false,
        queuedTurns: [
          {
            id: 'queued-1',
            text: 'First prompt',
            attachments: [],
            createdAt: 1,
          },
          {
            id: 'queued-2',
            text: 'Second prompt',
            attachments: [],
            createdAt: 2,
          },
        ],
      })

      view.rerenderComposer({
        queuedTurns: [
          {
            id: 'queued-2',
            text: 'Second prompt',
            attachments: [],
            createdAt: 2,
          },
          {
            id: 'queued-1',
            text: 'First prompt',
            attachments: [],
            createdAt: 1,
          },
        ],
      })

      await waitFor(() => expect(animate).toHaveBeenCalledTimes(2))
      expect(animate).toHaveBeenNthCalledWith(
        1,
        [{ transform: 'translate3d(0px, 22px, 0)' }, { transform: 'translate3d(0, 0, 0)' }],
        { duration: 260, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
      )
      expect(animate).toHaveBeenNthCalledWith(
        2,
        [{ transform: 'translate3d(0px, -22px, 0)' }, { transform: 'translate3d(0, 0, 0)' }],
        { duration: 260, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' },
      )
    } finally {
      if (originalAnimate) {
        Object.defineProperty(Element.prototype, 'animate', originalAnimate)
      } else {
        Reflect.deleteProperty(Element.prototype, 'animate')
      }
    }
  })

  it('does not interrupt an entering row with a second transform animation', async () => {
    const animate = vi.fn(() => ({ cancel: vi.fn(), finished: new Promise<void>(() => undefined) }))
    const originalAnimate = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')
    Object.defineProperty(Element.prototype, 'animate', {
      configurable: true,
      writable: true,
      value: animate,
    })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList.contains('composer__queue')) {
        return queueRect(0, this.querySelectorAll('.queue-row').length * 22)
      }
      const rows = Array.from(this.parentElement?.querySelectorAll('.queue-row') ?? [])
      return queueRect(Math.max(0, rows.indexOf(this)) * 22)
    })

    try {
      const first = {
        id: 'queued-1',
        text: 'First prompt',
        attachments: [],
        createdAt: 1,
      }
      const second = {
        id: 'queued-2',
        text: 'Second prompt',
        attachments: [],
        createdAt: 2,
      }
      const view = renderComposer(vi.fn(), { newSession: false, queuedTurns: [] })

      view.rerenderComposer({ queuedTurns: [first] })
      expect(
        screen.getByText('First prompt').closest('.queue-row')?.getAttribute('data-queue-phase'),
      ).toBe('entering')
      view.rerenderComposer({ queuedTurns: [first, second] })

      await waitFor(() => expect(animate).toHaveBeenCalledOnce())
      expect(animate).toHaveBeenCalledWith([{ height: '22px' }, { height: '44px' }], {
        duration: 260,
        easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
      })
    } finally {
      if (originalAnimate) {
        Object.defineProperty(Element.prototype, 'animate', originalAnimate)
      } else {
        Reflect.deleteProperty(Element.prototype, 'animate')
      }
    }
  })

  it('keeps removed rows mounted while they fade and closes the gap around them', () => {
    const first = {
      id: 'queued-1',
      text: 'First prompt',
      attachments: [],
      createdAt: 1,
    }
    const second = {
      id: 'queued-2',
      text: 'Second prompt',
      attachments: [],
      createdAt: 2,
    }
    const view = renderComposer(vi.fn(), {
      newSession: false,
      queuedTurns: [first, second],
    })

    view.rerenderComposer({ queuedTurns: [second] })

    const exiting = screen.getByText('First prompt').closest('.queue-row')!
    expect(exiting.getAttribute('data-queue-phase')).toBe('exiting')
    expect(exiting.hasAttribute('inert')).toBe(true)
    expect(
      screen.getByText('Second prompt').closest('.queue-row')?.getAttribute('data-queue-phase'),
    ).toBe('present')

    fireEvent.animationEnd(exiting)

    expect(screen.queryByText('First prompt')).toBeNull()
    expect(screen.getByLabelText('Queued prompts')).toBeTruthy()
  })

  it('finishes an exit after another queue update interrupts the layout motion', () => {
    const first = {
      id: 'queued-1',
      text: 'First prompt',
      attachments: [],
      createdAt: 1,
    }
    const second = {
      id: 'queued-2',
      text: 'Second prompt',
      attachments: [],
      createdAt: 2,
    }
    const third = {
      id: 'queued-3',
      text: 'Third prompt',
      attachments: [],
      createdAt: 3,
    }
    const view = renderComposer(vi.fn(), {
      newSession: false,
      queuedTurns: [first, second],
    })

    view.rerenderComposer({ queuedTurns: [second] })
    const exiting = screen.getByText('First prompt').closest('.queue-row')!
    expect(exiting.getAttribute('data-queue-phase')).toBe('exiting')

    view.rerenderComposer({ queuedTurns: [second, third] })
    expect(exiting.getAttribute('data-queue-phase')).toBe('exiting')
    expect(
      screen.getByText('Third prompt').closest('.queue-row')?.getAttribute('data-queue-phase'),
    ).toBe('entering')

    fireEvent.animationEnd(exiting)

    expect(screen.queryByText('First prompt')).toBeNull()
    expect(screen.getByText('Second prompt')).toBeTruthy()
    expect(screen.getByText('Third prompt')).toBeTruthy()
  })

  it('marks only newly queued rows as entering', () => {
    const first = {
      id: 'queued-1',
      text: 'First prompt',
      attachments: [],
      createdAt: 1,
    }
    const second = {
      id: 'queued-2',
      text: 'Second prompt',
      attachments: [],
      createdAt: 2,
    }
    const view = renderComposer(vi.fn(), {
      newSession: false,
      queuedTurns: [first],
    })

    view.rerenderComposer({ queuedTurns: [first, second] })

    expect(
      screen.getByText('First prompt').closest('.queue-row')?.getAttribute('data-queue-phase'),
    ).toBe('present')
    const entering = screen.getByText('Second prompt').closest('.queue-row')!
    expect(entering.getAttribute('data-queue-phase')).toBe('entering')

    fireEvent.animationEnd(entering)
    expect(entering.getAttribute('data-queue-phase')).toBe('present')
  })

  it('changes Stop to Queue when a running session has a draft and Enter queues it', () => {
    const onSend = vi.fn()
    const onInterrupt = vi.fn()
    renderComposer(onSend, { running: true, onInterrupt })
    const composer = screen.getByPlaceholderText('Do anything')

    const action = screen.getByRole('button', { name: 'Stop' })
    fireEvent.change(composer, { target: { value: 'Do this next' } })
    expect(screen.getByRole('button', { name: 'Queue' })).toBe(action)
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onSend).toHaveBeenCalledWith('Do this next', [])
    expect(onInterrupt).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Stop' })).toBe(action)
    fireEvent.click(action)
    expect(onInterrupt).toHaveBeenCalledOnce()
  })

  it('steers a running session with Ctrl+Enter', () => {
    const onSend = vi.fn()
    const onSteer = vi.fn()
    renderComposer(onSend, { running: true, canSteerQueue: true, onSteer })
    const composer = screen.getByPlaceholderText('Do anything')

    fireEvent.change(composer, { target: { value: 'Use this direction now' } })
    fireEvent.keyDown(composer, { key: 'Enter', ctrlKey: true })

    expect(onSteer).toHaveBeenCalledWith('Use this direction now', [])
    expect(onSend).not.toHaveBeenCalled()
    expect(screen.queryByText('Next message')).toBeNull()
  })

  it('offers a visible Steer action while Enter still queues', () => {
    const onSend = vi.fn()
    const onSteer = vi.fn()
    renderComposer(onSend, { running: true, canSteerQueue: true, onSteer })
    const composer = screen.getByPlaceholderText('Do anything')

    fireEvent.change(composer, { target: { value: 'Use this direction now' } })
    fireEvent.click(screen.getByRole('button', { name: 'Steer current draft' }))

    expect(onSteer).toHaveBeenCalledWith('Use this direction now', [])
    expect(onSend).not.toHaveBeenCalled()
  })

  it('offers drag reorder, steer, remove, and edit actions for queued prompts', async () => {
    const onDeleteQueuedTurn = vi.fn(async () => true)
    const onMoveQueuedTurn = vi.fn()
    const onSteerQueuedTurn = vi.fn()
    renderComposer(vi.fn(), {
      running: true,
      canSteerQueue: true,
      queuedTurns: [
        {
          id: 'queued-1',
          text: 'Polish the queue',
          attachments: ['/work/reference.png'],
          createdAt: 1,
        },
        {
          id: 'queued-2',
          text: 'Run the tests',
          attachments: [],
          createdAt: 2,
        },
        {
          id: 'queued-3',
          text: 'Ship the build',
          attachments: [],
          createdAt: 3,
        },
      ],
      onDeleteQueuedTurn,
      onMoveQueuedTurn,
      onSteerQueuedTurn,
      onDraftChange: onDeleteQueuedTurn,
    })

    fireEvent.click(screen.getAllByRole('button', { name: 'Steer' })[0]!)
    expect(onSteerQueuedTurn).toHaveBeenCalledWith('queued-1')

    const source = screen.getByText('Polish the queue').closest('.queue-row')!
    const target = screen.getByText('Ship the build').closest('.queue-row')!
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({
      bottom: 138,
      height: 38,
      left: 0,
      right: 400,
      top: 100,
      width: 400,
      x: 0,
      y: 100,
      toJSON: () => ({}),
    })
    const dataTransfer = { dropEffect: 'none', effectAllowed: 'none', setData: vi.fn() }
    fireEvent.dragStart(source, { dataTransfer })
    fireEvent.dragOver(target, { clientY: 4, dataTransfer })
    expect(target.getAttribute('data-drop-position')).toBe('after')
    fireEvent.drop(target, { clientY: 4, dataTransfer })
    await waitFor(() => expect(onMoveQueuedTurn).toHaveBeenCalledTimes(2))
    expect(onMoveQueuedTurn).toHaveBeenNthCalledWith(1, 'queued-1', 'down')
    expect(onMoveQueuedTurn).toHaveBeenNthCalledWith(2, 'queued-1', 'down')
    expect(screen.queryByRole('button', { name: /Move .* (up|down)/ })).toBeNull()

    fireEvent.keyDown(screen.getByRole('button', { name: 'Drag Run the tests to reorder' }), {
      key: 'ArrowUp',
    })
    expect(onMoveQueuedTurn).toHaveBeenCalledTimes(3)

    fireEvent.click(screen.getByRole('button', { name: 'Edit Polish the queue' }))
    await waitFor(() =>
      expect((screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement).value).toBe(
        'Polish the queue',
      ),
    )
    expect(onDeleteQueuedTurn).toHaveBeenCalledWith('queued-1')
    expect(onDeleteQueuedTurn).toHaveBeenCalledWith('Polish the queue')
  })

  it('puts the queue before a note shelf, in paint and focus order as on screen', () => {
    renderComposer(vi.fn(), {
      running: true,
      newSession: false,
      canSteerQueue: true,
      errors: [{ id: 'note', tone: 'info', message: 'Codex is reconnecting.' }],
      queuedTurns: [{ id: 'queued-1', text: 'Polish the queue', attachments: [], createdAt: 1 }],
    })

    const queue = screen.getByLabelText('Queued prompts')
    const shelf = screen.getByLabelText('Errors')
    // The panel tucks its lower band under whatever sits on top of the box.
    // Coming first, it is painted below the shelf instead of over its text,
    // and Tab reaches the queue (drawn above the shelf) before the shelf.
    expect(queue.compareDocumentPosition(shelf) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(queue.parentElement).toBe(shelf.parentElement)
  })

  it('keeps a queued-prompt reorder out of the file drop target', () => {
    renderComposer(vi.fn(), {
      running: true,
      attachmentsSupported: false,
      queuedTurns: [
        { id: 'queued-1', text: 'Polish the queue', attachments: [], createdAt: 1 },
        { id: 'queued-2', text: 'Run the tests', attachments: [], createdAt: 2 },
      ],
    })
    const source = screen.getByText('Polish the queue').closest('.queue-row')!
    const target = screen.getByText('Run the tests').closest('.queue-row')!
    const dataTransfer = {
      dropEffect: 'none',
      effectAllowed: 'none',
      files: [],
      types: ['text/plain'],
      setData: vi.fn(),
    }

    fireEvent.dragStart(source, { dataTransfer })
    fireEvent.dragOver(target, { clientY: 4, dataTransfer })
    fireEvent.drop(target, { clientY: 4, dataTransfer })

    expect(screen.queryByText('Attachments aren’t supported by this source.')).toBeNull()
  })
})

describe('Composer prompts', () => {
  it('opens the file picker directly from the plus button', () => {
    renderComposer(vi.fn())

    fireEvent.click(screen.getByRole('button', { name: 'Attach files' }))

    expect(bridge.pickFiles).toHaveBeenCalledOnce()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('sends on the first Enter when the resource picker has nothing to select', async () => {
    const onSend = vi.fn()
    renderComposer(onSend, { transport: populatedResourceTransport() })
    const composer = screen.getByPlaceholderText('Do anything')

    fireEvent.change(composer, { target: { value: 'echo $HOME', selectionStart: 10 } })
    await screen.findByText('No skills match “HOME”.')
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onSend).toHaveBeenCalledWith('echo $HOME', [])
  })

  it('does not render an open menu again for the select event after an edit', async () => {
    // The context meter renders with the composer and reads the total each time.
    let renders = 0
    const usage = {
      inputTokens: 12_000,
      cachedInputTokens: 0,
      outputTokens: 3_000,
      reasoningTokens: 0,
      contextWindow: 100_000,
      get totalTokens() {
        renders += 1
        return 15_000
      },
    }
    renderComposer(vi.fn(), { transport: populatedResourceTransport(), usage })
    await screen.findByRole('img', { name: /context tokens used/ })
    const composer = screen.getByPlaceholderText<HTMLTextAreaElement>('Do anything')
    fireEvent.change(composer, { target: { value: 'use $', selectionStart: 5 } })
    await screen.findByRole('option', { name: /Airtable CLI/ })

    renders = 0
    fireEvent.change(composer, { target: { value: 'use $ai', selectionStart: 7 } })
    expect(renders).toBeGreaterThan(0)
    renders = 0
    fireEvent.select(composer)
    expect(renders).toBe(0)

    // A caret that moves out of the token still closes the menu.
    composer.setSelectionRange(1, 1)
    fireEvent.select(composer)
    expect(composer.getAttribute('aria-expanded')).toBe('false')
    composer.setSelectionRange(7, 7)
    fireEvent.select(composer)
    expect(await screen.findByRole('option', { name: /Airtable CLI/ })).toBeTruthy()
  })

  it('opens the resource picker from slash and invokes the selected skill canonically', async () => {
    const onSend = vi.fn()
    renderComposer(onSend, { transport: populatedResourceTransport() })
    const composer = screen.getByPlaceholderText('Do anything')

    fireEvent.change(composer, { target: { value: '/air', selectionStart: 4 } })
    await screen.findByRole('option', { name: /Airtable CLI/ })
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect((composer as HTMLTextAreaElement).value).toBe(
      `${composerChipText('$airtable-cli', 'skill')} `,
    )
    expect((await findChip('skill')).textContent).toContain('airtable-cli')
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('$airtable-cli', [])
  })

  it('opens MCP servers from at and selects the active row with Tab', async () => {
    const onSend = vi.fn()
    const transport = populatedResourceTransport()
    renderComposer(onSend, { transport })
    const composer = screen.getByPlaceholderText('Do anything')

    fireEvent.change(composer, { target: { value: '@', selectionStart: 1 } })

    const mcp = await screen.findByRole('option', { name: /Official Docs/ })
    expect(screen.queryByRole('option', { name: /Airtable CLI/ })).toBeNull()
    expect(mcp.getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(composer, { key: 'Tab' })

    expect(screen.queryByRole('listbox', { name: 'MCP servers' })).toBeNull()
    expect((await findChip('mcp')).textContent).toContain('officialDocs')
    expect(composerWireText((composer as HTMLTextAreaElement).value)).toBe('@officialDocs ')
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('@officialDocs', [])
  })

  it('opens skills from dollar, filters them, and highlights a clicked skill as a chip', async () => {
    const onSend = vi.fn()
    renderComposer(onSend, { transport: populatedResourceTransport() })
    const composer = screen.getByPlaceholderText('Do anything')

    fireEvent.change(composer, { target: { value: '$air', selectionStart: 4 } })

    const skill = await screen.findByRole('option', { name: /Airtable CLI/ })
    expect(screen.queryByRole('option', { name: /Official Docs/ })).toBeNull()
    fireEvent.click(skill)

    const chip = await findChip('skill')
    expect(chip.querySelector('svg')).toBeTruthy()
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('$airtable-cli', [])
  })

  it('keeps several picks inline in the order they were typed, with the text between them', async () => {
    const onSend = vi.fn()
    renderComposer(onSend, { transport: populatedResourceTransport() })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement

    fireEvent.change(composer, { target: { value: 'use $air', selectionStart: 8 } })
    fireEvent.click(await screen.findByRole('option', { name: /Airtable CLI/ }))
    fireEvent.change(composer, {
      target: { value: `${composer.value}and @off`, selectionStart: composer.value.length + 8 },
    })
    fireEvent.click(await screen.findByRole('option', { name: /Official Docs/ }))
    fireEvent.change(composer, {
      target: {
        value: `${composer.value}for the docs`,
        selectionStart: composer.value.length + 12,
      },
    })

    expect(composerWireText(composer.value)).toBe(
      'use $airtable-cli and @officialDocs for the docs',
    )
    await findChip('mcp')
    expect(document.querySelectorAll('.composer-chip')).toHaveLength(2)
    expect(document.querySelector('.chips .chip')).toBeNull()
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('use $airtable-cli and @officialDocs for the docs', [])
    // The transcript can draw these tokens as chips wherever they sit.
    expect(rememberedChipTokens().get('$airtable-cli')).toBe('skill')
    expect(rememberedChipTokens().get('@officialDocs')).toBe('mcp')
  })

  it('leaves a skill that is already a chip out of the menu', async () => {
    renderComposer(vi.fn(), { transport: populatedResourceTransport() })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    const chip = composerChipText('$airtable-cli', 'skill')

    fireEvent.change(composer, { target: { value: `${chip} $`, selectionStart: chip.length + 2 } })

    expect(await screen.findByText('No more skills are available.')).toBeTruthy()
    expect(screen.queryByRole('option', { name: /Airtable CLI/ })).toBeNull()
  })

  it('lists skills under slash and dollar and MCP servers only under at', async () => {
    const transport = createResourceTransport(async (method) => {
      if (method === 'skills.list') {
        return {
          capabilities: { inventory: true, configure: false, install: false },
          skills: [
            {
              id: '/Users/me/.agents/skills/animate/SKILL.md',
              name: 'animate',
              displayName: 'Animate',
              description: 'Build an animation from scratch',
              source: { type: 'folder', path: '/Users/me/.agents/skills/animate' },
              scope: 'user',
              enabled: true,
              dependencyErrors: [],
            },
          ],
          errors: [],
        }
      }
      if (method === 'mcp.list') {
        return {
          capabilities: {
            inventory: false,
            add: true,
            update: true,
            remove: true,
            reload: false,
            startOAuth: false,
            cancelOAuth: false,
          },
          servers: [
            {
              id: 'officialDocs',
              displayName: 'Official Docs',
              description: 'Search official product documentation',
              scope: 'global',
              enabled: true,
              auth: { status: 'not_required' },
              startup: { state: 'ready' },
              tools: [],
              resources: [],
              resourceTemplates: [],
            },
          ],
        }
      }
      if (method === 'commands.list') return { commands: [], loading: false }
      throw new Error(`Unexpected request: ${method}`)
    })
    renderComposer(vi.fn(), { transport })
    const composer = screen.getByPlaceholderText('Do anything')

    for (const marker of ['/', '$'] as const) {
      fireEvent.change(composer, { target: { value: marker, selectionStart: 1 } })
      expect(await screen.findByRole('option', { name: /Animate/ })).toBeTruthy()
      expect(screen.queryByRole('option', { name: /Official Docs/ })).toBeNull()
      fireEvent.keyDown(composer, { key: 'Escape' })
    }
    fireEvent.change(composer, { target: { value: '@', selectionStart: 1 } })
    expect(await screen.findByRole('option', { name: /Official Docs/ })).toBeTruthy()
    expect(screen.queryByRole('option', { name: /Animate/ })).toBeNull()
  })

  it('closes the resource picker before Escape interrupts a running turn', async () => {
    const onInterrupt = vi.fn()
    renderComposer(vi.fn(), {
      running: true,
      onInterrupt,
      transport: populatedResourceTransport(),
    })
    const composer = screen.getByPlaceholderText('Do anything')
    fireEvent.change(composer, { target: { value: '$', selectionStart: 1 } })
    await screen.findByRole('listbox', { name: 'Skills' })

    fireEvent.keyDown(composer, { key: 'Escape' })
    expect(onInterrupt).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox', { name: 'Skills' })).toBeNull()

    fireEvent.keyDown(composer, { key: 'Escape' })
    expect(onInterrupt).toHaveBeenCalledOnce()
  })
})

describe('Composer provider commands', () => {
  it('offers commands only at the start of the message and inserts the chosen one as a chip', async () => {
    const onSend = vi.fn()
    const transport = commandResourceTransport()
    renderComposer(onSend, { transport, provider: 'claude-code', threadId: 'thread-1' })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement

    fireEvent.change(composer, { target: { value: 'Explain /code', selectionStart: 13 } })
    expect(screen.queryByRole('listbox')).toBeNull()

    fireEvent.change(composer, { target: { value: '/code', selectionStart: 5 } })
    const option = await screen.findByRole('option', { name: /\/code-review/ })
    expect(option.getAttribute('aria-selected')).toBe('true')
    expect(option.getAttribute('title')).toBe('/code-review [low|high] [<pr#>]')
    expect(transport.request).toHaveBeenCalledWith('commands.list', {
      provider: 'claude-code',
      projectPath: '/work/harness',
      threadId: 'thread-1',
    })
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onSend).not.toHaveBeenCalled()
    expect(composer.value).toBe(`${composerChipText('/code-review', 'command')} `)
    expect((await findChip('command')).textContent).toContain('code-review')
    expect(screen.queryByRole('listbox')).toBeNull()

    fireEvent.change(composer, { target: { value: '/code-review high', selectionStart: 17 } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('/code-review high', [])
  })

  it('puts a command picked after skill chips in front of them', async () => {
    const onSend = vi.fn()
    renderComposer(onSend, { transport: commandResourceTransport(), provider: 'claude-code' })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    const cook = composerChipText('$cook', 'skill')
    const docs = composerChipText('@docs', 'mcp')
    const picks = `${cook} ${docs} `

    fireEvent.change(composer, {
      target: { value: `${picks}/comp`, selectionStart: picks.length + 5 },
    })
    await screen.findByRole('option', { name: /\/compact/ })
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onSend).not.toHaveBeenCalled()
    expect(composer.value).toBe(`${composerChipText('/compact', 'command')} ${picks}`)
    await waitFor(() => expect(composer.selectionStart).toBe(composer.value.length))
    fireEvent.change(composer, { target: { value: `${composer.value}keep the plan` } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('/compact $cook @docs keep the plan', [])
  })

  it('picks an exactly typed command behind chips instead of sending it after them', async () => {
    const onSend = vi.fn()
    renderComposer(onSend, { transport: commandResourceTransport(), provider: 'claude-code' })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    const cook = composerChipText('$cook', 'skill')

    fireEvent.change(composer, {
      target: { value: `${cook} /context`, selectionStart: cook.length + 9 },
    })
    await screen.findByRole('option', { name: /\/context/ })
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onSend).not.toHaveBeenCalled()
    expect(composerWireText(composer.value)).toBe('/context $cook ')
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('/context $cook', [])
  })

  it('sends an exactly typed command without arguments on the first Enter', async () => {
    const onSend = vi.fn()
    renderComposer(onSend, { transport: commandResourceTransport(), provider: 'claude-code' })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement

    fireEvent.change(composer, { target: { value: '/context', selectionStart: 8 } })
    await screen.findByRole('option', { name: /\/context/ })
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onSend).toHaveBeenCalledWith('/context', [])
    expect(composer.value).toBe('')
  })

  it('completes an exactly typed command that takes arguments instead of sending it', async () => {
    const onSend = vi.fn()
    renderComposer(onSend, { transport: commandResourceTransport(), provider: 'claude-code' })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement

    fireEvent.change(composer, { target: { value: '/compact', selectionStart: 8 } })
    await screen.findByRole('option', { name: /\/compact/ })
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onSend).not.toHaveBeenCalled()
    expect(composerWireText(composer.value)).toBe('/compact ')
    expect(hasComposerChips(composer.value)).toBe(true)

    // Arguments typed after the chip go out after the command.
    fireEvent.change(composer, {
      target: {
        value: `${composer.value}keep the plan`,
        selectionStart: composer.value.length + 13,
      },
    })
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('/compact keep the plan', [])
  })

  it("lists TasteCode's own commands first and in place of a provider's namesake", async () => {
    renderComposer(vi.fn(), {
      transport: commandResourceTransport(),
      provider: 'claude-code',
      threadId: 'thread-1',
      onFeedbackCommand: vi.fn(),
    })
    const composer = screen.getByPlaceholderText('Do anything')

    fireEvent.change(composer, { target: { value: '/', selectionStart: 1 } })
    await screen.findByRole('option', { name: /\/code-review/ })

    expect(
      screen
        .getAllByRole('option')
        .map((option) => option.querySelector('.composer-resource-picker__name')?.textContent),
    ).toEqual(['/permissions', '/side', '/feedback', '/code-review', '/context', '/compact'])
    expect(screen.getByRole('option', { name: /\/feedback/ }).textContent).toContain(
      'Send feedback to the TasteCode team',
    )
  })

  it('offers /side only in a started chat and /feedback only while feedback works', async () => {
    renderComposer(vi.fn(), { transport: commandResourceTransport(), provider: 'claude-code' })
    const composer = screen.getByPlaceholderText('Do anything')

    fireEvent.change(composer, { target: { value: '/', selectionStart: 1 } })
    await screen.findByRole('option', { name: /\/code-review/ })

    expect(screen.queryByRole('option', { name: /\/side/ })).toBeNull()
    expect(screen.getByRole('option', { name: /\/feedback/ }).textContent).toContain(
      'Send feedback to the provider',
    )
  })

  it('runs an exactly typed TasteCode command on the first Enter', async () => {
    const onSend = vi.fn()
    const onFeedbackCommand = vi.fn()
    renderComposer(onSend, {
      transport: commandResourceTransport(),
      provider: 'claude-code',
      threadId: 'thread-1',
      onFeedbackCommand,
      sendAvailability: 'setup-required',
    })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement

    fireEvent.change(composer, { target: { value: '/feedback', selectionStart: 9 } })
    await screen.findByRole('option', { name: /\/feedback/ })
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onFeedbackCommand).toHaveBeenCalledWith('')
    expect(onSend).not.toHaveBeenCalled()
    expect(composer.value).toBe('')
  })

  it('completes /side from its prefix or alias and keeps the side-chat send', async () => {
    const onSend = vi.fn()
    renderComposer(onSend, {
      transport: commandResourceTransport(),
      provider: 'claude-code',
      threadId: 'thread-1',
    })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement

    fireEvent.change(composer, { target: { value: '/si', selectionStart: 3 } })
    await screen.findByRole('option', { name: /\/side/ })
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(composerWireText(composer.value)).toBe('/side ')

    fireEvent.change(composer, { target: { value: '/bt', selectionStart: 3 } })
    await screen.findByRole('option', { name: /\/side/ })
    fireEvent.keyDown(composer, { key: 'Tab' })
    expect(composerWireText(composer.value)).toBe('/btw ')

    fireEvent.change(composer, { target: { value: '/btw', selectionStart: 4 } })
    await screen.findByRole('option', { name: /\/side/ })
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('/btw', [])
  })

  it('sends a fully typed command the picker has not listed yet', () => {
    const onSend = vi.fn()
    const transport = createResourceTransport(() => new Promise(() => undefined))
    renderComposer(onSend, { transport, provider: 'claude-code' })
    const composer = screen.getByPlaceholderText('Do anything')

    fireEvent.change(composer, { target: { value: '/usage', selectionStart: 6 } })
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onSend).toHaveBeenCalledWith('/usage', [])
  })
})

describe('Composer arguments typed before the command list arrives', () => {
  const prompt = '/taste-pro a website'
  const inventory = {
    commands: [{ name: 'taste-pro', description: 'Builds sites', kind: 'skill' }],
    loading: false,
  }

  function typeCharacters(composer: HTMLTextAreaElement, text: string) {
    for (const character of text) {
      expect(fireEvent.keyDown(composer, { key: character })).toBe(true)
      act(() => {
        const start = composer.selectionStart
        const end = composer.selectionEnd
        setNativeValue.call(
          composer,
          composer.value.slice(0, start) + character + composer.value.slice(end),
        )
        composer.setSelectionRange(start + 1, start + 1)
        composer.dispatchEvent(
          new InputEvent('input', { bubbles: true, inputType: 'insertText', data: character }),
        )
      })
      fireEvent.keyUp(composer, { key: character })
      fireEvent.select(composer)
    }
  }

  describe.each(['pending', 'empty', 'loading'] as const)('with a %s list', (initial) => {
    it.each(Array.from({ length: prompt.length }, (_, index) => index + 1))(
      'preserves every character when commands arrive after character %i',
      async (arrivalOffset) => {
        const onSend = vi.fn()
        const commands = deferred()
        let commandRequests = 0
        const transport = new TestTransport(async (method) => {
          if (method === 'skills.list')
            return {
              capabilities: { inventory: false, configure: false, install: false },
              skills: [],
              errors: [],
            }
          if (method === 'commands.list') {
            commandRequests += 1
            return initial === 'pending' || commandRequests > 1
              ? commands.promise
              : { commands: [], loading: initial === 'loading' }
          }
          throw new Error(`Unexpected request: ${method}`)
        })
        renderComposer(onSend, {
          transport,
          provider: 'claude-code',
          projectPath: '/work/project',
          newSession: true,
        })
        const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
        composer.focus()
        typeCharacters(composer, '/')
        await waitFor(
          () =>
            expect(transport.requests.some(({ method }) => method === 'commands.list')).toBe(true),
          { timeout: 5_000 },
        )
        if (initial !== 'pending') {
          act(() => {
            transport.emit('commands.changed', {
              provider: 'claude-code',
              projectPath: '/work/project',
            })
          })
          await waitFor(() => expect(commandRequests).toBe(2))
        }
        typeCharacters(composer, prompt.slice(1, arrivalOffset))

        await act(async () => {
          commands.resolve(inventory)
          await commands.promise
        })

        if (arrivalOffset <= '/taste-pro'.length)
          expect(screen.getByRole('option', { name: /taste-pro/ })).toBeTruthy()
        expect(composer.value).toBe(prompt.slice(0, arrivalOffset))
        expect(composer.selectionStart).toBe(arrivalOffset)
        expect(composer.selectionEnd).toBe(arrivalOffset)
        typeCharacters(composer, prompt.slice(arrivalOffset))
        expect(composer.value).toBe(prompt)
        fireEvent.keyDown(composer, { key: 'Enter' })
        expect(onSend).toHaveBeenCalledWith(prompt, [])
      },
    )
  })

  /** Claude-shaped: the list answers only once the provider has started. */
  function lateCommands() {
    const commands = deferred()
    const transport = createResourceTransport(async (method) => {
      if (method === 'skills.list')
        return {
          capabilities: { inventory: false, configure: false, install: false },
          skills: [],
          errors: [],
        }
      if (method === 'commands.list') return commands.promise
      throw new Error(`Unexpected request: ${method}`)
    })
    const arrive = () =>
      act(async () => {
        commands.resolve({
          commands: [{ name: 'taste-pro', description: 'Builds sites', kind: 'skill' }],
          loading: false,
        })
        await commands.promise
      })
    return { transport, arrive }
  }

  it.each(['Enter', 'Tab', 'click'] as const)(
    'keeps arguments typed at the caret after a late command is picked with %s',
    async (pick) => {
      const onSend = vi.fn()
      const { transport, arrive } = lateCommands()
      renderComposer(onSend, { transport, provider: 'claude-code', newSession: true })
      const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
      fakeEditor(composer)
      composer.focus()
      typeCharacters(composer, '/taste')
      await waitFor(
        () => expect(transport.request).toHaveBeenCalledWith('commands.list', expect.anything()),
        { timeout: 5_000 },
      )
      await arrive()
      typeCharacters(composer, '-pro')
      const option = screen.getByRole('option', { name: /taste-pro/ })
      if (pick === 'click') fireEvent.click(option)
      else fireEvent.keyDown(composer, { key: pick })

      expect(composer.value).toBe(`${composerChipText('/taste-pro', 'skill')} `)
      expect(composer.selectionStart).toBe(composer.value.length)
      typeCharacters(composer, 'a website')
      expect(composer.value).toBe(`${composerChipText('/taste-pro', 'skill')} a website`)
      fireEvent.keyDown(composer, { key: 'Enter' })
      expect(onSend).toHaveBeenCalledWith(prompt, [])
    },
  )

  it('sends the command and its arguments exactly as typed', async () => {
    const onSend = vi.fn()
    const { transport, arrive } = lateCommands()
    renderComposer(onSend, { transport, provider: 'claude-code' })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fakeEditor(composer)

    composer.focus()
    typeCharacters(composer, prompt)
    await arrive()
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(onSend).toHaveBeenCalledWith('/taste-pro a website', [])
  })

  it.each(['unavailable', 'declined'] as const)(
    'preserves fast typing across the next frame when native insertion is %s',
    async (nativeInsertion) => {
      const onSend = vi.fn()
      const { transport, arrive } = lateCommands()
      renderComposer(onSend, { transport, provider: 'claude-code', newSession: true })
      const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
      composer.focus()
      typeCharacters(composer, '/taste-pro')
      await waitFor(
        () => expect(transport.request).toHaveBeenCalledWith('commands.list', expect.anything()),
        { timeout: 5_000 },
      )
      await arrive()
      await screen.findByRole('option', { name: /taste-pro/ })
      const frames: FrameRequestCallback[] = []
      vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) =>
        frames.push(callback),
      )
      Object.defineProperty(document, 'execCommand', {
        configurable: true,
        value: nativeInsertion === 'declined' ? vi.fn(() => false) : undefined,
      })
      try {
        fireEvent.keyDown(composer, { key: 'Tab' })
        expect(composer.value).toBe(`${composerChipText('/taste-pro', 'skill')} `)
        expect(composer.selectionStart).toBe(composer.value.length)
        typeCharacters(composer, 'a')
        act(() => frames.splice(0).forEach((callback) => callback(0)))
        typeCharacters(composer, ' website')
        fireEvent.keyDown(composer, { key: 'Enter' })
        expect(onSend).toHaveBeenCalledWith(prompt, [])
      } finally {
        Reflect.deleteProperty(document, 'execCommand')
      }
    },
  )

  it('keeps the space before the arguments when the command is picked after they were typed', async () => {
    const onSend = vi.fn()
    const { transport, arrive } = lateCommands()
    renderComposer(onSend, { transport, provider: 'claude-code' })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fakeEditor(composer)

    composer.focus()
    typeCharacters(composer, prompt)
    await arrive()
    // Back to the end of the command, where the menu opens again with the list.
    composer.setSelectionRange(10, 10)
    fireEvent.select(composer)
    await screen.findByRole('option', { name: /taste-pro/ })
    fireEvent.keyDown(composer, { key: 'Enter' })

    expect(composer.value).toBe(`${composerChipText('/taste-pro', 'skill')} a website`)
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('/taste-pro a website', [])
  })
})

describe('Composer permissions', () => {
  it('shows an icon for every mode and offers auto-review only when supported', () => {
    const unsupported = renderComposer(vi.fn())
    fireEvent.click(screen.getByRole('button', { name: 'Permissions' }))
    expect(screen.getByRole('menu').classList.contains('menu--compact')).toBe(true)
    expect(screen.getByRole('menu').classList.contains('menu--permissions')).toBe(true)
    expect(screen.queryByRole('menuitem', { name: /Auto-review/ })).toBeNull()
    expect(screen.getByRole('menuitem', { name: /Ask first/ }).querySelector('svg')).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /Auto-approve/ }).querySelector('svg')).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /Full access/ }).querySelector('svg')).toBeTruthy()

    unsupported.unmount()
    renderComposer(vi.fn(), { autoReviewSupported: true })
    fireEvent.click(screen.getByRole('button', { name: 'Permissions' }))
    const autoApprove = screen.getByRole('menuitem', { name: /Auto-approve/ })
    const autoReview = screen.getByRole('menuitem', { name: /Auto-review/ })
    expect(autoApprove.querySelector('.tabler-icon-shield-check')).toBeTruthy()
    expect(autoReview.querySelector('.tabler-icon-scan-eye')).toBeTruthy()
    expect(autoReview.classList.contains('composer__permission-option--auto-review')).toBe(true)
    expect(
      screen
        .getByRole('menuitem', { name: /Full access/ })
        .classList.contains('composer__permission-option--full'),
    ).toBe(true)
  })

  it('colors the selected auto-review and full-access triggers', () => {
    const autoReview = renderComposer(vi.fn(), {
      approval: 'auto-review',
      autoReviewSupported: true,
    })
    expect(
      screen.getByRole('button', { name: 'Permissions' }).querySelector('.tool--review'),
    ).toBeTruthy()

    autoReview.unmount()
    renderComposer(vi.fn(), { approval: 'full' })
    expect(
      screen.getByRole('button', { name: 'Permissions' }).querySelector('.tool--danger'),
    ).toBeTruthy()
  })

  it('names the current mode in a tooltip, since a narrow composer shows only its icon', () => {
    renderComposer(vi.fn(), { approval: 'auto-review', autoReviewSupported: true })
    expect(screen.getByRole('button', { name: 'Permissions' }).getAttribute('title')).toBe(
      'Permissions: Auto-review',
    )
  })

  it('stays usable while a session is running so the access level can change mid-chat', () => {
    renderComposer(vi.fn(), { running: true })

    fireEvent.click(screen.getByRole('button', { name: 'Permissions' }))

    expect(screen.getByRole('menuitem', { name: /Full access/ })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: /Ask first/ })).toBeTruthy()
  })
})

describe('Composer Creatify toggle', () => {
  it('exposes a pressed toggle through its callback', () => {
    const onDesignModeChange = vi.fn()
    const view = renderComposer(vi.fn(), { onDesignModeChange })

    const design = screen.getByRole('button', { name: 'Creatify' })
    expect(design.getAttribute('aria-pressed')).toBe('false')
    expect(design.closest('.composer__design-beam')?.hasAttribute('data-active')).toBe(false)
    expect(design.closest('.composer__design-button-beam')?.hasAttribute('data-active')).toBe(false)
    expect(design.closest('.composer__design-beam')?.querySelector('[data-beam-bloom]')).toBeNull()
    expect(
      design.closest('.composer__design-button-beam')?.querySelector('[data-beam-bloom]'),
    ).toBeNull()
    fireEvent.click(design)
    expect(onDesignModeChange).toHaveBeenCalledWith(true)

    view.unmount()
    renderComposer(vi.fn(), { designMode: true })
    const activeDesign = screen.getByRole('button', { name: 'Creatify' })
    expect(activeDesign.getAttribute('aria-pressed')).toBe('true')
    expect(activeDesign.closest('.composer__design-beam')?.hasAttribute('data-active')).toBe(true)
    expect(activeDesign.closest('.composer__design-button-beam')?.hasAttribute('data-active')).toBe(
      true,
    )
    expect(
      activeDesign.closest('.composer__design-beam')?.querySelector('[data-beam-bloom]'),
    ).toBeTruthy()
    expect(
      activeDesign.closest('.composer__design-button-beam')?.querySelector('[data-beam-bloom]'),
    ).toBeTruthy()
  })
})

describe('Composer project requirement', () => {
  it('keeps the draft when send is blocked without a project', () => {
    const onSend = vi.fn()
    const onProjectRequired = vi.fn()
    renderComposer(onSend, {
      projects: [],
      projectPath: undefined,
      projectName: undefined,
      onProjectRequired,
    })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement

    fireEvent.change(composer, { target: { value: 'Keep this prompt' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))

    expect(onProjectRequired).toHaveBeenCalledOnce()
    expect(onSend).not.toHaveBeenCalled()
    expect(composer.value).toBe('Keep this prompt')
  })

  // #2194: with no project yet the picker was empty, so no local folder could be chosen here.
  it('offers a new project from the picker, also when there is none yet', () => {
    const onAddProject = vi.fn()
    renderComposer(vi.fn(), {
      projects: [],
      projectPath: undefined,
      projectName: undefined,
      onAddProject,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Choose project' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'New project' }))

    expect(onAddProject).toHaveBeenCalledOnce()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('lists the projects before the new project entry', () => {
    renderComposer(vi.fn())
    fireEvent.click(screen.getByRole('button', { name: 'Choose project' }))

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      expect.stringContaining('TasteCode'),
      'New project',
    ])
  })
})

describe('Composer height', () => {
  it('keeps the transcript clear of the queued prompts above the box', () => {
    const conversation = document.body.appendChild(document.createElement('div'))
    conversation.className = 'stage__conversation'
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList.contains('composer__queue')) return queueRect(60, 50)
      if (this.classList.contains('composer')) return queueRect(100, 120)
      return queueRect(0, 0)
    })
    const overlay = () => conversation.style.getPropertyValue('--composer-overlay-height')

    const view = renderComposer(
      vi.fn(),
      { newSession: false, running: true },
      Composer,
      conversation,
    )
    expect(overlay()).toBe('120px')

    // The queue hangs 40px above the root, so the transcript ends 40px higher.
    view.rerenderComposer({
      queuedTurns: [{ id: 'q1', text: 'Next prompt', attachments: [], createdAt: 1 }],
    })
    expect(overlay()).toBe('160px')

    view.rerenderComposer({ queuedTurns: [] })
    view.unmount()
    conversation.remove()
  })

  it('skips capped insertion layout reads but still shrinks after deletion', async () => {
    renderComposer(vi.fn())
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    let contentHeight = 120
    let layoutReads = 0
    Object.defineProperty(composer, 'offsetHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1
        return Number.parseInt(composer.style.height, 10) || 40
      },
    })
    Object.defineProperty(composer, 'scrollHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1
        return contentHeight
      },
    })

    expect(composer.getAttribute('rows')).toBe('1')
    fireEvent.change(composer, { target: { value: 'one\ntwo\nthree' } })
    await waitFor(() => expect(composer.style.height).toBe('120px'))
    expect(composer.style.overflowY).toBe('hidden')

    contentHeight = 300
    const cappedText = Array.from({ length: 11 }, () => 'line').join('\n')
    fireEvent.change(composer, {
      target: { value: cappedText },
    })
    await waitFor(() => expect(composer.style.height).toBe('242px'))
    expect(composer.style.overflowY).toBe('auto')

    const readsAtCap = layoutReads
    fireEvent.input(composer, {
      target: { value: `${cappedText}x` },
      inputType: 'insertText',
      data: 'x',
    })
    fireEvent.input(composer, {
      target: { value: `${cappedText}x pasted` },
      inputType: 'insertFromPaste',
      data: ' pasted',
    })
    fireEvent.input(composer, {
      target: { value: `${cappedText}x pasted\n` },
      inputType: 'insertLineBreak',
      data: null,
    })
    expect(layoutReads).toBe(readsAtCap)

    contentHeight = 120
    fireEvent.input(composer, {
      target: { value: 'one\ntwo\nthree' },
      inputType: 'deleteContentBackward',
      data: null,
    })
    await waitFor(() => expect(composer.style.height).toBe('120px'))
    expect(composer.style.overflowY).toBe('hidden')
    expect(layoutReads).toBe(readsAtCap + 2)
  })

  it('remeasures a capped composer after its width changes', async () => {
    let resize: ResizeObserverCallback | undefined
    class TestResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        resize = callback
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal('ResizeObserver', TestResizeObserver)

    renderComposer(vi.fn())
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    let contentHeight = 300
    let layoutReads = 0
    Object.defineProperty(composer, 'offsetHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1
        return Number.parseInt(composer.style.height, 10) || 40
      },
    })
    Object.defineProperty(composer, 'scrollHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1
        return contentHeight
      },
    })

    const cappedText = 'line\n'.repeat(11)
    fireEvent.change(composer, { target: { value: cappedText } })
    await waitFor(() => expect(composer.style.height).toBe('242px'))
    const readsAtCap = layoutReads
    const resizeTo = (width: number) =>
      resize?.([{ contentRect: { width } } as ResizeObserverEntry], {} as ResizeObserver)
    // The first report is where it starts; then it widens over a few frames.
    resizeTo(500)
    contentHeight = 120
    resizeTo(640)
    resizeTo(700)
    // Nothing is measured while the width is still moving.
    expect(layoutReads).toBe(readsAtCap)

    // Once it holds still, the draft is fitted again without a key press.
    await waitFor(() => expect(composer.style.height).toBe('120px'))
    expect(composer.style.overflowY).toBe('hidden')
    expect(layoutReads).toBe(readsAtCap + 2)
  })

  it('remeasures injected drafts and resets the capped state after send', async () => {
    const view = renderComposer(vi.fn())
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    let contentHeight = 300
    let layoutReads = 0
    Object.defineProperty(composer, 'offsetHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1
        // A new chat's box rests 66px tall.
        return Number.parseInt(composer.style.height, 10) || 66
      },
    })
    Object.defineProperty(composer, 'scrollHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1
        return contentHeight
      },
    })

    fireEvent.change(composer, { target: { value: 'line\n'.repeat(11) } })
    await waitFor(() => expect(composer.style.height).toBe('242px'))

    contentHeight = 110
    const readsBeforeDraft = layoutReads
    view.rerenderComposer({ draftRequest: { text: 'Short injected draft', request: 1 } })
    await waitFor(() => expect(composer.style.height).toBe('110px'))
    expect(layoutReads).toBe(readsBeforeDraft + 2)

    contentHeight = 300
    fireEvent.change(composer, { target: { value: 'Send this\n'.repeat(11) } })
    await waitFor(() => expect(composer.style.height).toBe('242px'))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    // Sending docks the bar, so the box goes to the docked one-line height.
    await waitFor(() => expect(composer.style.height).toBe('40px'))

    contentHeight = 100
    const readsAfterSend = layoutReads
    fireEvent.input(composer, {
      target: { value: 'x' },
      inputType: 'insertText',
      data: 'x',
    })
    await waitFor(() => expect(composer.style.height).toBe('100px'))
    // Still a new chat here, so the box is not at its resting height and the
    // overflow pre-read is skipped: one height read, one measurement.
    expect(layoutReads).toBe(readsAfterSend + 2)
  })

  it('keeps a capped box still while backspacing in a long paste', async () => {
    renderComposer(vi.fn())
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    let contentHeight = 200_020
    let layoutReads = 0
    Object.defineProperty(composer, 'offsetHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1
        // A new chat's box rests 66px tall.
        return Number.parseInt(composer.style.height, 10) || 66
      },
    })
    Object.defineProperty(composer, 'scrollHeight', {
      configurable: true,
      get: () => {
        layoutReads += 1
        return contentHeight
      },
    })
    const backspace = (value: string) =>
      fireEvent.input(composer, { target: { value }, inputType: 'deleteContentBackward' })

    let value = `${'log line\n'.repeat(10_000)}${'x'.repeat(80)}`
    fireEvent.change(composer, { target: { value } })
    await waitFor(() => expect(composer.style.height).toBe('242px'))
    const readsAtCap = layoutReads
    // Every line is 20px, so 10,000 hard line breaks stay over the cap whatever is deleted here.
    for (let key = 0; key < 50; key += 1) {
      value = value.slice(0, -1)
      backspace(value)
    }
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(layoutReads).toBe(readsAtCap)
    expect(composer.value).toBe(value)
    expect(composer.style.height).toBe('242px')
    expect(composer.style.overflowY).toBe('auto')

    // Deleting the whole paste lets the box shrink.
    contentHeight = 66
    backspace('One line')
    await waitFor(() => expect(composer.style.height).toBe('66px'))
    expect(composer.style.overflowY).toBe('hidden')

    contentHeight = 420
    fireEvent.change(composer, { target: { value: 'line\n'.repeat(20) } })
    await waitFor(() => expect(composer.style.height).toBe('242px'))
    // Twelve lines are 260px: still over the cap, still not measured.
    const readsAtTwelveLines = layoutReads
    contentHeight = 260
    backspace('line\n'.repeat(11))
    expect(layoutReads).toBe(readsAtTwelveLines)
    // Eleven lines are 240px and could fit: measured, and the box comes off the cap.
    contentHeight = 240
    backspace(`${'line\n'.repeat(10)}line`)
    await waitFor(() => expect(composer.style.height).toBe('240px'))
    expect(composer.style.overflowY).toBe('hidden')
    expect(layoutReads).toBeGreaterThan(readsAtTwelveLines)

    // A backspace before the paste's height lands keeps that pending height.
    contentHeight = 200_020
    value = 'log line\n'.repeat(10_000)
    fireEvent.change(composer, { target: { value } })
    const readsAfterPaste = layoutReads
    backspace(value.slice(0, -1))
    expect(layoutReads).toBe(readsAfterPaste)
    await waitFor(() => expect(composer.style.height).toBe('242px'))
    expect(composer.style.overflowY).toBe('auto')
  })

  it('keeps a one-line box whose text fits without the height: auto measurement', async () => {
    renderComposer(vi.fn())
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    // A new chat's box rests 66px tall.
    let contentHeight = 66
    const heightsWhenMeasured: string[] = []
    Object.defineProperty(composer, 'offsetHeight', {
      configurable: true,
      get: () => Number.parseInt(composer.style.height, 10) || 66,
    })
    Object.defineProperty(composer, 'scrollHeight', {
      configurable: true,
      get: () => {
        heightsWhenMeasured.push(composer.style.height)
        return contentHeight
      },
    })

    fireEvent.change(composer, { target: { value: 'One line' } })
    fireEvent.change(composer, { target: { value: 'One line that still fits' } })
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(heightsWhenMeasured).toEqual(['', ''])
    expect(composer.style.height).toBe('')
    expect(composer.style.overflowY).toBe('hidden')

    contentHeight = 96
    fireEvent.change(composer, { target: { value: 'One line\nand a second' } })
    await waitFor(() => expect(composer.style.height).toBe('96px'))
    expect(heightsWhenMeasured.at(-1)).toBe('auto')
  })

  it('gives a docked draft that wraps the full width until it is emptied', async () => {
    renderComposer(vi.fn(), { newSession: false })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    const prompt = composer.closest('.composer__prompt') as HTMLElement
    let contentHeight = 40
    Object.defineProperty(composer, 'offsetHeight', {
      configurable: true,
      get: () => Number.parseInt(composer.style.height, 10) || 40,
    })
    Object.defineProperty(composer, 'scrollHeight', {
      configurable: true,
      get: () => contentHeight,
    })

    // The docked card has Sable's two rows at every length (composer-sable.css);
    // data-wraps still marks a draft that has wrapped once.
    expect(prompt.classList.contains('is-inline')).toBe(false)
    fireEvent.change(composer, { target: { value: 'One line' } })
    expect(prompt.hasAttribute('data-wraps')).toBe(false)

    contentHeight = 60
    fireEvent.change(composer, { target: { value: 'A line long enough to wrap in the bar' } })
    expect(prompt.hasAttribute('data-wraps')).toBe(true)

    // Shortening it does not flip the layout back at the wrap point.
    contentHeight = 40
    fireEvent.change(composer, { target: { value: 'A line' } })
    expect(prompt.hasAttribute('data-wraps')).toBe(true)

    fireEvent.change(composer, { target: { value: '' } })
    expect(prompt.hasAttribute('data-wraps')).toBe(false)
  })

  it('keeps a new chat on two rows whatever the draft', () => {
    renderComposer(vi.fn(), { newSession: true })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    const prompt = composer.closest('.composer__prompt') as HTMLElement
    Object.defineProperty(composer, 'scrollHeight', { configurable: true, get: () => 120 })

    fireEvent.change(composer, { target: { value: 'line\n'.repeat(4) } })
    expect(prompt.classList.contains('is-inline')).toBe(false)
    expect(prompt.hasAttribute('data-wraps')).toBe(false)
  })
})

describe('Composer context usage', () => {
  // The ring is lazy; load it once so the first render does not race a cold transform.
  beforeAll(async () => {
    await import('./ContextUsage.js')
  })

  it('shows exact context details on the compact ring', async () => {
    renderComposer(vi.fn(), {
      usage: {
        inputTokens: 12_000,
        cachedInputTokens: 0,
        outputTokens: 3_000,
        reasoningTokens: 0,
        totalTokens: 15_000,
        contextWindow: 100_000,
      },
    })

    const meter = await screen.findByRole('img', { name: /context tokens used \(15%\)/ })
    expect(screen.getByRole('tooltip').textContent).toContain('15% context used')
    // The number sits next to the ring so it reads as usage, not as a spinner.
    expect(meter.querySelector('.context-usage__track')).toBeTruthy()
    expect(meter.querySelector('.context-usage__value')?.textContent).toBe('15%')
  })

  it('never shows 0% once the chat has used some context', async () => {
    renderComposer(vi.fn(), {
      usage: {
        inputTokens: 400,
        cachedInputTokens: 0,
        outputTokens: 100,
        reasoningTokens: 0,
        totalTokens: 500,
        contextWindow: 200_000,
      },
    })

    const meter = await screen.findByRole('img', { name: /context tokens used \(<1%\)/ })
    expect(meter.querySelector('.context-usage__value')?.textContent).toBe('<1%')
    expect(screen.getByRole('tooltip').textContent).toContain('<1% context used')
  })

  it('does not render a false ring restored from cumulative accounting', () => {
    const restored = reduce(emptyThread, {
      type: 'usage.updated',
      usage: {
        inputTokens: 570_000,
        cachedInputTokens: 490_000,
        outputTokens: 25_000,
        reasoningTokens: 6_152,
        totalTokens: 601_152,
        cumulative: true,
        inputIncludesCached: true,
        contextWindow: 258_400,
      },
    })

    renderComposer(vi.fn(), { usage: restored.usage })

    expect(screen.queryByRole('img', { name: /context tokens used/ })).toBeNull()
  })
})

describe('Composer branch shelf', () => {
  it('draws the project, branch and mode menus as one shelf menu', () => {
    renderComposer(vi.fn())
    for (const label of ['Choose project', 'Choose branch', 'Workspace mode']) {
      fireEvent.click(screen.getByRole('button', { name: label }))
      const panel = document.querySelector('.menu.popup[data-popup-state="open"]')
      expect(panel?.classList.contains('menu--shelf'), label).toBe(true)
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    }
  })

  it('lists projects by name, with the path as the tooltip', () => {
    renderComposer(vi.fn())
    fireEvent.click(screen.getByRole('button', { name: 'Choose project' }))

    const menu = screen.getByRole('menu')
    expect(menu.classList.contains('menu--project-picker')).toBe(true)
    expect(menu.querySelector('.menu__desc')).toBeNull()
    const project = screen.getByRole('menuitem', { name: 'TasteCode' })
    expect(project.classList.contains('is-active')).toBe(true)
    expect(project.querySelector('[title]')?.getAttribute('title')).toBe('/work/harness')
  })

  it('checks the current workspace mode', () => {
    renderComposer(vi.fn())
    fireEvent.click(screen.getByRole('button', { name: 'Workspace mode' }))

    const menu = screen.getByRole('menu')
    expect(menu.classList.contains('menu--mode')).toBe(true)
    const local = screen.getByRole('menuitemradio', { name: 'Local' })
    expect(local.getAttribute('aria-checked')).toBe('true')
    expect(local.classList.contains('is-active')).toBe(true)
    expect(screen.getByRole('menuitemradio', { name: 'Isolated' }).classList).not.toContain(
      'is-active',
    )
  })

  it('disables Isolated with its reason when the project cannot isolate', () => {
    const onIsolateChange = vi.fn()
    renderComposer(vi.fn(), {
      isolateUnavailable: 'Isolated needs a Git repository',
      onIsolateChange,
    })
    fireEvent.click(screen.getByRole('button', { name: 'Workspace mode' }))

    const isolated = screen.getByRole('menuitemradio', { name: /^Isolated/ }) as HTMLButtonElement
    expect(isolated.disabled).toBe(true)
    expect(isolated.textContent).toContain('Isolated needs a Git repository')
    fireEvent.click(isolated)
    expect(onIsolateChange).not.toHaveBeenCalled()
  })

  it('shows the branch picker only when the project has branches', () => {
    renderComposer(vi.fn())
    expect(screen.getByRole('button', { name: 'Choose branch' })).toBeTruthy()

    cleanup()
    renderComposer(vi.fn(), { branch: undefined, branches: [] })
    expect(screen.queryByRole('button', { name: 'Choose branch' })).toBeNull()
  })

  it('keeps main first and filters branches from the shared search field', () => {
    renderComposer(vi.fn(), {
      branch: 'feature/current',
      branches: ['feature/current', 'main', 'agent/review', 'fix/desktop'],
    })

    fireEvent.click(screen.getByRole('button', { name: 'Choose branch' }))

    const dialog = screen.getByRole('dialog', { name: 'Choose branch' })
    const branchNames = Array.from(dialog.querySelectorAll('.menu__item')).map((item) =>
      item.getAttribute('aria-label'),
    )
    expect(branchNames).toEqual(['main', 'feature/current', 'agent/review', 'fix/desktop'])

    const search = screen.getByRole('searchbox', { name: 'Search branches' })
    fireEvent.change(search, { target: { value: 'agent' } })

    expect(screen.getByRole('menuitem', { name: 'agent/review' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'main' })).toBeNull()
    expect(screen.queryByRole('menuitem', { name: 'feature/current' })).toBeNull()
  })

  it('lists other branches by name under their folder', () => {
    renderComposer(vi.fn(), {
      branch: 'feature/current',
      branches: ['feature/current', 'dev', 'agent/review', 'agent/ui', 'archive/refs/old'],
    })

    fireEvent.click(screen.getByRole('button', { name: 'Choose branch' }))

    const dialog = screen.getByRole('dialog', { name: 'Choose branch' })
    const pinned = Array.from(dialog.querySelectorAll(':scope .branch-menu__results > .menu__item'))
    expect(pinned.map((item) => item.textContent)).toEqual(['feature/current', 'dev'])

    const groups = Array.from(dialog.querySelectorAll('.branch-menu__group')).map((group) => [
      group.getAttribute('aria-label'),
      Array.from(group.querySelectorAll('.menu__item')).map((item) => item.textContent),
    ])
    expect(groups).toEqual([
      ['agent', ['review', 'ui']],
      ['archive/refs', ['old']],
    ])
    expect(screen.getByRole('menuitem', { name: 'archive/refs/old' }).title).toBe(
      'archive/refs/old',
    )
  })
})

describe('Composer draft replacement', () => {
  it('saves a picked chip as part of the draft text', async () => {
    const onDraftChange = vi.fn()
    const onResourcesChange = vi.fn()
    renderComposer(vi.fn(), {
      transport: populatedResourceTransport(),
      draftRequest: { text: '', attachments: [], resources: [], request: 1 },
      onDraftChange,
      onResourcesChange,
    })
    fireEvent.change(screen.getByPlaceholderText('Do anything'), { target: { value: '/air' } })
    fireEvent.click(await screen.findByRole('option', { name: /Airtable CLI/ }))

    expect(onDraftChange).toHaveBeenLastCalledWith(`${composerChipText('$airtable-cli', 'skill')} `)
    expect(onResourcesChange).not.toHaveBeenCalled()
  })

  it('brings skills of a draft saved before chips sat inline into its text', async () => {
    const onSend = vi.fn()
    const onDraftChange = vi.fn()
    const onResourcesChange = vi.fn()
    renderComposer(onSend, {
      draftRequest: {
        text: 'Use the docs',
        attachments: [],
        resources: [
          {
            key: 'skill:docs',
            kind: 'skill',
            id: '/skills/docs/SKILL.md',
            name: 'Docs',
            description: 'Project docs',
            scope: 'Project',
            token: '$docs',
            available: true,
          },
        ],
        request: 1,
      },
      onDraftChange,
      onResourcesChange,
    })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement

    await waitFor(() => expect(composerWireText(composer.value)).toBe('$docs Use the docs'))
    expect(onDraftChange).toHaveBeenCalledWith(composer.value)
    expect(onResourcesChange).toHaveBeenCalledWith([])
    expect((await findChip('skill')).textContent).toContain('docs')
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('$docs Use the docs', [])
  })

  it('puts a sent prompt back with its chips when it is edited again', async () => {
    renderComposer(vi.fn(), {
      draftRequest: { text: '/goal $cook ship it', undoable: true, request: 1 },
    })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement

    await waitFor(() => expect(hasComposerChips(composer.value)).toBe(true))
    expect(composerWireText(composer.value)).toBe('/goal $cook ship it')
    await findChip('command')
    expect(document.querySelectorAll('.composer-chip')).toHaveLength(2)
  })

  it('loads a previous prompt for editing and focuses it', async () => {
    renderComposer(vi.fn(), {
      draftRequest: { text: 'Rewrite this request', request: 1 },
    })

    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    await waitFor(() => expect(composer.value).toBe('Rewrite this request'))
    expect(document.activeElement).toBe(composer)
  })

  it('does not write a hydrated draft back to the parent', async () => {
    const onDraftChange = vi.fn()
    const onAttachmentsChange = vi.fn()
    const onResourcesChange = vi.fn()
    renderComposer(vi.fn(), {
      draftRequest: {
        text: 'Keep this',
        attachments: ['/work/notes.md'],
        resources: [],
        request: 1,
      },
      onDraftChange,
      onAttachmentsChange,
      onResourcesChange,
    })

    await waitFor(() =>
      expect((screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement).value).toBe(
        'Keep this',
      ),
    )
    expect(screen.getByRole('button', { name: 'Remove notes.md' })).toBeTruthy()
    expect(onDraftChange).not.toHaveBeenCalled()
    expect(onAttachmentsChange).not.toHaveBeenCalled()
    expect(onResourcesChange).not.toHaveBeenCalled()

    fireEvent.change(screen.getByPlaceholderText('Do anything'), {
      target: { value: 'Keep this, edited' },
    })
    expect(onDraftChange).toHaveBeenCalledWith('Keep this, edited')
  })

  it.each(['send', 'remove'])('clears saved media after %s from an empty draft', async (action) => {
    const onAttachmentsChange = vi.fn()
    const onSend = vi.fn()
    renderComposer(onSend, {
      draftRequest: { text: '', attachments: [], resources: [], request: 1 },
      onAttachmentsChange,
    })
    const composer = screen.getByPlaceholderText('Do anything')
    fireEvent.paste(composer, {
      clipboardData: { files: [new File(['image'], 'Screenshot.png', { type: 'image/png' })] },
    })
    await waitFor(() =>
      expect(onAttachmentsChange).toHaveBeenLastCalledWith(['/tmp/pasted-image.png']),
    )

    if (action === 'send') {
      fireEvent.change(composer, { target: { value: 'Describe this image' } })
      fireEvent.keyDown(composer, { key: 'Enter' })
      expect(onSend).toHaveBeenCalledWith('Describe this image', ['/tmp/pasted-image.png'])
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'Remove Screenshot.png' }))
    }

    expect(screen.queryByRole('button', { name: 'Open Screenshot.png' })).toBeNull()
    expect(onAttachmentsChange).toHaveBeenLastCalledWith([])
  })

  it('replaces the chips when another draft arrives', async () => {
    const view = renderComposer(vi.fn(), {
      draftRequest: {
        text: 'Use the docs',
        attachments: [],
        resources: [
          {
            key: 'skill:docs',
            kind: 'skill',
            id: '/skills/docs/SKILL.md',
            name: 'Docs',
            description: 'Project docs',
            scope: 'Project',
            token: '$docs',
            available: true,
          },
        ],
        request: 1,
      },
    })

    expect((await findChip('skill')).textContent).toContain('docs')

    view.rerenderComposer({
      draftRequest: { text: '', attachments: [], resources: [], request: 2 },
    })

    await waitFor(() => {
      expect((screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement).value).toBe('')
    })
    expect(document.querySelector('.composer-chip')).toBeNull()
  })
})

describe('Composer inline chips', () => {
  const cook = composerChipText('$cook', 'skill')
  const goal = composerChipText('/goal', 'command')

  function draftWith(value: string, caret = value.length) {
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value, selectionStart: caret } })
    composer.setSelectionRange(caret, caret)
    return composer
  }

  it('draws no overlay while the draft has no chips', async () => {
    renderComposer(vi.fn())
    draftWith('plain words only')
    await act(async () => undefined)
    expect(document.querySelector('.composer__chips')).toBeNull()
  })

  it('draws each chip over the same characters the textarea holds', async () => {
    renderComposer(vi.fn())
    const composer = draftWith(`${goal} ship it with ${cook}`)

    const overlay = await waitFor(() => {
      const node = document.querySelector('.composer__chips')
      expect(node).toBeTruthy()
      return node!
    })
    expect(overlay.getAttribute('aria-hidden')).toBe('true')
    expect(overlay.textContent).toBe(composer.value)
    const chips = overlay.querySelectorAll('.composer-chip')
    expect([...chips].map((chip) => chip.className)).toEqual([
      'composer-chip composer-chip--command',
      'composer-chip composer-chip--skill',
    ])
    expect(chips[0]!.querySelector('svg')).toBeTruthy()
  })

  it('sends a chip that touches a word as its own token', () => {
    const onSend = vi.fn()
    renderComposer(onSend)
    // The space after the pick was deleted and typing went on.
    const composer = draftWith(`use${cook}x`)

    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('use $cook x', [])
  })

  it('deletes a whole chip with Backspace after it and Delete before it', () => {
    renderComposer(vi.fn())
    const composer = draftWith(`${goal} fix ${cook}`)

    fireEvent.keyDown(composer, { key: 'Backspace' })
    expect(composerWireText(composer.value)).toBe('/goal fix ')

    composer.setSelectionRange(0, 0)
    fireEvent.keyDown(composer, { key: 'Delete' })
    expect(composer.value).toBe(' fix ')
  })

  it('steps over a chip with the arrow keys and widens a selection across it', () => {
    renderComposer(vi.fn())
    const composer = draftWith(`a ${cook} b`, 2 + cook.length)

    fireEvent.keyDown(composer, { key: 'ArrowLeft' })
    expect([composer.selectionStart, composer.selectionEnd]).toEqual([2, 2])
    fireEvent.keyDown(composer, { key: 'ArrowRight' })
    expect([composer.selectionStart, composer.selectionEnd]).toEqual([
      2 + cook.length,
      2 + cook.length,
    ])
    fireEvent.keyDown(composer, { key: 'ArrowLeft', shiftKey: true })
    expect([composer.selectionStart, composer.selectionEnd]).toEqual([2, 2 + cook.length])
  })

  it('moves a caret that lands inside a chip to its nearer edge', () => {
    renderComposer(vi.fn())
    const composer = draftWith(`a ${cook} b`)

    // React reports a selection change on the key or pointer release that made it.
    composer.focus()
    composer.setSelectionRange(4, 4)
    fireEvent.keyUp(composer)
    expect(composer.selectionStart).toBe(2)
    composer.setSelectionRange(2 + cook.length - 1, 2 + cook.length - 1)
    fireEvent.keyUp(composer)
    expect(composer.selectionStart).toBe(2 + cook.length)
  })

  it('widens a deletion that cuts into a chip to the whole chip', () => {
    renderComposer(vi.fn())
    const composer = draftWith(`a ${cook} b`)

    composer.setSelectionRange(0, 5)
    fireEvent.keyDown(composer, { key: 'Backspace' })
    expect([composer.selectionStart, composer.selectionEnd]).toEqual([0, 2 + cook.length])
  })

  it('removes the marks an edit left of a cut chip', () => {
    renderComposer(vi.fn())
    const composer = draftWith(`a ${cook} b`)

    // An edit the keys did not see, such as a drop, replaced half the chip.
    fireEvent.change(composer, { target: { value: `a Zook⁠ b`, selectionStart: 3 } })
    expect(composer.value).toBe('a Zook b')
  })

  describe('through the editor', () => {
    afterEach(() => {
      Reflect.deleteProperty(document, 'execCommand')
    })

    it('repairs a cut chip as an edit of its own, and leaves undo to bring the chip back', () => {
      renderComposer(vi.fn())
      const composer = draftWith(`${goal} a ${cook}abc`)
      const execCommand = fakeEditor(composer)
      // A word deletion took the name together with the word typed against it.
      const cut = `${goal} a ${cook.slice(0, 3)}`

      editNatively(composer, cut, 'deleteWordBackward')
      expect(composer.value).toBe(`${goal} a `)
      expect(execCommand.mock.calls).toEqual([['delete']])

      // Ctrl+Z puts the cut back; the next Ctrl+Z restores the chip.
      editNatively(composer, cut, 'historyUndo')
      expect(composer.value).toBe(cut)
      expect(execCommand).toHaveBeenCalledOnce()
    })

    it.each([
      ['Windows and Linux', false, { ctrlKey: true }],
      ['macOS', true, { altKey: true }],
    ])('deletes a chip and the space after it as one word on %s', (_, macOS, modifier) => {
      bridge.isMacOS.mockReturnValue(macOS)
      renderComposer(vi.fn())
      const composer = draftWith(`a ${cook}  `)
      const execCommand = fakeEditor(composer)

      fireEvent.keyDown(composer, { key: 'Backspace', ...modifier })
      expect(composer.value).toBe('a ')
      expect(execCommand).toHaveBeenCalledWith('delete')

      draftWith(` ${cook} b`, 0)
      fireEvent.keyDown(composer, { key: 'Delete', ...modifier })
      expect(composer.value).toBe(' b')
    })

    it('pastes over the whole of a chip the selection cuts into', () => {
      renderComposer(vi.fn())
      const composer = draftWith(`a ${cook} b`)
      const execCommand = fakeEditor(composer)

      composer.setSelectionRange(4, composer.value.length)
      fireEvent.paste(composer, { clipboardData: { files: [], getData: () => 'X' } })
      expect(composer.value).toBe('a X')
      expect(execCommand).toHaveBeenCalledWith('insertText', false, 'X')
    })
  })

  it('copies and cuts the tokens the selected chips stand for', () => {
    renderComposer(vi.fn())
    const composer = draftWith(`${goal} fix ${cook}`)
    const copied = vi.fn()

    composer.setSelectionRange(0, composer.value.length)
    fireEvent.copy(composer, { clipboardData: { setData: copied } })
    expect(copied).toHaveBeenCalledWith('text/plain', '/goal fix $cook')
    expect(composerWireText(composer.value)).toBe('/goal fix $cook')

    composer.setSelectionRange(goal.length + 1, composer.value.length)
    fireEvent.cut(composer, { clipboardData: { setData: copied } })
    expect(copied).toHaveBeenLastCalledWith('text/plain', 'fix $cook')
    expect(composerWireText(composer.value)).toBe('/goal ')
  })
})

describe('Composer picks on a provider or project switch', () => {
  const cook = composerChipText('$cook', 'skill')
  const docs = composerChipText('@docs', 'mcp')
  const compact = composerChipText('/compact', 'command')
  const draft = `${compact} ${cook} use ${docs} now`

  function typeDraft() {
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: draft } })
    return composer
  }

  it.each([
    ['provider', { provider: 'claude-code' }],
    ['project', { projectPath: '/work/other' }],
  ] as const)('drops skill and server chips when the new chat changes %s', (_, change) => {
    const onDraftChange = vi.fn()
    const view = renderComposer(vi.fn(), { onDraftChange })
    const composer = typeDraft()

    view.rerenderComposer(change)

    expect(composer.value).toBe(`${compact} use now`)
    expect(onDraftChange).toHaveBeenLastCalledWith(`${compact} use now`)
  })

  it('leaves the text to the draft that comes with the switch', () => {
    const onDraftChange = vi.fn()
    const view = renderComposer(vi.fn(), { onDraftChange })
    const composer = typeDraft()
    onDraftChange.mockClear()

    // Another chat opens, with its own provider and project.
    view.rerenderComposer({ provider: 'claude-code', projectPath: '/work/other', threadId: 't2' })
    expect(composer.value).toBe(draft)
    // A draft handed to the new chat of another project.
    view.rerenderComposer({ threadId: undefined })
    view.rerenderComposer({
      projectPath: '/work/third',
      draftRequest: { text: draft, request: 1 },
    })
    expect(composer.value).toBe(draft)
    expect(onDraftChange).not.toHaveBeenCalled()
  })

  it('keeps picks when the new chat gets its first project', () => {
    const view = renderComposer(vi.fn(), { projectPath: undefined })
    const composer = typeDraft()

    view.rerenderComposer({ projectPath: '/work/harness' })
    expect(composer.value).toBe(draft)
  })
})

describe('Composer transcript warm-up', () => {
  it('starts loading the transcript from pointer and keyboard intent', () => {
    renderComposer(vi.fn())
    const composer = screen.getByPlaceholderText('Do anything')

    expect(preloadThread).not.toHaveBeenCalled()
    fireEvent.pointerEnter(composer)
    fireEvent.focus(composer)

    expect(preloadThread).toHaveBeenCalledTimes(2)
  })
})

describe('Composer focus requests', () => {
  afterEach(cleanup)

  it('does not take focus back from another field when it is enabled again', () => {
    const outside = document.createElement('input')
    document.body.append(outside)
    try {
      const view = renderComposer(vi.fn(), { focusRequest: 1 })
      const prompt = screen.getByPlaceholderText('Do anything')
      expect(document.activeElement).toBe(prompt)

      view.rerenderComposer({ disabled: true })
      outside.focus()
      view.rerenderComposer({ disabled: false })

      expect(document.activeElement).toBe(outside)
    } finally {
      outside.remove()
    }
  })

  it('applies a focus request that arrived while disabled once it is enabled', () => {
    const view = renderComposer(vi.fn(), { focusRequest: 0, disabled: true })
    view.rerenderComposer({ focusRequest: 1 })
    expect(document.activeElement).toBe(document.body)

    view.rerenderComposer({ disabled: false })

    expect(document.activeElement).toBe(screen.getByPlaceholderText('Do anything'))
  })
})

describe('Composer prompt recall', () => {
  function recallSetup(overrides: Partial<Parameters<typeof Composer>[0]> = {}) {
    const onDraftChange = vi.fn()
    const onRecallLastPrompt = vi.fn(() => 'Earlier prompt' as string | undefined)
    const view = renderComposer(vi.fn(), { onDraftChange, onRecallLastPrompt, ...overrides })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    // The owner answers a recall the way it answers the Edit action: a draft request.
    const answerRecall = (request: number) =>
      view.rerenderComposer({ draftRequest: { text: 'Earlier prompt', undoable: true, request } })
    return { view, composer, onDraftChange, onRecallLastPrompt, answerRecall }
  }

  it('asks for the last prompt on Arrow Up and empties the composer again on Escape', () => {
    const { composer, onDraftChange, onRecallLastPrompt, answerRecall } = recallSetup()

    expect(fireEvent.keyDown(composer, { key: 'ArrowUp' })).toBe(false)
    expect(onRecallLastPrompt).toHaveBeenCalledOnce()
    answerRecall(1)
    expect(composer.value).toBe('Earlier prompt')

    expect(fireEvent.keyDown(composer, { key: 'Escape' })).toBe(false)
    expect(composer.value).toBe('')
    expect(onDraftChange).toHaveBeenLastCalledWith('')
  })

  it('leaves Arrow Up to the caret when the composer is not empty or a modifier is held', () => {
    const { composer, onRecallLastPrompt } = recallSetup()

    for (const modifier of ['shiftKey', 'altKey', 'ctrlKey', 'metaKey'] as const) {
      expect(fireEvent.keyDown(composer, { key: 'ArrowUp', [modifier]: true })).toBe(true)
    }
    fireEvent.change(composer, { target: { value: 'my draft' } })
    expect(fireEvent.keyDown(composer, { key: 'ArrowUp' })).toBe(true)
    expect(onRecallLastPrompt).not.toHaveBeenCalled()
    expect(composer.value).toBe('my draft')
  })

  it('lets Arrow Up move on when the chat has no prompt to bring back', () => {
    const onRecallLastPrompt = vi.fn(() => undefined)
    const { composer } = recallSetup({ onRecallLastPrompt })
    expect(fireEvent.keyDown(composer, { key: 'ArrowUp' })).toBe(true)
    expect(onRecallLastPrompt).toHaveBeenCalledOnce()
    expect(composer.value).toBe('')
  })

  it('cancels a recalled prompt with Escape before Escape interrupts the running turn', () => {
    const onInterrupt = vi.fn()
    const { composer, answerRecall } = recallSetup({ running: true, onInterrupt })

    fireEvent.keyDown(composer, { key: 'ArrowUp' })
    answerRecall(1)
    fireEvent.keyDown(composer, { key: 'Escape' })
    expect(composer.value).toBe('')
    expect(onInterrupt).not.toHaveBeenCalled()

    fireEvent.keyDown(composer, { key: 'Escape' })
    expect(onInterrupt).toHaveBeenCalledOnce()
  })

  it('keeps text on Escape once the recalled prompt was sent or replaced', () => {
    const onSend = vi.fn()
    const { composer, answerRecall, view } = recallSetup({ onSend })

    fireEvent.keyDown(composer, { key: 'ArrowUp' })
    answerRecall(1)
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith('Earlier prompt', [])
    fireEvent.change(composer, { target: { value: 'a new thought' } })
    fireEvent.keyDown(composer, { key: 'Escape' })
    expect(composer.value).toBe('a new thought')

    fireEvent.change(composer, { target: { value: '' } })
    fireEvent.keyDown(composer, { key: 'ArrowUp' })
    // Another chat's draft arrives before the recall is answered.
    view.rerenderComposer({ draftRequest: { text: 'other chat draft', request: 2 } })
    fireEvent.keyDown(composer, { key: 'Escape' })
    expect(composer.value).toBe('other chat draft')
  })
})

function deferred() {
  let resolve!: (value: unknown) => void
  const promise = new Promise<unknown>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function renderComposer(
  onSend: (text: string, attachments: string[]) => void,
  overrides: Partial<Parameters<typeof Composer>[0]> = {},
  Component: typeof Composer = Composer,
  container?: HTMLElement,
) {
  let currentOverrides = overrides
  const transport = overrides.transport ?? createResourceTransport()
  const composer = () => (
    <Component
      transport={transport}
      provider="codex"
      projects={[{ path: '/work/harness', name: 'TasteCode' }]}
      projectPath="/work/harness"
      projectName="TasteCode"
      branch="main"
      branches={['main']}
      models={[]}
      modelsLoaded
      modelId={undefined}
      effort={undefined}
      serviceTier={undefined}
      approval="ask"
      autoReviewSupported={false}
      attachmentsSupported
      voiceAvailable={false}
      disabled={false}
      sendAvailability="ready"
      running={false}
      newSession
      isolate={false}
      designMode={false}
      focusRequest={0}
      queuedTurns={[]}
      canSteerQueue={false}
      onModelChange={vi.fn()}
      onEffortChange={vi.fn()}
      onServiceTierChange={vi.fn()}
      onApprovalChange={vi.fn()}
      onIsolateChange={vi.fn()}
      onDesignModeChange={vi.fn()}
      onTranscribeVoice={vi.fn()}
      onCancelVoice={vi.fn()}
      onProjectChange={vi.fn()}
      onBranchChange={vi.fn()}
      onProjectRequired={vi.fn()}
      onAddProject={vi.fn()}
      onSetupProvider={vi.fn()}
      onSend={onSend}
      onSteer={vi.fn()}
      onInterrupt={vi.fn()}
      onDeleteQueuedTurn={vi.fn(async () => true)}
      onMoveQueuedTurn={vi.fn()}
      onSteerQueuedTurn={vi.fn()}
      {...currentOverrides}
    />
  )
  const view = render(composer(), container ? { container } : undefined)
  return Object.assign(view, {
    rerenderComposer(next: Partial<Parameters<typeof Composer>[0]>) {
      currentOverrides = { ...currentOverrides, ...next }
      view.rerender(composer())
    },
  })
}

describe('browser annotation drafts', () => {
  const comment = () => ({
    id: newBrowserCommentId(),
    comment: 'Make this smaller',
    title: 'Coffee shop',
    url: 'http://127.0.0.1:6445/',
    selector: 'h1',
    text: 'Coffee',
    image: '/images/123-pasted-image.png',
  })

  it('sends the screenshot only while its chip remains in the draft', () => {
    const onSend = vi.fn()
    const kept = comment()
    const removed = { ...comment(), image: '/images/removed.png' }
    rememberBrowserComment(kept)
    rememberBrowserComment(removed)
    const view = renderComposer(onSend, {
      draftRequest: { text: browserCommentChipText(kept), attachments: [], request: 1 },
    })
    expect(view.container.querySelector('.composer__attachments')).toBeNull()
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith(browserCommentBlock(kept), [kept.image])
  })

  it('keeps comment chips when the provider or project changes', () => {
    const onSend = vi.fn()
    const first = comment()
    const second = { ...comment(), image: '/images/456-pasted-image.png' }
    rememberBrowserComment(first)
    rememberBrowserComment(second)
    const view = renderComposer(onSend, {
      provider: 'codex',
      projectPath: '/one',
      draftRequest: {
        text: `${browserCommentChipText(first)}\n${browserCommentChipText(second)}`,
        attachments: [],
        request: 1,
      },
    })
    view.rerenderComposer({ provider: 'claude-code' })
    view.rerenderComposer({ projectPath: '/two' })
    const area = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
    expect(composerChips(area.value)).toHaveLength(2)
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith(
      `${browserCommentBlock(first)}\n\n${browserCommentBlock(second)}`,
      [first.image, second.image],
    )
  })

  it('copies and cuts a comment as its words, not its page details', () => {
    const saved = { ...comment(), comment: 'Make this smaller\nand tighter' }
    rememberBrowserComment(saved)
    renderComposer(vi.fn(), {
      draftRequest: { text: `Note ${browserCommentChipText(saved)}`, attachments: [], request: 1 },
    })
    const area = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
    area.setSelectionRange(0, area.value.length)
    const setData = vi.fn()
    fireEvent.copy(area, { clipboardData: { setData } })
    expect(setData).toHaveBeenLastCalledWith('text/plain', 'Note Make this smaller\nand tighter')
    fireEvent.cut(area, { clipboardData: { setData } })
    expect(setData).toHaveBeenLastCalledWith('text/plain', 'Note Make this smaller\nand tighter')
    expect(area.value).toBe('')
  })

  it('brings a sent comment back with its screenshot, leaving other attachments alone', () => {
    const onSend = vi.fn()
    const sent = comment()
    const block = browserCommentBlock(sent)
    const view = renderComposer(onSend, {
      draftRequest: { text: block, undoable: true, commentImages: [sent.image], request: 1 },
    })
    expect(view.container.querySelector('.composer__attachments')).toBeNull()
    const area = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
    expect(composerChips(area.value)).toHaveLength(1)
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith(block, [sent.image])
  })

  it('leaves typed tokens alone when editing a queued prompt', async () => {
    renderComposer(vi.fn(), {
      queuedTurns: [{ id: 'q1', text: '$cook this', attachments: [], createdAt: 1 }],
    })
    fireEvent.click(screen.getByRole('button', { name: 'Edit $cook this' }))
    const area = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
    await waitFor(() => expect(area.value).toBe('$cook this'))
  })

  it('reads queued comments once while typing in an open menu', async () => {
    // Distinct comments so each queued row has its own labels.
    const pins = Array.from({ length: 20 }, (_, index) => ({
      ...comment(),
      comment: `Make item ${index} smaller`,
      image: `/images/${index}-pasted-image.png`,
    }))
    const queuedTurns = pins.map((pin, index) => ({
      id: `q${index}`,
      text: `Look at ${browserCommentBlock(pin)}`,
      attachments: index % 2 === 0 ? [pin.image] : [],
      createdAt: index,
    }))
    const view = renderComposer(vi.fn(), {
      queuedTurns,
      transport: populatedResourceTransport(),
    })
    const area = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
    fireEvent.change(area, { target: { value: '$', selectionStart: 1 } })
    await screen.findByRole('option', { name: /Airtable CLI/ })

    const parse = vi.spyOn(JSON, 'parse')
    for (const query of ['$a', '$ai', '$air', '$ai', '$a', '$', '$o', '$of', '$off', '$o']) {
      fireEvent.change(area, { target: { value: query, selectionStart: query.length } })
    }
    // Each comment block decodes its fields as JSON strings; layout parses objects.
    const fieldDecodes = parse.mock.calls.filter(([value]) => value.startsWith('"'))
    parse.mockRestore()
    expect(fieldDecodes).toHaveLength(0)

    expect(screen.getByRole('button', { name: `Edit Look at ${pins[3]!.comment}` })).toBeTruthy()
    expect(
      screen.getByRole('button', { name: `Remove Look at ${pins[19]!.comment} from queue` }),
    ).toBeTruthy()
    expect(screen.getAllByTitle(`Look at ${pins[0]!.comment}`)).toHaveLength(1)

    // An edited queued prompt arrives as a new entry and reads its new text.
    const edited = { ...queuedTurns[3]!, text: `Rather ${browserCommentBlock(pins[5]!)}` }
    view.rerenderComposer({
      queuedTurns: queuedTurns.map((turn, index) => (index === 3 ? edited : turn)),
    })
    expect(screen.getByRole('button', { name: `Edit Rather ${pins[5]!.comment}` })).toBeTruthy()
    expect(screen.queryByRole('button', { name: `Edit Look at ${pins[3]!.comment}` })).toBeNull()
  })

  it('brings a queued comment back as a chip with its screenshot', async () => {
    const onSend = vi.fn()
    const saved = comment()
    renderComposer(onSend, {
      queuedTurns: [
        { id: 'q1', text: browserCommentBlock(saved), attachments: [saved.image], createdAt: 1 },
      ],
    })
    fireEvent.click(screen.getByRole('button', { name: `Edit ${saved.comment}` }))
    const area = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' })
    await waitFor(() => expect(composerChips(area.value)).toHaveLength(1))
    expect(area.value).not.toContain('[Browser comment]')
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(onSend.mock.calls[0]?.[1]).toEqual([saved.image])
  })

  it('keeps the comment sendable when switching to a provider without images', () => {
    const onSend = vi.fn()
    const saved = comment()
    rememberBrowserComment(saved)
    renderComposer(onSend, {
      attachmentsSupported: false,
      draftRequest: { text: browserCommentChipText(saved), attachments: [], request: 1 },
    })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith(browserCommentBlock(saved, false), [])
  })

  it('restores rejected annotations as chips without separate image thumbnails', () => {
    const onSend = vi.fn()
    const saved = comment()
    const view = renderComposer(onSend, {
      draftRequest: { text: browserCommentBlock(saved), attachments: [saved.image], request: 1 },
    })
    const area = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement
    expect(area.value).not.toContain('[Browser comment]')
    expect(view.container.querySelector('.composer__attachments')).toBeNull()
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(onSend).toHaveBeenCalledWith(browserCommentBlock(saved), [saved.image])
  })
})

const setNativeValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!

/** An edit the browser made itself, reported with its input type as Chromium does. */
function editNatively(area: HTMLTextAreaElement, value: string, inputType: string) {
  setNativeValue.call(area, value)
  area.setSelectionRange(value.length, value.length)
  area.dispatchEvent(new InputEvent('input', { bubbles: true, inputType }))
}

/**
 * Stands in for the browser's editing commands, which happy-dom lacks: `delete`
 * and `insertText` replace the textarea's selection and report an input event.
 */
function fakeEditor(area: HTMLTextAreaElement) {
  const execCommand = vi.fn((command: string, _showUi?: boolean, text = '') => {
    if (command !== 'delete' && command !== 'insertText') return false
    const start = area.selectionStart
    const end = area.selectionEnd
    const from = command === 'delete' && start === end ? Math.max(0, start - 1) : start
    const inserted = command === 'insertText' ? text : ''
    setNativeValue.call(area, area.value.slice(0, from) + inserted + area.value.slice(end))
    area.setSelectionRange(from + inserted.length, from + inserted.length)
    area.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: command === 'delete' ? 'deleteContentBackward' : 'insertText',
        data: command === 'insertText' ? text : null,
      }),
    )
    return true
  })
  Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
  return execCommand
}

/** The overlay is lazy, so its chips arrive a tick after the pick. */
async function findChip(kind: 'skill' | 'mcp' | 'command'): Promise<Element> {
  return waitFor(() => {
    const chip = document.querySelector(`.composer__chips .composer-chip--${kind}`)
    expect(chip).toBeTruthy()
    return chip!
  })
}

function queueRect(top: number, height = 22): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    left: 0,
    right: 400,
    bottom: top + height,
    width: 400,
    height,
    toJSON: () => ({}),
  } as DOMRect
}

function createResourceTransport(
  request: (method: string, params: unknown) => Promise<unknown> = async (method) => {
    if (method === 'skills.list') {
      return {
        capabilities: { inventory: true, configure: true, install: true },
        skills: [],
        errors: [],
      }
    }
    if (method === 'mcp.list') {
      return {
        capabilities: {
          inventory: true,
          add: true,
          update: true,
          remove: true,
          reload: true,
          startOAuth: true,
          cancelOAuth: true,
        },
        servers: [],
      }
    }
    if (method === 'commands.list') return { commands: [], loading: false }
    throw new Error(`Unexpected request: ${method}`)
  },
): Transport {
  return {
    state: 'open',
    request: vi.fn(request),
    on: vi.fn(() => () => undefined),
    onState: vi.fn(() => () => undefined),
  } as unknown as Transport
}

function populatedResourceTransport(): Transport {
  return createResourceTransport(async (method) => {
    if (method === 'skills.list') {
      return {
        capabilities: { inventory: true, configure: true, install: true },
        skills: [
          {
            id: '/skills/airtable-cli/SKILL.md',
            name: 'airtable-cli',
            displayName: 'Airtable CLI',
            description: 'Inspect Airtable bases, schemas, and records',
            source: { type: 'folder', path: '/skills/airtable-cli/SKILL.md' },
            scope: 'project',
            enabled: true,
            dependencyErrors: [],
          },
        ],
        errors: [],
      }
    }
    if (method === 'mcp.list') {
      return {
        capabilities: {
          inventory: true,
          add: true,
          update: true,
          remove: true,
          reload: true,
          startOAuth: true,
          cancelOAuth: true,
        },
        servers: [
          {
            id: 'officialDocs',
            displayName: 'Official Docs',
            description: 'Search official product documentation',
            scope: 'project',
            enabled: true,
            auth: { status: 'not_required' },
            startup: { state: 'ready' },
            tools: [],
            resources: [],
            resourceTemplates: [],
          },
        ],
      }
    }
    if (method === 'commands.list') return { commands: [], loading: false }
    throw new Error(`Unexpected request: ${method}`)
  })
}

/** Claude-shaped commands as the server lists them after the adapter filters built-ins. */
function commandResourceTransport(): Transport {
  return createResourceTransport(async (method) => {
    if (method === 'skills.list') {
      return {
        capabilities: { inventory: false, configure: false, install: false },
        skills: [],
        errors: [],
      }
    }
    if (method === 'commands.list') {
      return {
        commands: [
          {
            name: 'code-review',
            description: 'Review the current diff',
            argumentHint: '[low|high] [<pr#>]',
          },
          { name: 'context', description: 'Show current context usage' },
          {
            name: 'compact',
            description: 'Free up context by summarizing the conversation so far',
            argumentHint: '<optional custom summarization instructions>',
          },
          { name: 'feedback', description: 'Send feedback to the provider' },
        ],
        loading: false,
      }
    }
    throw new Error(`Unexpected request: ${method}`)
  })
}

describe('Composer error dismissal', () => {
  it('hides a setup error without changing the draft or allowing a blocked send', () => {
    const onSend = vi.fn()
    const view = renderComposer(onSend, {
      sendAvailability: 'setup-required',
      providerSignInRequired: true,
    })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: 'Keep my draft' } })
    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss error: Sign in to use this provider.' }),
    )
    expect(screen.queryByText('Sign in to use this provider.')).toBeNull()
    view.rerenderComposer({ onSetupProvider: vi.fn() })
    expect(screen.queryByText('Sign in to use this provider.')).toBeNull()
    expect(composer.value).toBe('Keep my draft')
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    view.rerenderComposer({ sendAvailability: 'ready' })
    view.rerenderComposer({ sendAvailability: 'setup-required' })
    expect(screen.getByText('Sign in to use this provider.')).toBeTruthy()
  })
})

describe('Composer Enter while Send is loading', () => {
  it.each(['ready', 'loading'] as const)(
    'sends only the files present at Enter when %s',
    async (availability) => {
      let finish!: (picked: { path: string; name: string }) => void
      bridge.savePastedFile.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve
        }),
      )
      vi.stubGlobal('harness', {
        droppedFilePath: (file: File) =>
          file.name === 'pending.txt' ? undefined : '/work/' + file.name,
      })
      const send = vi.fn()
      const view = renderComposer(send, { sendAvailability: availability })
      const area = screen.getByPlaceholderText('Do anything')
      const drop = (name: string) =>
        fireEvent.drop(area, {
          dataTransfer: { types: ['Files'], files: [new File(['notes'], name)] },
        })
      fireEvent.change(area, { target: { value: 'First' } })
      drop('before.txt')
      fireEvent.paste(area, { clipboardData: { files: [new File(['notes'], 'pending.txt')] } })
      expect(bridge.savePastedFile).toHaveBeenCalledOnce()
      fireEvent.keyDown(area, { key: 'Enter' })
      drop('later.txt')
      view.rerenderComposer({ sendAvailability: 'ready' })
      expect(send).not.toHaveBeenCalled()
      await act(async () => finish({ path: '/saved/pending.txt', name: 'pending.txt' }))
      expect(send.mock.calls).toEqual([['First', ['/work/before.txt', '/saved/pending.txt']]])
      fireEvent.keyDown(area, { key: 'Enter' })
      expect(send.mock.calls[1]).toEqual(['', ['/work/later.txt']])
    },
  )

  it.each([{ projectPath: '/another/project' }, { threadId: 'another-chat' }])(
    'cancels a pending Enter even after returning from %j',
    async (destination) => {
      const send = vi.fn()
      let finish!: (file: { path: string; name: string }) => void
      bridge.savePastedFile.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve
        }),
      )
      const original = { projectPath: '/work/harness', threadId: 'original-chat' }
      const view = renderComposer(send, original)
      const area = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
      fireEvent.change(area, { target: { value: 'Original draft' } })
      fireEvent.paste(area, { clipboardData: { files: [new File(['notes'], 'pending.txt')] } })
      fireEvent.keyDown(area, { key: 'Enter' })
      view.rerenderComposer(destination)
      view.rerenderComposer(original)
      await act(async () => finish({ path: '/saved/pending.txt', name: 'pending.txt' }))
      expect(send).not.toHaveBeenCalled()
      expect(area.value).toBe('Original draft')
      fireEvent.keyDown(area, { key: 'Enter' })
      expect(send.mock.calls).toEqual([['Original draft', ['/saved/pending.txt']]])
    },
  )

  it('sends a held Enter when New chat gets its first project before Send is ready', () => {
    const send = vi.fn()
    const view = renderComposer(send, { sendAvailability: 'loading', projectPath: undefined })
    const area = screen.getByPlaceholderText('Do anything')
    fireEvent.change(area, { target: { value: 'hello' } })
    fireEvent.keyDown(area, { key: 'Enter' })
    view.rerenderComposer({ projectPath: '/work/project' })
    view.rerenderComposer({ sendAvailability: 'ready' })
    expect(send.mock.calls).toEqual([['hello', []]])
  })

  it('cancels a held Enter when its first project comes with another chat', () => {
    const send = vi.fn()
    const view = renderComposer(send, { sendAvailability: 'loading', projectPath: undefined })
    const area = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.change(area, { target: { value: 'hello' } })
    fireEvent.keyDown(area, { key: 'Enter' })
    view.rerenderComposer({ projectPath: '/work/project', threadId: 'another-chat' })
    view.rerenderComposer({ sendAvailability: 'ready' })
    expect(send).not.toHaveBeenCalled()
    expect(area.value).toBe('hello')
  })

  it('keeps a later file for the next Enter while readiness is pending', () => {
    const send = vi.fn()
    const view = renderComposer(send, { sendAvailability: 'loading' })
    vi.stubGlobal('harness', { droppedFilePath: () => '/work/later.txt' })
    const area = screen.getByPlaceholderText('Do anything')
    fireEvent.change(area, { target: { value: 'First' } })
    fireEvent.keyDown(area, { key: 'Enter' })
    fireEvent.drop(area, {
      dataTransfer: { types: ['Files'], files: [new File(['notes'], 'later.txt')] },
    })
    view.rerenderComposer({ sendAvailability: 'ready' })
    expect(send.mock.calls).toEqual([['First', []]])
    fireEvent.keyDown(area, { key: 'Enter' })
    expect(send.mock.calls[1]).toEqual(['', ['/work/later.txt']])
  })

  it.each([
    { availability: 'ready', saving: true },
    { availability: 'loading', saving: true },
    { availability: 'loading', saving: false },
  ] as const)(
    'drops a pending Enter once the words change, even when undone (%j)',
    async ({ availability, saving }) => {
      let finish: ((picked: { path: string; name: string }) => void) | undefined
      const send = vi.fn()
      const view = renderComposer(send, { sendAvailability: availability })
      const area = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
      fireEvent.change(area, { target: { value: 'A' } })
      if (saving) {
        bridge.savePastedFile.mockReturnValueOnce(
          new Promise((resolve) => {
            finish = resolve
          }),
        )
        fireEvent.paste(area, { clipboardData: { files: [new File(['notes'], 'pending.txt')] } })
      }
      fireEvent.keyDown(area, { key: 'Enter' })
      fireEvent.change(area, { target: { value: 'B' } })
      fireEvent.change(area, { target: { value: 'A' } })
      view.rerenderComposer({ sendAvailability: 'ready' })
      if (saving)
        await act(async () => finish?.({ path: '/saved/pending.txt', name: 'pending.txt' }))
      expect(send).not.toHaveBeenCalled()
      expect(area.value).toBe('A')
      fireEvent.keyDown(area, { key: 'Enter' })
      expect(send.mock.calls).toEqual([['A', saving ? ['/saved/pending.txt'] : []]])
    },
  )

  it('sends the words once Send is ready', () => {
    const onSend = vi.fn()
    const view = renderComposer(onSend, { sendAvailability: 'loading' })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: 'Ship it' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(onSend).not.toHaveBeenCalled()
    expect(composer.value).toBe('Ship it')

    view.rerenderComposer({ sendAvailability: 'ready' })
    expect(onSend).toHaveBeenCalledTimes(1)
    expect(onSend).toHaveBeenCalledWith('Ship it', [])
    expect(composer.value).toBe('')
  })

  it('does not send after the words changed or the check asked for setup', () => {
    const onSend = vi.fn()
    const view = renderComposer(onSend, { sendAvailability: 'loading' })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: 'First' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    fireEvent.change(composer, { target: { value: 'First, then more' } })
    view.rerenderComposer({ sendAvailability: 'ready' })
    expect(onSend).not.toHaveBeenCalled()

    view.rerenderComposer({ sendAvailability: 'loading' })
    fireEvent.keyDown(composer, { key: 'Enter' })
    view.rerenderComposer({ sendAvailability: 'setup-required' })
    view.rerenderComposer({ sendAvailability: 'ready' })
    expect(onSend).not.toHaveBeenCalled()
    expect(composer.value).toBe('First, then more')
  })

  it('does not carry an Enter over to another chat', () => {
    const onSend = vi.fn()
    const view = renderComposer(onSend, { sendAvailability: 'loading', threadId: 'thread-a' })
    const composer = screen.getByPlaceholderText('Do anything') as HTMLTextAreaElement
    fireEvent.change(composer, { target: { value: 'Same words' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    view.rerenderComposer({ threadId: 'thread-b' })
    view.rerenderComposer({ sendAvailability: 'ready' })
    expect(onSend).not.toHaveBeenCalled()
  })
})

// Last in the file: it swaps in a fresh module registry, so later imports would see it too.
describe('Composer chip drawing for a draft that brings chips', () => {
  it('draws the chips once their module is there, without a Suspense hold', async () => {
    vi.resetModules()
    // Evaluated up front, so the wait below measures the composer, not the transform.
    await import('./ComposerChipOverlay.js')
    const { Composer: FreshComposer } = await import('./Composer.js')
    const cook = composerChipText('$cook', 'skill')
    renderComposer(vi.fn(), { draftRequest: { text: `${cook} go`, request: 1 } }, FreshComposer)

    // Outside act, as in the app: Suspense would commit its empty fallback
    // first and React would then hold the reveal back for about 300 ms.
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }
    const previous = actEnvironment.IS_REACT_ACT_ENVIRONMENT
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = false
    try {
      await new Promise((resolve) => setTimeout(resolve, 60))
    } finally {
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = previous
    }
    expect(document.querySelector('.composer__chips')).not.toBeNull()
  })
})
