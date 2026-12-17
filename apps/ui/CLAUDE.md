# apps/ui: the designer's interface

This folder is the designer's interface, imported from branch `luneri-dev` commit
`14aa60ec5` (his `apps/web`), with his yolren push `551b32f` (dark mode) on top. It is TasteCode's only visible interface on `dev`.

- Keep his files as close to his originals as possible, so his later pushes can be applied
  as a diff (see `docs/luneri-ui-import.md`). Do not reformat, rename or reorganize them.
- Read the relevant part of `DESIGN.md` (his rulebook, byte-identical copy of his root
  `CLAUDE.md`) before changing any interface file. Taste calls stay with the owner and the
  designer.
- TasteCode-specific code (the bridge to the server, providers and persistence) goes under
  `src/engine/`, not into his files. Touch one of his files only when it is unavoidable, keep
  the change small, and list it in `docs/luneri-ui-import.md`.
- Lint overrides for this folder live in the root `.oxlintrc.json`; its TypeScript options
  come from the root `tsconfig.luneri.json` (his `tsconfig.base.json`).
