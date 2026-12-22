import { describe, expect, it } from 'vitest'
import { leadOf } from './lead'

describe("what an agent's words call the steps that follow", () => {
  const names: [string, string][] = [
    ['Now let me run the tests.', 'Run the tests'],
    ['Let me look at `sidebar.ts` first:', 'Look at sidebar.ts first'],
    ["Good. I'll fix the width in sidebar.ts.", 'Fix the width in sidebar.ts'],
    ["I'm going to start by reading the routes", 'Reading the routes'],
    ['The width is read on every frame. Let me move that to one place.', 'Move that to one place'],
    ['Found it: now let me run the tests.', 'Run the tests'],
    [
      "Both share one timing.\n\nNext I'll move the drag and drop over.",
      'Move the drag and drop over',
    ],
    ['Running the tests now.', 'Running the tests'],
    ["I'm checking the routes.", 'Checking the routes'],
    ['Now the tests.', 'The tests'],
    ['Next: the footer and the search field.', 'The footer and the search field'],
    ['Jetzt prüfe ich die Tests.', 'Jetzt prüfe ich die Tests'],
    ['Lass mich kurz die Tests ausführen.', 'Die Tests ausführen'],
    [
      'Let me read how the column measures its width, because the first paint uses the old one.',
      'Read how the column measures its width',
    ],
  ]
  for (const [text, name] of names)
    it(`${JSON.stringify(text)} is ${JSON.stringify(name)}`, () => expect(leadOf(text)).toBe(name))

  it('gives none to a text that says what is so, asks, or says too little', () => {
    for (const text of [
      'The tests pass.',
      'Now the tests pass.',
      'Running the tests showed two failures.',
      'Looking at the routes, I see two handlers.',
      'Found it: the width is read on every frame.',
      'Nothing in the log explains it.',
      'Missing a semicolon there.',
      'Rows are done.',
      'Should I also run the tests?',
      'Let me know when you are ready.',
      "I'll not touch the footer.",
      'Let me fix that.',
      "I'll do it.",
      'Done.',
      '',
      `Let me ${'go through the whole of it once more and '.repeat(4)}`,
    ])
      expect(leadOf(text), text).toBe('')
  })
})
