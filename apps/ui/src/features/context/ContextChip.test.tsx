// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContextChip, fullness } from './ContextChip'

afterEach(cleanup)

describe('how full a chat’s context is', () => {
  it('says nothing while there is room, or while the agent gave no numbers', () => {
    expect(fullness(undefined)).toBeNull()
    expect(fullness({ used: 10, max: 0 })).toBeNull()
    expect(fullness({ used: 138_000, max: 200_000 })).toBeNull()
    expect(fullness({ used: 140_000, max: 200_000 })).toBe(70)
    expect(fullness({ used: 210_000, max: 200_000 })).toBe(100)
    const { container } = render(
      <ContextChip context={{ used: 20_000, max: 200_000 }} onInfo={() => {}} />,
    )
    expect(container.innerHTML).toBe('')
  })

  it('opens Chat info, where the numbers are', () => {
    const onInfo = vi.fn()
    render(<ContextChip context={{ used: 164_000, max: 200_000 }} onInfo={onInfo} />)
    fireEvent.click(screen.getByRole('button', { name: 'Context: 82% full' }))
    expect(onInfo).toHaveBeenCalledOnce()
  })
})
