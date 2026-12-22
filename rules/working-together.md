# Working together

[git.md](./git.md) covers the mechanics — branches, commits, merges. This covers the part
git cannot decide: what gets worked on, by whom, and what happens when two people want the
same thing to look different.

An explicitly assigned task includes the necessary branches, worktrees, PRs and manual
verification runs under [AGENTS.md](../AGENTS.md). Existing authorization for merges remains
valid; do not ask for it again. Permission never replaces verification or required review.

## Where work lives

Three places, and each answers a different question. Putting a thing in the wrong one is
how a plan goes stale.

| Where                              | Question it answers        | How often it changes   |
| ---------------------------------- | -------------------------- | ---------------------- |
| [ROADMAP.md](../docs/ROADMAP.md)   | Which milestone, and why   | Rarely — per milestone |
| [FEATURES.md](../docs/FEATURES.md) | What the product will have | Rarely                 |
| **GitHub Issues**                  | What someone does next     | Daily                  |

**Issues are not a design document.** An issue says what should be true when it is done. If
it needs three paragraphs of reasoning, that reasoning belongs in `docs/` and the issue
links to it.

We do not keep a `TODO.md`: a file everybody edits every day is a merge conflict waiting to
happen, and it cannot be assigned, linked to a PR, or closed by one.

## Issues

Open one when the work is **not** starting in the next hour. Work you are about to do needs
a draft PR, not an issue — the PR already says what you are doing.

- **Title is imperative and specific.** `Add session tab bar`, not `sessions`.
- **Body says what "done" looks like.** One or two sentences. If you cannot state it, the
  issue is not ready to work on.
- **Set the milestone.** GitHub milestones, not labels: they carry a progress bar.
- **Label the area** — `area:server`, `area:ui`, `area:adapters`, `area:desktop`. That is
  how you see at a glance whether something is yours.
- **Assign exactly one owner when you file it.** The assignee owns the next action; update
  the assignment before handing work to someone else. Assignment signals ownership, not
  necessarily active implementation.
- **One issue, one PR**, where possible. If a PR closes three issues it was too big.

Close issues from the PR, never by hand: put `Closes #12` in the PR body and it closes on
merge. A checkbox someone forgot to tick is worse than no checkbox.

## Who does what

Soft ownership, so two people do not rewrite the same file on the same afternoon. Nobody is
locked out of anything — this says who is expected to pick it up, not who is permitted to.

| Area                                            | Owner                                                                   |
| ----------------------------------------------- | ----------------------------------------------------------------------- |
| Product direction, every call of taste, Windows | Leon                                                                    |
| The interface's design (`apps/ui`)              | Luneri                                                                  |
| macOS, signing and notarization, the phone app  | Karol (Blueemi)                                                         |
| Server, adapters, protocol, tests               | Agents, for the human who assigned the work                             |
| `packages/contracts`                            | **Shared and high impact.** Its own PR; the responsible human approves. |

If you are about to work outside your area, that is fine — open the draft PR first so the
owner sees it early rather than in a finished diff.

## Design disagreements

This is the one git cannot help with, so it needs an actual rule.

**Nobody silently replaces someone else's design.** Not in a PR about something else, not
"while I was in there anyway".

If you want something to look or behave differently:

1. Open it as **its own PR**, separate from any logic change.
2. Show **before and after** — screenshot, clip, whatever makes it visible.
3. Say what you think is wrong with the current one. "Cleaner" is not a reason.

Everybody may weigh in; the human responsible for a design PR decides when it may merge. **One PR
does one thing** is what makes disagreement cheap: a design change inside a logic change forces the
reviewer to accept both or neither.

## The loop

What a normal piece of work looks like, start to finish:

1. Fetch and compare the assigned branch with its target, which is `dev` for everything except a
   hotfix or a promotion ([git.md](./git.md)). Merge target updates into an existing working
   branch without rewriting its history.
2. Check open PRs and worktrees so you know what the other contributors own.
3. Reuse an appropriate owned branch or create a task-scoped branch/worktree as needed.
   Naming in [git.md](./git.md); no separate approval is needed for assigned work.
4. First commit → **open a draft PR immediately.** The draft PR is the signal "I am in these
   files". It costs nothing and prevents the expensive kind of collision.
5. Push after every commit. Unpushed work is invisible work.
6. Keep it short — under two days, under ~400 lines. Long branches are what actually cause
   conflicts, not parallel work.
7. Mark ready only after the required verification and review. Apply the merge
   authorization in [AGENTS.md](../AGENTS.md); do not ask again for existing approval.
8. Server-side rebase-merge. Delete the branch.

Conflicts almost never come from two people editing at once. They come from a branch that
sat for a week. Short branches are the whole trick.

## Decisions we have made

Recorded so nobody re-litigates them from memory.

| Date       | Decision                                                                            |
| ---------- | ----------------------------------------------------------------------------------- |
| 2026-07-28 | Rebase-merge only. Squash disabled in the ruleset.                                  |
| 2026-07-28 | Draft PR from the first commit, not when the work is done.                          |
| 2026-07-30 | GitHub Issues for tasks. No `TODO.md`, no external tracker while we are two.        |
| 2026-07-30 | Design changes ship as their own PR with before/after.                              |
| 2026-08-02 | The human responsible for the work may approve it; the other review is optional.    |
| 2026-07-30 | Admin bypass on `main` stays for now, revisited when both humans are pushing daily. |

## Things that are true about this repo

Worth knowing before you are surprised by them.

- **The repo is owned by a personal account**, so collaborators cannot be given admin; write access
  covers everything except bypassing review.
- **CI runs the tests on Windows and macOS** and is started by hand. Both must be green. A
  platform-specific change must be _run_ on its system, not just reviewed. No tests run on Linux yet.
- **Everything in the repo is English** — code, comments, commits, issues, PRs. Chat between
  the humans is whatever they like.
