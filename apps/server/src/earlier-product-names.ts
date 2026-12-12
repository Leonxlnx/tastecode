import { PRODUCT_NAME } from '@harness/contracts'

/**
 * Names the product had before PRODUCT_NAME. Prompts and notices stored in chats and in the
 * providers' own histories were written with the name of their day, and code that recognises
 * them when a chat is read back accepts each of these too. Never remove one: old chats keep
 * their text for good.
 */
export const EARLIER_PRODUCT_NAMES: readonly string[] = ['TasteCode']

/**
 * One text in the wording of every name: the current name first, then the earlier ones,
 * without repeats (while the current name is still an earlier one, there is one text).
 */
export function inEveryProductName(text: (name: string) => string): readonly string[] {
  return [...new Set([PRODUCT_NAME, ...EARLIER_PRODUCT_NAMES].map(text))]
}

/** The text of `texts` that `value` starts with, if any. */
export function startingText(value: string, texts: readonly string[]): string | undefined {
  return texts.find((text) => value.startsWith(text))
}
