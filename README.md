# Yolren

A desktop app for running coding agents side by side with a terminal and your project. Runs on macOS, Windows and Linux.

## Stack

- **Desktop shell:** Electron 43, packaged with electron-builder
- **Interface:** React 19, Vite 8 and TypeScript, with the React Compiler on
- **Terminal:** xterm.js 6 with the WebGL renderer, backed by node-pty
- **Repository:** a pnpm workspace, linted with oxlint and formatted with prettier

## Getting started

Requires Node 22.18 or later and pnpm.

```bash
pnpm install
pnpm dev
```

| Command          | What it does                                                   |
| ---------------- | -------------------------------------------------------------- |
| `pnpm dev`       | Interface with hot reload; Electron relaunches on main changes |
| `pnpm start`     | Production build, then run it                                  |
| `pnpm dist`      | Installer for the current platform in `apps/desktop/release/`  |
| `pnpm typecheck` | Type-check every package                                       |
| `pnpm lint`      | oxlint and prettier check                                      |

## Layout

```
apps/desktop    Electron: main, preload and host processes
apps/web        The interface (React + Vite)
packages/contracts  Message types shared by the window and the host
tools/dev.js    The `pnpm dev` runner
```

## How the processes fit together

```
window (React) ──MessagePort──▶ host (utility process: terminals, agents)
      │                              ▲
      └── preload ── ipc ──▶ main ───┘  introduces the two once, then stays out of the way
```

Terminal and agent traffic goes straight from the window to the host over a MessagePort. It never touches the main process or a network socket.

## Performance choices

- **The host runs in an Electron utility process.** It talks to the window over a direct MessagePort, so there's no local server port, no WebSocket, and no waiting for a socket to start listening. Heavy agent work can't freeze the window.
- **Terminal output is batched.** It collects for 4 ms and crosses processes as one message instead of hundreds.
- **One bundled CommonJS file per Electron process.** V8's compile cache is on, so every launch after the first parses less JavaScript.
- **The window appears only after its first frame is painted**, on a matching background, so there's no white flash.
- **The interface targets Electron's Chromium directly** (`esnext`, no polyfills), and the React Compiler memoizes components at build time.
- **xterm.js loads as a separate chunk**, so the first download is about 227 KB instead of 673 KB. It draws with WebGL.
- **No runtime schema validation between Yolren's own processes.** Both ends are ours, so messages are typed at compile time only.
