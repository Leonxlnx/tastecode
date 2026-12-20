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
  pictures of the toolbox demo pages (`tools/*.png`, `tools/*.svg`), the photographs, stills, fonts
  and credits pages of the finished example pages (`assets/exemplars/*/`), the sample photographs of
  the move demos (`assets/moves/demo/img/`), the Three.js pieces' sample posters and stills
  (`assets/three/*/`), and their credits files. Pages and scripts in those folders still ship. The
  bundled skill holds no photograph or sample picture; its only pictures are the SVG worked examples
  its sub-skills draw in code (`subskills/*/example/`).
- `patch` lists the upstream files that the files in this folder replace, each with the sha256 of the
  upstream file it was written against (taste-skill v2.6.0, the release on `main` at 7de35f0ae3,
  since 2026-12-18):
  - `SKILL.md`: the upstream text plus a section, "In Syntax: no picture library". It says that
    `photos.mjs` deals no library frame and runs no live search, that the user's files are what
    `style.mjs --image`, `look.mjs --assets` and `ground.mjs --src` take, that a section without the
    user's picture is built type-led or around the product's UI or keeps a named client slot, that
    sample media a kit file points to or loads from the web (the scene demos, the toolbox lab's
    previews) is never content, that the finished example pages ship without their pictures and
    fonts, and that a product render or Three.js piece gets posters and stills made for its page. The
    front matter's Stop hook gets one more place to look for `gate.mjs`,
    `$CLAUDE_PLUGIN_ROOT/skills/design-taste-frontend/` (Syntax's plugin layout; upstream only looks
    in `skills/taste-skill/`), so the finish gate is found whether or not `CLAUDE_SKILL_DIR` is set
    and before any personal copy under `$HOME`. Nothing else in the hook changes.
  - `references/kit.md`: v2.6 moved the 2.5 kit workflow here, with the three sentences the v2.5.4
    patch changed in `SKILL.md`: step 5's photographs and credits line, house rule 6's stand-ins and
    the "photographs" row of the reading table now point to the user's own files instead of
    `photos.mjs`.
  - `references/photos.md`: the upstream reference without the library, the live search and the
    `photos.mjs` commands ("Live search" and "Pick and fetch" are gone; "On the page" keeps their
    rules for named projects, repeated subjects and one light a page; "Where to find a photograph",
    "Show them", "Credits and words" and "Never" are reworded for the user's own files). The picture
    ladder and the rules for placing, showing and crediting pictures are kept.
  - `scripts/photos.mjs`: a stub. Run as a command, it prints where pictures come from and exits 1.
    `start.mjs` imports it for `leadsFor` (whether the library holds a frame that may open a page of a
    trade); the stub answers 0, so the plan deals the hero from those that need no photograph.
    `gate.mjs` and other scripts only name it in messages.

When a pin moves, `sync.js` refuses to build while any patched upstream file differs from its
recorded sha256. Compare the new upstream file with the patch here, carry the patch over, then run
`node scripts/sync.js --update` to record the new hashes.

This README is not bundled.
