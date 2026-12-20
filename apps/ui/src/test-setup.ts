import { afterAll } from 'vitest'
import { stopDemos } from './chat/demo'

// Importing the chat store outside the desktop app starts the demo, whose timers would
// otherwise fire after a short test file has ended and its environment is torn down
// ("window is not defined" in a later file's run).
afterAll(() => stopDemos())
