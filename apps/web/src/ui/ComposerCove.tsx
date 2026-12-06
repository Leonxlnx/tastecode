import { memo } from 'react'

/**
 * The prompt card's paint as Sable's "cove" (Sable: src/features/composer/
 * Cove.tsx and composer.css): one pane of glass whose bottom-right corner is
 * carved by a concave arc, and in that cove the send key rests, an object of
 * its own. The card stays a plain rectangle that everything measures and lays
 * out in; these layers paint it and are all static:
 * - the shade under the pane, off the cove's quarter;
 * - the frost, the blur of what is behind the pane, cut to the outline by a
 *   mask (a clip-path does not cut a backdrop blur inside a rounded sheet);
 * - the glass, the frosted fill, clipped to the outline;
 * - the rim, one even hairline along the straight edges and along the cove.
 * It has no props, so it never renders again.
 */
export const ComposerCove = memo(function ComposerCove() {
  return (
    <span className="composer__cove" aria-hidden>
      <i className="composer__cove-shade" />
      <i className="composer__cove-frost" />
      <i className="composer__cove-glass" />
      <i className="composer__cove-rim composer__cove-rim--edge" />
      <i className="composer__cove-rim composer__cove-rim--cove" />
    </span>
  )
})
