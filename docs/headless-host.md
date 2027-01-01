# Control a headless machine from Syntax

The host needs Node.js 22.18 or later, npm, Git and a private network route to your
desktop. It needs no display, Electron, desktop keychain or checkout of Syntax. Use a
dedicated OS account. **A linked desktop can run programs with that account's permissions.**
The temporary project copy protects the original checkout. It is not a security sandbox.

## Install

Build the installer in the Syntax source checkout with `pnpm install` and `pnpm pack:headless`.
Transfer `release/syntax-host.tgz` to the host. In its terminal, run the following command
from the folder containing the package. The install uses npm to fetch its dependencies.

```text
npm install -g ./syntax-host.tgz
```

Start in a Git project that has a commit, or give the project path with `--project`.
If you start outside a checkout for the first time and omit the path, Syntax makes a
private empty workspace in its own profile. It leaves the current directory alone.

```text
syntax-host start --allow-control --background --invite
```

The host prints its address and a private code. In Syntax on your desktop, open
**Settings → Devices → Enter a code from another computer** and paste the code. It works once and expires
in ten minutes. Keep it out of tickets and logs. To issue a new one, run `syntax-host invite`.

## Run work

1. Under the host name in Devices, select **New check or agent** and choose a project.
2. For a check, enter the program and one argument per line. A simple test is `git` with
   `status` and `--short` on separate lines. The program runs directly, without a shell.
3. For an agent, install and sign in to a supported provider CLI on the host **before**
   starting it. Syntax lists compatible tools found on the host's PATH. This list does not
   verify sign-in. Select one and optionally set the model ID. Interactive approval and input
   requests end the headless job without granting access.
4. Choose **Run**. For an agent, enter a task and choose **Start**. Expand the run at the
   bottom of Devices to see output, stop the job or review a returned patch.

Direct runs use a fresh copy of the last commit on the host. They leave its uncommitted
edits alone. Install any dependencies the check needs in that temporary copy as part of
the check. To run against your desktop edits, open a chat and use **Checks**. This mode
requires the same base commit on both computers. You select which edits to send.

## Network and startup

The host is reached at every private address it has: its local network and Tailscale. It goes
along when one comes or goes, and a linked desktop learns the new ones with the next answer. On
the same local network it also finds the host by its name (`<hostname>.local`) when no address it
knows answers, where the system can look such names up.
It never listens on a public address. If only loopback is available at the first start, a
second machine cannot reach the host. Use `--listen` with a private IP of the host to be
reached at that one alone, and `--listen auto` to go back to all of them. A host set up with
one address by an earlier version keeps it until then. The default port is 4319. Allow
connections from your desktop on that private network only. After a change of `--listen`,
issue another invite if the desktop can't reach the host any more.

Repeat `--project` to offer several checkouts. Supplying any project paths replaces the
previous list. The host saves the list, address, port and name for its next start.

```text
syntax-host start --allow-control --background --name Builder --project ./website --project ./tools
```

The background process continues after you close the terminal. It needs the computer to
stay awake. For unattended startup after a reboot, run `syntax-host start --allow-control`
in the foreground under your service manager, as the same user. Run `syntax-host invite`
in a separate terminal so the service log never contains a pairing code.

## Manage and remove access

Run these commands on the host under the same OS account.

| Command                           | Effect                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------- |
| `syntax-host status`              | List the host, projects, installed agents, desktop IDs and recent job states. |
| `syntax-host invite`              | Issue a new code and invalidate the previous unused one.                      |
| `syntax-host revoke <desktop-id>` | Remove this desktop's access and actions, and stop its active jobs.           |
| `syntax-host stop`                | Stop the host and keep its settings and pairings.                             |

Removing a link on the desktop forgets that destination locally. To withdraw a desktop's
authority, use **revoke on the host**. To update the package, stop the worker, install the
new tarball and start the host again.

The default profile is `~/.syntax/host`. Set `SYNTAX_HOST_HOME` for another profile and
use that same value for each command. Keep it private. It contains the identity, paired
devices, job history and recent inputs and results. On Windows choose a folder accessible
only to your user. The CLI installer is a local build. The developer command
`pnpm harness devices host --accept-work` still serves already configured desktop shares.
