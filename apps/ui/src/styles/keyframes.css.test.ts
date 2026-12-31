import { expect, it } from 'vitest'
import { styleFiles } from '../features/themes/css-tokens.test-support'

// All sheets are one page's: of two animations with one name the later one plays for both.
it('gives every animation a name of its own', () => {
  const names = styleFiles().flatMap(({ css }) =>
    [...css.matchAll(/@keyframes\s+([\w-]+)/g)].map((one) => one[1]),
  )
  expect(names.length).toBeGreaterThan(50)
  expect(names.filter((name, at) => names.indexOf(name) !== at)).toEqual([])
})
