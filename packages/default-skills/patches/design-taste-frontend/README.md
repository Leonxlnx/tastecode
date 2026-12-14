# Local patch: design-taste-frontend (taste-skill)

TasteCode ships taste-skill without its picture library. Leon decided on 2026-11-05 that the
bundled skill gives no default images: no stock photographs and no sample pictures, nothing
template-like. Pictures come from the brief and the user's own files, or from the Asset phase of
TasteCode's Design mode.

Two parts in `packages/default-skills/skills.json` do this:

- `omit` lists the files that are never bundled: the upstream photo library, the sample photographs
  of the demos and hero templates, the demo icon sets, the objects kit's sample posters
  (`assets/objects/*/fallback*.png`) and sample product specs (`product-render/specs/`), the sample
  film and poster of the video part's demo (`assets/motion/parts/video-inview/`), the sample
  pictures of the toolbox demo pages (`tools/*.png`, `tools/*.svg`), and their credits files. Pages
  and scripts in those folders still ship. The bundled skill holds no photograph or sample picture;
  its only pictures are the SVG worked examples its sub-skills draw in code (`subskills/*/example/`).
- `patch` lists the upstream files that the files in this folder replace, each with the sha256 of the
  upstream file it was written against (v2.5.4 since 2026-12-14):
  - `SKILL.md`: the upstream text plus a section, "In Syntax: no picture library". It says that
    `photos.mjs` deals no library frame and runs no live search, that a section without the user's
    picture gets a drawn stand-in (`assets/craft/pairs/photo-stand-in.html`) or a client slot, that
    sample media a kit file points to or loads from the web (the scene demos, the toolbox lab's
    previews) is never content, and that a product render is built from a spec for the client's own
    product with posters made for that page. House rule 6 takes a stand-in photograph only from the
    user's own files; step 5's credits line and the "Pictures and stand-ins" row of the reading
    table point to the user's own files instead of `photos.mjs`. The front matter's Stop hook gets
    one more place to look for `gate.mjs`, `$CLAUDE_PLUGIN_ROOT/skills/design-taste-frontend/`
    (Syntax's plugin layout; upstream only looks in `skills/taste-skill/`), so the finish gate is
    found whether or not `CLAUDE_SKILL_DIR` is set and before any personal copy under `$HOME`.
    Nothing else in the hook changes.
  - `references/photos.md`: the upstream reference without the library, the live search on
    Wikimedia Commons and the `photos.mjs` commands ("Live search" and "Pick and fetch" are gone;
    "Where to find a photograph", "Show them", "Credits and words" and "Never" are reworded for the
    user's own files). The picture ladder, the drawn stand-in and the rules for placing, showing and
    crediting pictures are kept.
  - `scripts/photos.mjs`: a stub. It prints where pictures come from and exits 1. No other upstream
    script runs it (`start.mjs` and `gate.mjs` only name it in messages).

When a pin moves, `sync.js` refuses to build while any patched upstream file differs from its
recorded sha256. Compare the new upstream file with the patch here, carry the patch over, then run
`node scripts/sync.js --update` to record the new hashes.

This README is not bundled.
