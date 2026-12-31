# Third-party notices

This file records direct runtime dependencies and incorporated generated material. It is a
maintainer inventory, not a replacement for the full license texts that must accompany a
distributed build.

## Direct runtime dependencies

The table below is generated from `licenses/direct-runtime-dependencies.json` and checked by
`pnpm licenses:verify`. Every shipped transitive dependency is also inspected by that command.

<!-- BEGIN DIRECT RUNTIME DEPENDENCIES -->
<!-- prettier-ignore -->
| npm package | Use | Reviewed license | Source |
| --- | --- | --- | --- |
| `@anthropic-ai/claude-agent-sdk` | Claude Code adapter runtime | LicenseRef-Anthropic-Commercial-Terms | [source](https://github.com/anthropics/claude-agent-sdk-typescript) |
| `@codemirror/autocomplete` | Code editor completion | MIT | [source](https://code.haverbeke.berlin/codemirror/autocomplete) |
| `@codemirror/commands` | Code editor commands | MIT | [source](https://code.haverbeke.berlin/codemirror/commands) |
| `@codemirror/language` | Code editor language support | MIT | [source](https://code.haverbeke.berlin/codemirror/language) |
| `@codemirror/language-data` | Code editor language registry | MIT | [source](https://github.com/codemirror/language-data) |
| `@codemirror/search` | Code editor search | MIT | [source](https://code.haverbeke.berlin/codemirror/search) |
| `@codemirror/state` | Code editor state | MIT | [source](https://code.haverbeke.berlin/codemirror/state) |
| `@codemirror/view` | Code editor view | MIT | [source](https://code.haverbeke.berlin/codemirror/view) |
| `@fontsource-variable/geist` | Geist variable font | OFL-1.1 | [source](https://github.com/fontsource/font-files) |
| `@fontsource-variable/geist-mono` | Geist Mono variable font | OFL-1.1 | [source](https://github.com/fontsource/font-files) |
| `@fontsource-variable/inter` | Inter variable font | OFL-1.1 | [source](https://github.com/fontsource/font-files) |
| `@fontsource-variable/mona-sans` | Mona Sans variable font | OFL-1.1 | [source](https://github.com/fontsource/font-files) |
| `@lezer/highlight` | Code editor syntax highlighting | MIT | [source](https://code.haverbeke.berlin/lezer/highlight) |
| `@napi-rs/keyring` | OS credential-store integration | MIT | [source](https://github.com/Brooooooklyn/keyring-node) |
| `@opencode-ai/sdk` | OpenCode adapter client | MIT | [source](https://github.com/anomalyco/opencode) |
| `@tabler/icons-react` | Interface icons | MIT | [source](https://github.com/tabler/tabler-icons) |
| `@xterm/addon-fit` | Terminal sizing | MIT | [source](https://github.com/xtermjs/xterm.js) |
| `@xterm/addon-unicode11` | Width of emoji in the terminal | MIT | [source](https://github.com/xtermjs/xterm.js) |
| `@xterm/addon-webgl` | Terminal WebGL renderer | MIT | [source](https://github.com/xtermjs/xterm.js) |
| `@xterm/xterm` | Terminal UI | MIT | [source](https://github.com/xtermjs/xterm.js) |
| `electron` | Desktop runtime | MIT | [source](https://github.com/electron/electron) |
| `electron-updater` | Desktop update client | MIT | [source](https://github.com/electron-userland/electron-builder) |
| `katex` | Formulas in replies | MIT | [source](https://github.com/KaTeX/KaTeX) |
| `mermaid` | Diagrams in replies | MIT | [source](https://github.com/mermaid-js/mermaid) |
| `node-pty` | Pseudoterminal integration | MIT | [source](https://github.com/microsoft/node-pty) |
| `qrcode-generator` | Phone pairing code | MIT | [source](https://github.com/kazuhikoarase/qrcode-generator) |
| `react` | Renderer UI | MIT | [source](https://github.com/facebook/react) |
| `react-dom` | Renderer DOM integration | MIT | [source](https://github.com/facebook/react) |
| `semver` | Desktop release version ordering | ISC | [source](https://github.com/npm/node-semver) |
| `ws` | WebSocket runtime | MIT | [source](https://github.com/websockets/ws) |
| `zod` | Runtime schema validation | MIT | [source](https://github.com/colinhacks/zod) |

<!-- END DIRECT RUNTIME DEPENDENCIES -->

## Incorporated material

| Project       | Use                                                                                               | License                                 | Source                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------- |
| Codex         | Generated app-server protocol types                                                               | Apache-2.0                              | [openai/codex](https://github.com/openai/codex)                                 |
| Thinking Orbs | Adapted activity-indicator source                                                                 | [MIT](./licenses/thinking-orbs-MIT.txt) | [Jakubantalik/thinking-orbs](https://github.com/Jakubantalik/thinking-orbs)     |
| cinetic       | Default Agent Skills `cinetic` and `cinetic-studio`, unmodified                                   | [MIT](./licenses/cinetic-MIT.txt)       | [Leonxlnx/cinetic](https://github.com/Leonxlnx/cinetic)                         |
| svgl          | Brand mark files inside the default skill `cinetic`, and in the app (`apps/ui/src/assets/brands`) | [MIT](./licenses/svgl-MIT.txt)          | [pheralb/svgl](https://github.com/pheralb/svgl)                                 |
| LobeHub icons | Brand mark files in the app (`apps/ui/src/assets/brands`)                                         | [MIT](./licenses/lobe-icons-MIT.txt)    | [lobehub/lobe-icons](https://github.com/lobehub/lobe-icons)                     |
| ACP registry  | Agents' mark files in the app (`apps/ui/src/assets/brands`)                                       | Apache-2.0                              | [agentclientprotocol/registry](https://github.com/agentclientprotocol/registry) |
| taste-skill   | Default Agent Skill `design-taste-frontend`, with a local patch                                   | [MIT](./licenses/taste-skill-MIT.txt)   | [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill)                 |
| taste-skill   | Design app-screen library, rules, `app.css` and `charts.js`                                       | [MIT](./licenses/taste-skill-MIT.txt)   | [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill) v2.5            |
| cook          | Default Agent Skill `cook`, shipped unmodified                                                    | [MIT](./licenses/cook-MIT.txt)          | [Leonxlnx/cook](https://github.com/Leonxlnx/cook)                               |
| earshot       | Default Agent Skill `earshot`, shipped unmodified                                                 | [MIT](./licenses/earshot-MIT.txt)       | [Leonxlnx/earshot](https://github.com/Leonxlnx/earshot)                         |

The marks of companies and projects in `apps/ui/src/assets/brands` are their owners' trademarks. The
app shows one only to say whose agent, editor, service or connection a row is; `NOTES.md` beside them
records whose each is, where it was taken from and what was changed.

The default Agent Skills are pinned to exact commits in `packages/default-skills/skills.json`
and ship as real files in the app's `resources/default-skills` folder, each with its own
`LICENSE`.

`cinetic` (v3.0.0) ships 61 files with 51 third-party brand marks in `kit/public/logos/`, which
its `<Brand>` component draws to name a product a film works with. Each mark is its owner's
trademark. The files come from SVG Logos and Simple Icons (CC0-1.0), svgl (MIT), Wikimedia Commons
(public domain) and, for five marks, the brand's own press files; `CREDITS.md` and `logos.json`
beside them record the source, licence and owner of every file. `cinetic-studio`, the second skill
of cinetic v3, ships no picture, font, sound or film: its text, four HTML tools and Python scripts.

`design-taste-frontend` (taste-skill v2.6) ships without its picture library. Its photographs,
the sample photographs of its demos and hero templates, its demo icon sets, its objects kit's sample
posters and sample product specs, the sample film of its video part's demo, the sample pictures of
its toolbox demo pages, the photographs, stills and fonts of its finished example pages, the sample
photographs of its move demos, its Three.js pieces' sample posters and stills, and the credits files
that list them are not in the installer, and Syntax never downloads them. Four of its files are
replaced by Syntax's own copies, which point the skill at the user's own pictures: `SKILL.md`,
`references/kit.md`, `references/photos.md` and `scripts/photos.mjs`. The copies and the reasons
for them are in `packages/default-skills/patches/design-taste-frontend`. The installer holds no
photograph or sample picture from the skill; the only pictures it ships are the small SVG worked
examples its sub-skills draw in code and check against (`subskills/*/example/`). It ships five
fonts under the SIL Open Font License 1.1, each with its `OFL.txt` beside it (`assets/fonts/`:
Familjen Grotesk, Figtree, Instrument Sans, Public Sans; `assets/poster/anybody/`: Anybody), and
three.js r170 (MIT, `assets/three/vendor/`, with its `LICENSE`).

The release gate requires a complete top-level Apache-2.0 `LICENSE`, a clean production install,
and a license or notice file for every package in the resolved production graph. It emits only
metadata; it never copies license bodies. The reviewed license files themselves must be bundled
with each Windows and macOS distribution. When an npm package omits that file, the exact reviewed
fallback and its upstream source are recorded in `licenses/direct-runtime-dependencies.json`.
