// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { promptCommands } from './prompts'

it('makes a command of each saved prompt, two of one name told apart', () => {
  const list = [
    { id: '1', name: ' Review the diff! ', text: 'One' },
    { id: '2', name: 'review the diff', text: 'x'.repeat(300) },
    { id: '3', name: '???', text: 'Three' },
  ]
  const commands = promptCommands(list)
  expect(commands.map((one) => one.name)).toEqual([
    'Review-the-diff',
    'review-the-diff-2',
    'prompt',
  ])
  expect(commands[0]).toMatchObject({ own: true, text: 'One', description: 'One' })
  expect(commands[1]?.text).toHaveLength(300)
  expect(commands[1]?.description).toHaveLength(241)
})
