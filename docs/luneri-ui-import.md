# Importing the designer's interface (luneri-dev)

The interface on `dev` is the designer's app ("Yolren"), imported from branch `luneri-dev`,
commit `14aa60ec5` ("Yolren: a fast desktop app for coding agents"). It runs on TasteCode's
backend through a bridge under `apps/ui/src/engine/`. His files are kept as close to his
originals as possible so his later pushes apply as a diff.

## Path mapping

| His path (`luneri-dev`)           | Here                              | Package name                      |
| --------------------------------- | --------------------------------- | --------------------------------- |
| `apps/web/**`                     | `apps/ui/**`                      | `@harness/ui` (was `@yolren/web`) |
| `packages/contracts/**`           | `packages/host-contracts/**`      | `@yolren/contracts` (unchanged)   |
| `packages/mac-glass/**`           | `packages/mac-glass/**`           | `@yolren/mac-glass` (unchanged)   |
| `apps/desktop/src/host/**`        | `apps/desktop/src/host/**`        | part of `@harness/desktop`        |
| `apps/desktop/native/sim-input.m` | `apps/desktop/native/sim-input.m` | part of `@harness/desktop`        |
| `CLAUDE.md` (his UI rulebook)     | `apps/ui/DESIGN.md`               |                                   |
| `tsconfig.base.json`              | `tsconfig.luneri.json`            |                                   |

## Files of his that differ here

| File                                    | Change                                                                      | Why                                                                              |
| --------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `apps/ui/package.json`                  | name `@harness/ui`, version `0.0.0`, `test` script, `vitest` dev dependency | workspace naming and dev's test runner                                           |
| `apps/ui/tsconfig.json`                 | `extends` points at `../../tsconfig.luneri.json`                            | dev's root `tsconfig.base.json` is NodeNext + composite and would break his code |
| `packages/host-contracts/tsconfig.json` | same `extends` change                                                       | same reason                                                                      |
| `packages/mac-glass/package.json`       | `"os": ["darwin"]`                                                          | marks the addon macOS-only                                                       |

New files next to his: `apps/ui/CLAUDE.md`, `apps/desktop/tsconfig.host.json` (type-checks
`src/host` with his options; `@harness/desktop`'s `typecheck` runs it after `tsc -b`, and
`apps/desktop/tsconfig.json` excludes `src/host`).

## Not imported

His root `package.json`, `README.md`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`,
`.prettierrc.json`, `.prettierignore`, `.oxlintrc.json`, `.npmrc`, `.gitignore`,
`.gitattributes`, `tools/dev.js`, `apps/desktop/src/main`, `apps/desktop/src/preload`,
`apps/desktop/scripts`, `apps/desktop/electron-builder.yml`, `apps/desktop/package.json` and
`apps/desktop/tsconfig.json`. His prettier settings equal dev's. His oxlint config enables no
extra rules, so the root `.oxlintrc.json` turns dev's `anti-slop` rules off for the imported
paths instead of rewriting his code.

## Applying a later push

Fetch his branch, then from the repository root, with `<old>` the last imported commit
(`14aa60ec5` at first) and `<new>` his new tip:

```
git fetch origin luneri-dev
git diff <old> <new> --relative=apps/web/ | git apply -3 --directory=apps/ui/
git diff <old> <new> --relative=packages/contracts/ | git apply -3 --directory=packages/host-contracts/
git diff <old> <new> --relative=packages/mac-glass/ | git apply -3 --directory=packages/mac-glass/
git diff <old> <new> --relative=apps/desktop/src/host/ | git apply -3 --directory=apps/desktop/src/host/
git diff <old> <new> --relative=apps/desktop/native/ | git apply -3 --directory=apps/desktop/native/
git show <new>:CLAUDE.md > apps/ui/DESIGN.md
git show <new>:tsconfig.base.json > tsconfig.luneri.json
```

His root `CLAUDE.md` is copied whole to `apps/ui/DESIGN.md`; `apps/ui/CLAUDE.md` is ours and
is not overwritten. Changes to files listed under "Not imported" are
reviewed by hand. Dependency changes in his `package.json` files are merged into ours and
followed by `pnpm install` with pnpm 11.8.0. Then update the commit in this file.
