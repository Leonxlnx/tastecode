/** Fills in the forms of Settings (Form.tsx) in the tests, the way a person does. */
import { act } from 'react'

const seen = (one: Element) => !one.closest('[inert]')

/** A field by its label: the one over it, or its own. */
export function fieldIn<T extends HTMLElement = HTMLInputElement>(
  within: Element,
  label: string,
): T {
  const found = [...within.querySelectorAll<HTMLElement>('input, textarea')].find((one) => {
    const over = [...within.querySelectorAll('label')].find((label) => label.htmlFor === one.id)
    const named = one.getAttribute('aria-label') ?? (over ? over.textContent : null)
    return seen(one) && named?.startsWith(label)
  })
  if (!found) throw new Error(`No field "${label}"`)
  return found as T
}

export const typeInto = (input: HTMLElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

/** The button that says what is chosen: "Device: Laptop". */
export function choiceIn(within: Element, label: string): HTMLButtonElement {
  const found = [
    ...within.querySelectorAll<HTMLButtonElement>(`button[aria-label^="${label}: "]`),
  ].find((one) => seen(one) && one.closest('form'))
  if (!found) throw new Error(`No choice "${label}"`)
  return found
}
export const chosenIn = (within: Element, label: string) =>
  choiceIn(within, label)
    .getAttribute('aria-label')!
    .slice(label.length + 2)

/** Opens a choice's menu and takes the one that begins like this. */
export async function pickIn(within: Element, label: string, option: string) {
  await act(async () => choiceIn(within, label).click())
  const found = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((one) =>
    one.textContent?.startsWith(option),
  )
  if (!found) throw new Error(`No "${option}" to choose for "${label}"`)
  await act(async () => found.click())
}

/** Takes one of the few that stand beside each other. */
export const takeIn = (within: Element, option: string) =>
  act(async () => {
    const found = [...within.querySelectorAll<HTMLElement>('form [role="radio"]')].find(
      (one) => seen(one) && one.textContent === option,
    )
    if (!found) throw new Error(`No "${option}" to choose`)
    found.click()
  })

export const pressKey = (at: Element, key: string, more: KeyboardEventInit = {}) =>
  act(async () => {
    at.dispatchEvent(
      new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more }),
    )
  })
