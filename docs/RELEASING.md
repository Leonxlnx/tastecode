# Desktop releases and in-app updates

Packages use public releases in `Leonxlnx/tastecode`. End users do not need a GitHub
account or token. Only published releases are discoverable; drafts remain invisible.
A source merge or tag alone is not an app update.

The app checks after 15 seconds, hourly while open, and soon after the computer wakes. It
downloads a newer compatible version in the background, shows an in-app notice, and offers
**Update** in the sidebar and under **Settings → About**. Users can defer the restart; a prepared
update also installs on normal quit. A ready download is retained until installation, and
an interrupted download continues where it stopped. From beta 7, the app reads the GitHub
release list. Beta 7 through 0.1.1 choose the newest publication, including prereleases,
regardless of the GitHub "Latest" badge. The next desktop build selects the highest semantic
version instead and finds it through the release feed. A release published as a pre-release
reaches every install like any other; only drafts stay hidden. Downgrades remain disabled. A missing matching installer or SHA-256 digest is an
error; the app does not silently fall back to an older release.

## The product's name

`product.json` at the repository root holds the visible name: `name` is what text says
("Syntax"), `osName` what the operating system shows ("Syntax": window titles, the tray, the
installer, its shortcuts and uninstall entry, the macOS app). Up to 0.5.1 the product was
TasteCode ("Taste Code" for the operating system). The server, the desktop shell, the adapters,
the design agent and the interface read it as `PRODUCT_NAME` / `PRODUCT_OS_NAME` from
`@harness/contracts/product`. Files that cannot import it carry a mirror:
`node tools/scripts/product-name.js --write` rewrites them, and `--check` (part of `pnpm test`)
fails when one differs.

The identity installed copies rely on does not follow the name: the app id
`dev.tastecode.desktop` (also the Windows AppUserModelId and the macOS bundle id), the Windows
installer GUID (pinned in `apps/desktop/package.json` to the value every earlier installer
derived from that app id; another GUID installs a second copy), the Windows exe file name
`Taste Code.exe` (`win.executableName`: an in-app update keeps the shortcuts, renaming them to
the new name, and the taskbar pin only while the exe it installs already exists at the old path;
it also names a fresh install's folder), the data folders (`%APPDATA%\TasteCode`,
`~/.tastecode`), the release repository and the `TasteCode-<version>-…` installer names that
installed copies look up. Never rename the repository or the installer assets: every installed
copy up to 0.5.1 would stop finding updates. Prompts stored in chats keep the wording of their
day; `apps/server/src/earlier-product-names.ts` lists the earlier names their matchers still
accept. `node tools/scripts/check-product-name.js` (also part of `pnpm test`) lists every place
that still writes the earlier name and fails on one that `tools/scripts/product-name-allowlist.json`
does not explain: `identity` stays for good, `kept` waits for a decision named in its reason, and
`pending` fails once product.json names something new, until that text reads the new name.

## How installs find a release

The app reads the public release feed, which lists the ten newest tags, and spends a GitHub
API request only on a tag newer than the installed version. A pushed tag without a published
release is harmless. More than ten new tags after the newest release push installs onto the
slower full release list, which spends API quota, so avoid bursts of non-release tags.

## Checklist for Tuesday 2026-12-15 (the release after 0.5.1)

The first release with the new interface (`apps/ui`), cut from `dev`; the latest public
release before it is v0.5.1. Installed 0.5.1 apps update themselves, so it reaches users' real
data within hours. Written 2026-12-10 from `dev` `1036fae8d`, brought up to date 2026-12-12
from `dev` `05ef2bb2f`, when the launch moved from Monday to Tuesday, and checked again on
the morning of 2026-12-12 against `dev` `7dde4e57a` after the night run (rename, computer use,
the agent's own browser session, Claude API errors). A step marked **to
confirm** could not be checked from the repository; settle it by Sunday 2026-12-13 evening,
when everything is to be ready.

Who: **Leon** (owner) builds Windows, runs the installed-upgrade test on Windows, edits the
notes and gives the go. **Karol** builds, signs and notarizes both Mac DMGs and tests them; he
also makes the Android and iOS app. **Luneri** is the designer: his interface `apps/ui` is the
only interface on `dev`. Dark mode is dropped from this release.

### Gates (times Europe/Berlin)

The hours below are the ones planned for Monday, moved to the new days; each is **to
confirm**.

| When                 | Gate                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| Saturday 2026-12-12  | Last features of the night run land on `dev`. After it only fixes, Luneri's visual changes, the rename. |
| Sunday 2026-12-13    | RC: Windows on Leon's machine (by him or an agent there: **to confirm**), macOS from Karol, one commit. |
| Sunday evening       | Everything ready: notes, version, release source, candidate approved.                                   |
| Tuesday 16:00        | Final candidate built from the approved commit.                                                         |
| Tuesday by 18:00     | Leon's go, after the checks under "Before publishing".                                                  |
| Tuesday 20:00        | Publish.                                                                                                |
| Every merge to `dev` | Hosted CI green on Windows and macOS, packaged Windows flows pass, no real data touched except copies.  |

### Before the candidates (by Sunday 2026-12-13 evening)

1. **Choose the version** (Leon). It must be higher than 0.5.1; the coordinator chose 0.6.0.
   Only `apps/desktop/package.json` `version` carries it (About, the updater, crash reports
   and feedback read `app.getVersion()`); the PR `chore(release): 0.6.0` changes it. A bump
   on `dev` publishes nothing and no installed app sees it until a release is published.
2. **Decide where the release is built from** (Leon). **To confirm.** The plan says "cut from
   `dev`", but the tools only accept `main`: `verify-release-input.js` requires
   `EVENT_REF=refs/heads/main`, `upload-draft-release.js` refuses unless `main`'s tip is the
   approved commit, and the **Release artifact proof** workflow runs only on `main`. `main` is
   at 0.5.1 plus one hotfix (`dd8f42649`); `dev` is about 2,200 commits ahead, and `nightly`
   stopped at the November 8 promotion. Either promote `dev` → `nightly` → `main` by the
   branch model in `AGENTS.md` (two merge-commit PRs) and build from `main`, or change the
   three checks first. The steps below assume the promotion.
3. **The name.** The rename to "Syntax" is PR #2836, in `dev` since 2026-12-12: `product.json`
   names Syntax and `node tools/scripts/product-name.js --write` has run; the app id, installer
   GUID, data folders, release repository and `TasteCode-<version>-…` asset names stay (see "The product's name").
   If any of those changed, 0.5.1 could not find or install the update.
4. **Release notes**: the draft is `docs/release-notes/next.md`; Leon edits it.
5. **Feedback inbox key** in the build environment (see "Feedback inbox key"); without it the
   build hides feedback.

### Build a candidate (RC1, RC2 and the final)

1. Pin the commit. In a clean checkout of it, set `APPROVED_SHA` and `EVENT_SHA` to its full
   SHA and `EVENT_REF=refs/heads/main`, then `node tools/scripts/verify-release-input.js`.
2. Gates: `pnpm install --frozen-lockfile`, then `pnpm licenses:verify`, `pnpm lint`,
   `pnpm typecheck`, `pnpm test`, `pnpm build`.
3. **Windows (Leon)**: `pnpm --filter @harness/desktop dist:release --win --x64 --publish never`.
   Plain `dist` and `dist:dir` build the dev edition, which offers every provider but Pi; only
   `dist:release` gives the release edition (Claude Code, Codex, Grok, Cursor). The installer
   stays unsigned, as in 0.5.1 (**to confirm** that this is still Leon's choice; signing it now
   changes what Windows shows, not whether 0.5.1 accepts it, **to confirm** against
   electron-updater's publisher check). Then `node tools/scripts/release-checksums.js release
windows` and `node tools/scripts/stage-release-assets.js release <staged-dir> windows`.
4. **macOS (Karol)**: both DMGs as in "Both Mac builds on one Apple Silicon Mac", from the same
   commit (signing identity and Apple team unchanged from 0.5.1: **to confirm** with Karol).
5. **Linux**: not built by these steps. `apps/desktop/package.json` has no Linux target, and
   neither CI nor the proof workflow builds Linux. Luneri and Karol test Linux themselves;
   whether Linux ships Tuesday, and how (#2451 AppImage, no auto-update), is **to confirm**.
6. Combine the staged directories and run `node tools/scripts/verify-release-assets.js
<combined-dir>`.

### Before publishing (final candidate, Tuesday 16:00 to 18:00)

1. **Installed 0.5.1 → new build, Windows (Leon)**, on a machine or Windows user that is not
   his daily data: install the public `TasteCode-0.5.1-win-x64.exe`, make or copy chats into it,
   then update to the candidate (the real updater once the draft is published, or the
   installer over it before). Check:
   - every project and chat is in the sidebar, old chats open with their whole history;
   - accounts are signed in and their limits show;
   - a new chat starts on the saved defaults and a hidden model stays hidden;
   - one short real turn each with Claude Code, Codex, Grok and Cursor (QA had no real Claude Code
     or Codex turn in the new interface by 2026-12-10);
   - Settings › Agents › Computer use is off after the update (Windows; it is new and off by
     default), and a page the agent opens in the Browser is not signed in where the user is;
   - quit leaves no Syntax process (`Taste Code.exe` on Windows); the app starts again;
   - **Settings > About > Check for updates** answers "up to date".
2. **macOS (Karol)**: the same on an installed 0.5.1 for arm64, and a start of the Intel app
   (0.5.1's report did not say whether the Intel app was started).
3. Create one draft for the version, align it as in step 6 of "Prepare, build, then publish",
   upload Windows with `upload-draft-release.js` and the DMGs as in "Both Mac builds", then
   `pnpm release:check-updates --draft v<version>` with `GH_TOKEN` set: both client generations
   must report `ok`.
4. Paste the edited notes, fill in the commit SHA and the three SHA-256 values.
5. Leon's go.

### Publish (Tuesday 20:00)

1. Publish the draft as a normal release (`prerelease=false`, `make_latest=true`).
2. `pnpm release:check-updates` without a token: both generations `ok`; all three downloads
   answer.
3. An installed 0.5.1 finds the update through **Check for updates** (Leon on Windows, Karol
   on a Mac).
4. Update `docs/dashboard.html` (release, date, SHA) and add a "<version> published" section
   here with sizes and digests, as for 0.5.1.

### If the release is bad

- **Before most installs have downloaded it**: return the release to draft (as with the Linux
  proof on 2026-09-22). Installed 0.5.1 apps then see 0.5.1 as the newest release again and
  stop offering the update. Apps that already updated stay on the new build: the updater never
  downgrades.
- **Never** replace published files or move the tag. Fix forward with a higher patch version
  through the same steps.
- **A user who must go back**: install 0.5.1 by hand. QA on 2026-12-09 started the official
  0.5.1 server on data the new build had written and read every project, chat and history; the
  0.5.1 installer over a newer install was not tried (**to confirm**).

## 0.5.1 published

[Version 0.5.1](https://github.com/Leonxlnx/tastecode/releases/tag/v0.5.1) was published on
2026-11-04 at 17:54 UTC from `d5e4582602d377020da8f0fa5b4ca6ee46b7e519`, with the GitHub
Latest badge and three installers. It is the first release with an Intel Mac (x64) DMG beside
the Apple Silicon one; each Mac downloads the DMG for its own architecture. The release notes
on the release page list the changes: Intel Macs, math in replies, the account pool in the
limits popup, more Grok accounts, the smoother composer and menus, the window background,
the calmer first start, and the fixes from the overnight run of 0.5.0.

The Windows installer was built on the release owner's machine and remains unsigned. The
macOS maintainer, Karol (Blueemi), built and uploaded both DMGs
([steps](#both-mac-builds-on-one-apple-silicon-mac-from-051)). The SHA-256 values below are
GitHub's digests of the uploaded files. His report, forwarded by the release owner:

- Apple notarization accepted all four submissions, rechecked with Apple: the app ZIP and the
  DMG for each of arm64 and Intel. Submission IDs: arm64 app
  `ab211f5c-fd6f-448c-8a31-6ba1f7b9e7a9`, arm64 DMG `96445962-…`, Intel app
  `56ddf684-8f2d-4397-a855-a4e47c8e41e4`, Intel DMG `398abb54-d2ab-4526-…ab31f` (the two DMG
  IDs are cut off in the report).
- `xcrun stapler validate` reported "The validate action worked!" for both DMGs.
- Gatekeeper (`spctl -a -vvv -t install`) accepted both DMGs as "Notarized Developer ID".
- The report does not say whether the Intel app was started, for example under Rosetta.

| Installer                       |     Bytes | SHA-256                                                            |
| ------------------------------- | --------: | ------------------------------------------------------------------ |
| `TasteCode-0.5.1-win-x64.exe`   | 142965585 | `33669a2dc756109767417745f767fab92f21703d19162e6b870e5b2da9604fbf` |
| `TasteCode-0.5.1-mac-arm64.dmg` | 160858924 | `ddb85621ffe3047ecea48924f0c61d0df80075e6f029fb452f139fd1be3be23f` |
| `TasteCode-0.5.1-mac-x64.dmg`   | 165944254 | `238968bfb104660252a01a5b1a7c92fb8bf2de9089773f84524470914ac3238c` |

Checks:

- Before publication, `pnpm release:check-updates --draft v0.5.1` passed for both client
  generations.
- After publication, the same check without a token passed, and all three downloads answered.
- Hosted CI on `d5e45826`: Windows passed. On macOS only `WorkspaceTabs.test.tsx` "writes
  data-fit only when the mode changes" failed; the web code is identical to the green
  `1406eb68`, so it is treated as flaky, and a rerun was started.
- The NSIS installed-upgrade proof was not run (it needs the isolated runner). The release
  owner is testing the real update from an installed 0.5.0.

Windows and Apple Silicon installs of 0.5.0 update on their own or through **Settings → About
→ Check for updates**. 0.5.0 had no Intel build, so Intel Macs start from the x64 DMG.

## 0.1.2 source preparation

The next Windows x64 installer and macOS arm64 DMG/ZIP must be built from the same approved
`main` commit at desktop version 0.1.2. Windows remains intentionally unsigned; the macOS
release requires the maintainer's Developer ID signing and notarization. Keep 0.1.1 as the
latest public release until both new installers, digests, and platform proofs are verified.
Do not create or move a release tag before the final source commit is agreed.

## 0.1.1 published

Update-feed incident, 2026-09-22: the Linux-only Beta 8 packaging proof was published on
September 21 after 0.1.1. Existing clients selected it by publication date and failed on
its missing Windows/macOS installer before checking for a downgrade. The proof was returned
to draft with all five assets and the tag retained; its Linux downloads are private again.
Anonymous checks using the unmodified 0.1.1 provider now resolve 0.1.1 on both platforms.
Users can retry **Check for updates** without reinstalling. Keep that proof in draft:
publishing it again would break existing clients even after the source fix merges.
The next build sorts valid release tags by semantic version; missing or unsafe assets in
the highest version still fail validation. No existing installer was replaced.

[Version 0.1.1](https://github.com/Leonxlnx/tastecode/releases/tag/v0.1.1) was published on
2026-09-20 at 19:10 UTC from `d2b3754cdb72090db3a80868f617d2e48dc8effc`, with both installers
and the GitHub Latest badge. It fixes npm-dependent Codex installation, unbounded Design
repair corrections, and local disconnections when live updates arrive during large history
replies. Windows remains unsigned by the release owner's choice; macOS is Developer ID
signed, notarized and stapled.

The [Windows installed-upgrade run](https://github.com/Leonxlnx/tastecode/actions/runs/35528051951)
built this exact source and passed the real Beta 9 Settings update button, installer checksum,
NSIS replacement, automatic relaunch, and chat/settings preservation. The
[macOS maintainer's report](https://github.com/Leonxlnx/tastecode/pull/1271#issuecomment-5751844653)
records fresh-profile startup, Codex installation without npm or Node on PATH, signing,
notarization, Gatekeeper, native bindings, a 2,000-message chat reopened three times, and a
21,994,782-byte history response followed by another RPC on the same connection. The installed
Beta 9 updater verified the DMG and Squirrel replaced the app while preserving chats/settings.
macOS relaunch was controlled to retain isolated test paths; automatic macOS relaunch and
authenticated model calls were not established by these tests. Before publication, only
release metadata/download transport was redirected to the verified candidates on loopback;
the Windows installer wizard was automated silently.

The macOS maintainer combined both platform manifests and passed `verify-release-assets.js`
on all 12 proof files before adding the DMG with the strict draft uploader. Both assets share
configuration hash `349106a665e31726c85880ef43d80e9b73b7f7e46ed8cb990cd9598ab0d72f1b`.
After publication, anonymous production updater discovery selected 0.1.1 for Windows x64
and macOS arm64. Both public URLs returned HTTP 200 with the expected size, and GitHub's
SHA-256 digests matched the tested artifacts. The release tag points to the approved source.

| Installer                       |     Bytes | SHA-256                                                            |
| ------------------------------- | --------: | ------------------------------------------------------------------ |
| `TasteCode-0.1.1-win-x64.exe`   | 510259160 | `2fb21221b779562b20eb6aecce064d260b0644e4776931285c344ce59cea7fa0` |
| `TasteCode-0.1.1-mac-arm64.dmg` | 533904193 | `440c18c2ca2143ac4a6746a3757f3f784ab5256db620ff16996b42eb47678231` |

Beta 7 and Beta 9 users can select **Settings → About → Check for updates**, then
**Restart to update** after the download finishes. Beta 9 also shows the sidebar update
control. Beta 6 and earlier users who missed the bridge need the current installer.

## Beta 7 bridge, then two public files

Beta 9 was published on 2026-09-20 from
`b65a844f7ed6e1d6816d482a48508076fd7383fa`, with exactly two installers and the
GitHub Latest badge. Windows is intentionally unsigned; macOS is Developer ID signed,
notarized and stapled. The isolated Windows beta 7 update-button test passed real
installation, automatic relaunch and preservation of chats/settings. The macOS
maintainer verified the installed beta 7 upgrade and fresh-profile starts.
See [release evidence and limits](verification/beta9-release-2026-09-20/README.md).
Existing beta 7 users can update under Settings → About; beta 9 adds download progress
and the ready/restart button beside the sidebar profile. Beta 6 and older users who
missed the bridge need a manual installer. The older beta 8 draft remains unpublished.

Beta 8 preparation (2026-09-18): the release owner authorized an unsigned Windows
build and publication, with macOS built separately by its maintainer. Build both
platforms from the same tagged main commit. This version includes the internal
review-chat import fix and per-chat composer settings fixes. Keep the release in
draft until both matching installers and their GitHub digests are present; beta 7
clients report an error when the newest release lacks their platform's installer.

Beta 7 is the transition release. It includes the new asset updater **and** the old YAML,
ZIP, and blockmap files so beta 6 can install it through its existing updater. Keep beta 7
available long enough for users to update before publishing beta 8.

From **0.1.0-beta.8**, `upload-draft-release.js` uploads exactly two public assets:

- `TasteCode-<version>-win-x64.exe`
- `TasteCode-<version>-mac-arm64.dmg`

From **0.5.1** there is a third public asset for Intel Macs:

- `TasteCode-<version>-mac-x64.dmg`

Each client picks the DMG for its own architecture (`process.arch`). A release without the
x64 DMG still updates Apple Silicon Macs; only an Intel Mac's own check reports the missing
file. 0.5.0 and older clients know only the arm64 DMG and keep using it.

The local package proof still includes generated metadata, ZIP, blockmaps, checksums, and
provenance. These remain local/CI proof files. The upload script verifies the complete
local proof and checks GitHub's SHA-256 digest for each uploaded file (three from 0.5.1).

The new client checks the downloaded installer against GitHub's digest and size. On macOS,
it mounts the DMG read-only, checks the bundle ID, version, and code signature, and makes a
temporary ZIP locally. Electron's native Squirrel.Mac installer still verifies signing
identity and performs the replacement. Windows still uses electron-updater's NSIS installer
and configured publisher verification. Neither path needs public YAML or blockmaps.

**Beta 6 users must install beta 7 during the transition.** Once beta 8 is the newest
release, beta 6 will look for YAML in beta 8 and fail. Keeping beta 7's assets alone does
not make beta 6 fall back to it. Those remaining users need a manual installer. Beta 7
users can update directly to beta 8 or any later compatible release. Do not remove or
replace files from the already published beta 6 or beta 7 releases.

Local validation on 2026-09-18: all 197 desktop tests and 50 release-tool/license tests
passed, along with desktop type checking, lint, formatting, and build. The new reader also
resolved the live beta 6 DMG and its GitHub digest. The published signed beta 6 DMG passed
local ZIP preparation and archive verification; a wrong-version request was rejected and
the volume was detached.

Isolated Developer ID-signed Electron fixtures completed native beta 6 → beta 7 via the
legacy YAML/ZIP updater, then beta 7 → beta 8 via the new DMG path, including app replacement,
relaunch, and preserved test profile data. The beta 8 fixture exposed only EXE/DMG assets.
This proves the update engines, not production database migrations or Windows installation.
Beta 7 macOS is published as a normal release from commit
`82f714614bfa9454a9c8ee9bc681d15712a3df89`. Apple accepted the app and DMG, both tickets
are stapled, Gatekeeper accepts both, and packaged native bindings and three fresh-data
launches pass. A signed production beta 6 copy downloaded beta 7 from the public GitHub
release, installed through Squirrel on quit, and reopened as beta 7 with its test chat and
renderer setting intact. The reopened beta 7 updater also read the public release correctly.
The test used isolated app and data directories; its relaunch was controlled to keep those
test-only data paths. The earlier signed fixtures separately proved automatic relaunch.

Windows beta 7 is now published from that same tagged source commit. The release owner
explicitly approved another unsigned Windows release because no trusted signing identity
was available. Both the application and installer report `NotSigned`; Windows may display
an unknown-publisher or SmartScreen warning.

Windows validation: lint, type checking, the full test suite, build, license verification,
packaged resources and PTY/keyring checks passed. An initial Markdown timing test failed
during concurrent checks, then passed unchanged both in isolation and in the full rerun.
All five uploaded asset digests match local files. An anonymous public installer download
matches SHA-256 `ff8f0dd8f08b3165da8a714f42e3311f9560c462be374e6792efc3247c075129`.
Both the legacy beta 6 GitHub provider and the new asset provider discover beta 7 without
credentials. The legacy provider successfully falls back to `latest.yml`.

A parallel fresh-profile startup attempt collided with the existing desktop's server on
port 4311. The active installation was left running. A beta 7 Windows clean installation
and real beta 6-to-7 installed upgrade remain unverified; metadata discovery and native
binding checks do not establish those results.

## Prepare, build, then publish

Published Windows and macOS beta, 2026-09-18:
[beta 6](https://github.com/Leonxlnx/tastecode/releases/tag/v0.1.0-beta.6) is pinned to
`2bc6d252bffd749bd5aaba3d556d314ba7a800e3`. Its unsigned Windows installer, packaged
resources, PTY/keyring modules, metadata and five remote asset hashes passed verification.
The public Windows installer was downloaded again, its SHA-256 verified, and installed
after uninstalling beta 5 with the user's explicit approval. The prior app profile and a
consistent database snapshot were preserved. Installed resources, PTY/keyring modules,
fresh-profile onboarding, and a live GitHub update check passed; the installed app reported
beta 6 as current. This clean installation does not prove an automatic version-to-version
upgrade or migration of an existing profile.

macOS DMG, ZIP, blockmaps, metadata, checksums, and provenance are now publicly available
from the same source commit. The macOS owner's release report records Developer ID signing,
Apple notarization, Gatekeeper acceptance, native bindings, and three fresh-data launches.
Both primary downloads and the macOS ZIP returned HTTP 200. The two obsolete unsigned
beta 1 draft releases were removed before beta 7 publication.

Never replace published files or change the tag. Except for the approved beta 7 macOS-first
release below, subsequent releases must stage both
platforms together before publication, because GitHub-connected macOS clients would
otherwise discover a release without matching metadata.

[Direct Windows download](https://github.com/Leonxlnx/tastecode/releases/download/v0.1.0-beta.7/TasteCode-0.1.0-beta.7-win-x64.exe)
works without a GitHub login and can be used on the landing page.

1. Finish the intended merges, choose a version higher than every distributed build, and
   merge the version change. `0.1.0-beta.6` is already published. Do not reuse
   a version or replace files in a published release.
2. Pin the final clean `main` commit. Build Windows and macOS from that same commit and
   configuration. Set `APPROVED_SHA` and `EVENT_SHA` to its full SHA and `EVENT_REF` to
   `refs/heads/main`, then run `node tools/scripts/verify-release-input.js`.
3. Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and `pnpm licenses:verify`.
   Package with `--publish never`. Always use the draft upload script below to select public
   assets; electron-builder's direct publication would upload the local proof files too.
   The existing manual **Release artifact proof** workflow
   can produce unsigned test artifacts when explicitly authorized; it is not a signed
   production release or an automatic tag-triggered workflow.
4. Verify native bindings, packaged resources, install/start behavior, and signing on the
   target OS. macOS requires a signed and notarized app. Beta 7 also needs the public ZIP
   for beta 6 clients; later clients create that ZIP locally from the DMG.
   Run the Windows installer proof only on its isolated runner; never install/uninstall a
   test package over an active developer installation.
5. Generate each platform's checksums/provenance with
   `node tools/scripts/release-checksums.js <output-directory> <windows|macos|macos-x64>`,
   then use `stage-release-assets.js` to copy its exact assets into a new directory. Combine
   the three staged directories and run
   `node tools/scripts/verify-release-assets.js <combined-directory>`.

   Build each Mac architecture in its own electron-builder run and output directory
   (`--mac --arm64`, then `--mac --x64`). electron-builder writes one `latest-mac.yml` per
   run: the arm64 run's file is part of the release, and the x64 platform (`macos-x64`)
   ships none, since clients read GitHub's own digests. A single run with both
   architectures lists all four Mac files in one `latest-mac.yml` and fails the arm64
   check. An x64 build made on Apple Silicon needs the x64 optional native packages
   (`@napi-rs/keyring-darwin-x64`) installed; `verify-release-assets.js --containers <dir>
macos-x64` runs the native-binding proof and must run as x64 (an Intel Mac, or Node
   under Rosetta).

6. There must be one draft for the version. A preparation draft is an empty reservation,
   not a source approval. Before upload, explicitly align its target to the approved SHA,
   its title to `Syntax <version> — packaging proof`, and its body to
   `draftDescription(approvedSha)` from `tools/scripts/upload-draft-release.js`. Do this
   before any asset upload. The writer deliberately refuses a stale or mismatched draft.
7. Set `GITHUB_REPOSITORY=Leonxlnx/tastecode`, provide the maintainer's `GITHUB_TOKEN` only
   in the release process environment, and set `RELEASE_UPLOAD_APPROVAL` to the same SHA.
   Run `node tools/scripts/upload-draft-release.js <combined-directory>`. It verifies
   every remote digest, refuses replacements, and leaves the release in draft.
8. Inspect all assets and replace the proof-only notes with reviewed public release notes.
   Publish beta 7 as a **normal release**, with `prerelease=false` and `make_latest=true`. Both platforms should
   normally be present before publication. For beta 7, the release owner explicitly approved
   macOS first and Windows later on the same tag. Beta 7 still needs each available platform's
   compatibility files. Public publication is the point at which apps see it.
9. Right before publishing, with `GH_TOKEN` set in the release process environment (for
   example from `gh auth token`), run `pnpm release:check-updates --draft <tag>`. It shows
   which release beta 7 to 0.1.1 installs (most recently published) and later builds
   (highest version) would take if the draft were published now, and fails if either would
   miss an installer or its digest. Run `pnpm release:check-updates` without a token again
   after publishing. Both generations must report `ok`.

For the beta 7 bridge, GitHub metadata is named **`latest.yml`** for Windows and
**`latest-mac.yml`** for macOS. Beta 6's updater selects the beta tag and falls back to those
files inside that tag. The packager generates them; do not handwrite hashes or rename them
to the generic provider's `beta.yml`. Upload the installers/ZIP, blockmaps, metadata,
checksums and provenance together for beta 7. From beta 8, only the EXE and DMG are uploaded.
Builder debug output and unpacked app directories are not release assets.

After the first publication, verify a real old-to-new installed upgrade with existing
chats/settings on each OS. Unit tests and a draft cannot establish that result. For a
bad published build, ship a higher patched version; never silently downgrade or replace
the published bytes.

## Test builds

Unsigned apps of any commit for the team to try, built from this repository by the ordinary
**CI** workflow. They are not releases: nothing is published, no draft is made, and they are
not the files a release ships.

**Start one.** Actions → CI → Run workflow, choose the branch (normally `dev`) and tick
**Also build the unsigned test apps**, or:

```sh
gh workflow run ci.yml --ref dev -f test_build=true
```

The checks run as always, and beside them one job each builds the Windows installer, the
Apple silicon app and the Intel app. Each job then installs its own file on GitHub's machine,
checks the signatures on a Mac, and starts the app once with empty data folders and stand-in
agents until its server answers and its window has loaded. On Windows it also counts console
windows: the job fails when the app, or a console program behind a stand-in agent, opens one.

**Get it.** The files are at the bottom of the run's page under Artifacts, for 14 days, once
their job is green: `Syntax-test-<run>-windows-x64`, `-mac-arm64` (Apple silicon: M1 and later)
and `-mac-x64` (Intel). Each is a ZIP with one installer or disk image. Downloading needs a
GitHub login, and any login will do: the repository is public, so these files are too. The
`start-…` artifacts hold the window's picture and the log of that one start. Settings → About
names the build: `0.6.0-test.<run>+<commit>`.

**Open it on Windows.** Run the installer. SmartScreen calls an unsigned app unknown: **More
info → Run anyway**.

**Open it on a Mac.** Open the disk image and drag Syntax to Applications. macOS stops an app
that is not notarized the first time: open it once, press **Done**, then System Settings →
Privacy & Security → **Open Anyway**, and confirm. Or, in Terminal:

```sh
xattr -dr com.apple.quarantine /Applications/Syntax.app
```

The app has no developer signature, so macOS takes every test build for a new app: it asks
again for the microphone and for keys saved in the keychain.

**It takes the place of the installed app and uses the same data.** A test build has the same
identity as a release: installing it replaces the installed Syntax, and it opens the same
folder (`%APPDATA%\TasteCode`, on a Mac `~/Library/Application Support/TasteCode`) with the same
chats and settings. A database that a newer build has changed may not open in an older one.
Before trying one, quit the app and copy that folder; to go back, install the release again.
To leave your own data alone, start the test build with folders of its own: set
`HARNESS_DESKTOP_DATA_DIR`, `HARNESS_DATA_DIR` (both may name the same new folder) and
`HARNESS_CONFIG_DIR` in the terminal you start it from, and quit any other Syntax first, since
both use the same local port. On Windows, untick **Run Syntax** on the installer's last page first:
it is ticked, and would open the app with your own data. Agents keep using their own sign-ins and
their own history either way.

**It never updates.** A test build looks at no update feed and offers no update, so it stays the
commit you installed until you install something else.

It offers every provider, like the internal builds, and has no feedback inbox, because no
secret reaches the job.

## Both Mac builds on one Apple Silicon Mac (from 0.5.1)

The arm64 and Intel (x64) DMGs come from the same approved `main` commit, each from its own
electron-builder run and output directory. Written before the first Intel build; a step
that fails here must stop the release, not be worked around.

1. Check out the approved commit and set its SHA:

   ```sh
   git fetch origin && git checkout --detach <approved-sha>
   export APPROVED_SHA=$(git rev-parse HEAD) EVENT_SHA=$(git rev-parse HEAD) EVENT_REF=refs/heads/main
   node tools/scripts/verify-release-input.js
   ```

2. Install as usual (arm64 native packages), then run the gates and the build once:

   ```sh
   pnpm install --frozen-lockfile
   pnpm licenses:verify && pnpm lint && pnpm typecheck && pnpm test
   pnpm --filter @harness/default-skills sync && pnpm build
   pnpm --filter @harness/desktop exec node scripts/build-preload.js
   ```

3. Build, sign and notarize arm64 into its own directory (your usual `CSC_*` and `APPLE_*`
   variables set in this shell):

   ```sh
   cd apps/desktop
   pnpm exec electron-builder --mac dmg zip --arm64 --publish never --config.directories.output=../../release/mac-arm64-out
   cd ../..
   node tools/scripts/verify-release-assets.js --containers release/mac-arm64-out macos
   ```

   electron-builder signs the DMG (`dmg.sign`) and notarizes the app inside it, but not the
   DMG itself. Notarize and staple the DMG (here and after step 5):

   ```sh
   xcrun notarytool submit release/mac-arm64-out/TasteCode-*-mac-arm64.dmg --keychain-profile "$APPLE_KEYCHAIN_PROFILE" --wait
   xcrun stapler staple release/mac-arm64-out/TasteCode-*-mac-arm64.dmg
   ```

4. Reinstall with the Intel native packages. `pnpm install --cpu=x64` installs the optional
   native modules (such as `@napi-rs/keyring-darwin-x64`) for x64 instead of the host CPU;
   without it the Intel app has no keyring binding. node-pty needs nothing: an arm64
   `build/Release` binding fails to load in the x64 app and it falls back to its bundled
   `prebuilds/darwin-x64`, which step 5's proof exercises. pnpm 11 skips an install whose
   lockfile and `node_modules` look unchanged and answers "Already up to date" without fetching
   the x64 packages, so turn that shortcut off:

   ```sh
   pnpm install --frozen-lockfile --cpu=x64 --no-optimistic-repeat-install
   ls node_modules/.pnpm | grep keyring-darwin-x64
   ```

5. Build, sign and notarize x64 into its own directory, and prove it as x64 under Rosetta
   (`softwareupdate --install-rosetta` once if needed):

   ```sh
   cd apps/desktop
   pnpm exec electron-builder --mac dmg zip --x64 --publish never --config.directories.output=../../release/mac-x64-out
   cd ../..
   arch -x86_64 node tools/scripts/verify-release-assets.js --containers release/mac-x64-out macos-x64
   lipo -archs "release/mac-x64-out/mac/Syntax.app/Contents/MacOS/Syntax"
   ```

   `lipo` must print `x86_64` (and `arm64` for `release/mac-arm64-out/mac-arm64/...`). The
   `arch -x86_64 node` needs an x64 Node; `node -p process.arch` under `arch -x86_64` must
   print `x64`.

6. Check signing and notarization of both:

   ```sh
   for dir in release/mac-arm64-out/mac-arm64 release/mac-x64-out/mac; do
     codesign --verify --deep --strict --verbose=2 "$dir/Syntax.app"
     spctl --assess --type execute -vv "$dir/Syntax.app"
   done
   for dmg in release/mac-arm64-out/TasteCode-*-mac-arm64.dmg release/mac-x64-out/TasteCode-*-mac-x64.dmg; do
     xcrun stapler validate "$dmg"
     spctl --assess --type open --context context:primary-signature -vv "$dmg"
   done
   ```

7. Upload both DMGs into the existing draft (never into a published release):

   ```sh
   gh release view v<version> --repo Leonxlnx/tastecode --json isDraft --jq .isDraft   # must print true
   gh release upload v<version> --repo Leonxlnx/tastecode \
     release/mac-arm64-out/TasteCode-<version>-mac-arm64.dmg \
     release/mac-x64-out/TasteCode-<version>-mac-x64.dmg
   ```

8. Put the arm64 native packages back for day-to-day work:

   ```sh
   pnpm install --frozen-lockfile
   ```

## Feedback inbox key

In-app feedback (the account menu, the command palette, `/feedback` and **Report** on chat
errors) goes to the team's Trecko inbox through the local server. The inbox key is a
Trecko public submit key: it can only add feedback entries, but it is still **never
committed**. Builds without a key hide every feedback entry point.

- **Local release builds.** `pnpm build` (the desktop step, `apps/desktop/scripts/build-main.js`)
  reads `TASTECODE_FEEDBACK_URL` and `TASTECODE_FEEDBACK_KEY` from the environment, or, when
  neither is set, from `~/.tastecode/trecko-feedback.env` (`HARNESS_CONFIG_DIR` overrides the
  directory). It writes the endpoint to the gitignored `apps/desktop/dist/feedback/feedback.env`,
  and electron-builder copies that into the package as `resources/feedback/feedback.env`. The
  build prints only `feedback endpoint: <host> (from <source>)` or `feedback endpoint: none`.
  A set but unusable environment value fails the build instead of shipping without feedback.
- **At runtime.** Desktop main passes only the path of that file to the server
  (`TASTECODE_FEEDBACK_CONFIG`). The server reads the endpoint once at startup and deletes
  every feedback variable from its own environment, so agent CLIs, terminals and git never
  inherit it. The key is never sent to the renderer, logged or stored in the database.
- **Development.** `pnpm dev` reads `~/.tastecode/trecko-feedback.env` directly.
- **Future CI releases.** Store the key as the repository secret `TASTECODE_FEEDBACK_KEY` and
  the URL as the repository variable `TASTECODE_FEEDBACK_URL`
  (`gh secret set TASTECODE_FEEDBACK_KEY`, `gh variable set TASTECODE_FEEDBACK_URL`). Expose
  them only on the `pnpm build` step of the `package` job in
  `.github/workflows/release-artifact-proof.yml`, never on install, lint or test steps:

  ```yaml
  - run: pnpm build
    env:
      TASTECODE_FEEDBACK_URL: ${{ vars.TASTECODE_FEEDBACK_URL }}
      TASTECODE_FEEDBACK_KEY: ${{ secrets.TASTECODE_FEEDBACK_KEY }}
  ```

  The workflow is `workflow_dispatch` on `main` only, so fork pull requests never see the
  secret. This wiring is documented, not yet added; hosted CI is started only by Leon.

- **Rotation.** Creating a new key in Trecko stops feedback from every shipped build until the
  next release carries the new key. Use Trecko's pause switch for a short flood instead.
- **Guard.** `pnpm test` runs `tools/scripts/tracked-secrets.test.js`, which fails when a
  `fb_` key appears in any tracked file. Before packaging, also confirm
  `resources/feedback/feedback.env` holds only the two feedback lines.

## Existing beta 5 and earlier installations

Those packages still contain the old `https://tastecode.dev/releases` generic feed.
They need a one-time installation of the new installer, preserving the normal application
data, or website-side compatibility redirects. For redirects, map `beta.yml` to the chosen
published tag's `latest.yml`, `beta-mac.yml` to `latest-mac.yml`, and **every referenced
artifact and blockmap filename** to that tag's GitHub download. Redirecting only YAML is
insufficient because the old client resolves artifact URLs against the original feed.
Do not redirect to a draft or rely on GitHub's `/latest/download` for prereleases.

The website redirects are a separate deployment; changing this repository does not update
an already installed package's feed. No GitHub credential belongs in the website redirect
or distributed app.

Reference: [electron-builder auto-update documentation](https://www.electron.build/v26/docs/features/auto-update/).

## Add Windows to the macOS-first beta 7 release

Beta 7 is published as a normal GitHub release with both platforms. The Windows maintainer
added the five Windows files below to the existing release, with `latest.yml` uploaded last.
The owner approved unsigned Windows publication for this beta; trusted signing and an
installed Windows upgrade proof remain outstanding. Do not repeat these uploads, replace
published bytes, remove beta 6, or alter any existing macOS asset.

1. Fetch `v0.1.0-beta.7` and use its exact commit in a clean checkout. Set `APPROVED_SHA`
   and `EVENT_SHA` to `git rev-parse v0.1.0-beta.7^{commit}` and `EVENT_REF=refs/heads/main`.
   Run `node tools/scripts/verify-release-input.js` and all four local checks.
2. On Windows x64, configure the trusted signing identity in the process environment. Run
   `pnpm --filter @harness/desktop dist:release --win --x64 --publish never` (plain `dist` and
   `dist:dir` package a dev build that offers every provider). Verify the installer
   with `Get-AuthenticodeSignature` (status `Valid`), then test installation, app startup,
   native bindings, and an installed beta 6 to beta 7 update on an isolated Windows machine.
3. Run `node tools/scripts/release-checksums.js release windows`, then
   `node tools/scripts/stage-release-assets.js release release/beta7-windows-upload windows`.
   This checks the EXE, blockmap, generated `latest.yml`, checksums, and source provenance.
4. Add the files below with `gh release upload v0.1.0-beta.7 <file> --repo Leonxlnx/tastecode`.
   Upload the EXE and blockmap first, checksums and provenance next, and **`latest.yml` last**
   so beta 6 clients cannot discover a half-uploaded Windows package. Never use `--clobber`.
   - `TasteCode-0.1.0-beta.7-win-x64.exe`
   - `TasteCode-0.1.0-beta.7-win-x64.exe.blockmap`
   - `SHA256SUMS-windows-x64.txt`
   - `PROVENANCE-windows-x64.json`
   - `latest.yml`
5. Verify every remote SHA-256 digest against the staged bytes, test an anonymous update
   check and installed upgrade, then update the release notes and README Windows link.
   Keep the release published with `prerelease=false`; do not replace the tag or Mac files.

This additive upload is the explicit beta 7 exception to draft-only release assembly.
The draft uploader remains strict and must not be used against a published release.
