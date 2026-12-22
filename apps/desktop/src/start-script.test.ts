import { expect, it } from 'vitest'
import { electronEnvironment } from '../scripts/start.js'

it('starts Electron as an app even from a shell that runs Electron as Node', () => {
  const shell = { ELECTRON_RUN_AS_NODE: '1', HARNESS_DEV_SERVER: 'http://127.0.0.1:5184' }
  expect(electronEnvironment(shell)).toEqual({ HARNESS_DEV_SERVER: 'http://127.0.0.1:5184' })
  // Windows compares names without their case.
  expect(electronEnvironment({ Electron_Run_As_Node: '1', PATH: 'x' })).toEqual({ PATH: 'x' })
})
