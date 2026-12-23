import { describe, expect, it } from 'vitest'
import {
  hearAgentDialogs,
  MOST_DIALOG_TEXT,
  MOST_DIALOGS,
  takeAgentDialogs,
} from './agent-browser-dialogs.js'

describe('the boxes of a page an agent has', () => {
  const page = () => {
    let hear: (info: unknown) => void = () => {}
    const guest = {
      on: (name: string, listener: (info: unknown) => void) => {
        if (name === '-run-dialog') hear = listener
      },
    }
    hearAgentDialogs(guest)
    return {
      guest,
      box: (dialogType: string, messageText: unknown) => hear({ dialogType, messageText }),
    }
  }

  it('are told once, in the order they came', () => {
    const { guest, box } = page()
    box('alert', 'Saved')
    box('confirm', 'Delete 3 rows?')
    expect(takeAgentDialogs(guest)).toEqual([
      { kind: 'alert', text: 'Saved' },
      { kind: 'confirm', text: 'Delete 3 rows?' },
    ])
    expect(takeAgentDialogs(guest)).toEqual([])
  })

  it('are few and short, whatever the page does', () => {
    const { guest, box } = page()
    for (let n = 0; n < 50; n += 1) box('alert', `${n} ${'x'.repeat(5_000)}`)
    box('beforeunload', 'Leave?')
    const told = takeAgentDialogs(guest)
    expect(told).toHaveLength(MOST_DIALOGS)
    expect(told[0]!.text.startsWith('45 ')).toBe(true)
    expect(told[0]!.text).toHaveLength(MOST_DIALOG_TEXT)
  })
})
