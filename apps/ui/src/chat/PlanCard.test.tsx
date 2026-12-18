// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import type { ChatInfo } from '@yolren/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({ sendMessage: vi.fn(), setChatSetup: vi.fn() }))
vi.mock('./store', () => store)
vi.mock('./Markdown', () => ({ Markdown: ({ text }: { text: string }) => <div>{text}</div> }))

const { PlanCard } = await import('./PlanCard')
const { PLAN_WORDS } = await import('./plan')

const SETUP = { agent: 'claude-code', model: 'opus', effort: 'high', mode: 'auto' as const }
const info = (plan?: boolean) =>
  ({ setup: { ...SETUP, ...(plan ? { plan } : {}) } }) as unknown as ChatInfo

async function draw(props: Partial<Parameters<typeof PlanCard>[0]> = {}) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  // The page the card sits in, with its chat box, as NewDesign draws them.
  const page = document.createElement('div')
  page.className = 'yl-page'
  const field = document.createElement('div')
  field.className = 'yl-chat__field'
  field.tabIndex = 0
  const column = document.createElement('div')
  page.append(column, field)
  document.body.append(page)
  const root = createRoot(column)
  await act(async () =>
    root.render(
      <PlanCard
        chat="chat-1"
        item={{ id: 'p1', kind: 'text', text: '# Plan\n\n1. Do it', plan: 'native' }}
        info={info(true)}
        ready
        {...props}
      />,
    ),
  )
  const button = (name: string) =>
    [...page.querySelectorAll('button')].find((one) => one.textContent === name)
  return { page, field, button, root }
}

afterEach(() => {
  document.body.replaceChildren()
  vi.clearAllMocks()
})

describe('the plan card', () => {
  it('shows the plan, and Build it and Revise on the one to build', async () => {
    const { page, button } = await draw()
    expect(page.querySelector('[aria-label="Plan"]')?.textContent).toContain('1. Do it')
    expect(page.textContent).toContain(PLAN_WORDS.ask)
    expect(button(PLAN_WORDS.build)).toBeDefined()
    expect(button(PLAN_WORDS.revise)).toBeDefined()
  })

  it('leaves plan mode and tells the agent to go ahead on Build it', async () => {
    const { button } = await draw()
    await act(async () => button(PLAN_WORDS.build)!.click())
    expect(store.setChatSetup).toHaveBeenCalledWith('chat-1', { plan: false })
    expect(store.sendMessage).toHaveBeenCalledWith('chat-1', [{ text: PLAN_WORDS.buildMessage }], {
      ...SETUP,
      plan: false,
    })
  })

  it('keeps plan mode on and puts you in the chat box on Revise', async () => {
    const { button, field } = await draw({ info: info(false) })
    await act(async () => button(PLAN_WORDS.revise)!.click())
    expect(store.setChatSetup).toHaveBeenCalledWith('chat-1', { plan: true })
    expect(store.sendMessage).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(field)
  })

  it('offers nothing on an older plan, and says when a plan is a plain one', async () => {
    const older = await draw({ ready: false })
    expect(older.button(PLAN_WORDS.build)).toBeUndefined()
    document.body.replaceChildren()
    const plain = await draw({
      item: { id: 'p2', kind: 'text', text: 'Steps', plan: 'plain' },
    })
    expect(plain.page.textContent).toContain(PLAN_WORDS.plain)
  })
})
