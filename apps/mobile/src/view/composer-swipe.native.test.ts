/// <reference types="node" />
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'

test.runIf(process.platform === 'darwin')(
  'the composer accepts a downward drag or flick and ignores short, reversed and sideways gestures',
  () => {
    const source = readFileSync(
      path.resolve('modules', 'tastecode-ui', 'ios', 'Composer.swift'),
      'utf8',
    )
    const checks = `
      func swipe(_ dx: CGFloat, _ dy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) {
        print(ComposerSwipe.dismisses(translation: CGPoint(x: dx, y: dy), velocity: CGPoint(x: vx, y: vy)))
      }
      swipe(5, 60, 0, 0)
      swipe(1, 16, 10, 650)
      swipe(0, 16, 0, 20)
      swipe(0, 50, 0, -180)
      swipe(70, 50, 0, 650)
      swipe(0, -50, 0, 0)
    `
    const result = execFileSync('xcrun', ['swift', '-'], {
      input: source + checks,
      encoding: 'utf8',
    })
    expect(result.trim().split('\n')).toEqual(['true', 'true', 'false', 'false', 'false', 'false'])
  },
  30000,
)
