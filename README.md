# Powsy Automation Bot

A local app that turns raw videos into edited, captioned and scheduled social posts. A set of bots does the work: Loader, Frame Grab, Video Editor, RVS Revise, SEO Caption, Scheduler, Manager and Posting.

It runs on your own computer (Windows or macOS) and uses only:

- **Claude Code** signed in with your **Claude Pro** account, for all AI work (`claude -p`). No API key.
- **FFmpeg**, for frames and video editing.
- **Claude in Chrome**, for uploading posts ("Hand to Claude").

> Status: prototype, phase 1 of 7. This phase has the server, database and startup checks. The bots come in the next phases.

## Requirements

| Tool | Notes |
| --- | --- |
| Node.js 22.13 or newer (LTS). No C++ build tools needed | https://nodejs.org |
| FFmpeg and ffprobe on your PATH | macOS: `brew install ffmpeg`. Windows: an FFmpeg build from https://ffmpeg.org/download.html, with its `bin` folder added to PATH |
| Claude Code, signed in with your Pro account | Use the native installer: https://code.claude.com/docs/en/setup. On Windows the app needs `claude.exe`; the npm `.cmd` shim is not supported |
| Claude in Chrome extension | Needed from phase 5 (posting) |

**Do not set `ANTHROPIC_API_KEY`.** If it is set, Claude Code bills API usage instead of your Pro plan. The app refuses to run Claude jobs while it is set, and never passes it to child processes.

## Run it

```bash
npm install
npm run build
npm start
```

Then open http://127.0.0.1:4317. The System check card shows anything that still needs fixing.

Settings, via environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `POWSY_PORT` | `4317` | Port on 127.0.0.1 |
| `POWSY_DATA_DIR` | `./data` | Database and media folder (git-ignored) |

## Develop

```bash
npm run dev                      # API server with reload
npm run dev --workspace web      # UI on http://127.0.0.1:5173 (proxies /api)
npm run check                    # typecheck + lint + tests
```

## How it stays safe

- Listens on 127.0.0.1 only and rejects other Host headers.
- Write requests need a same-origin `Origin` and a per-launch token.
- External programs run with argument arrays, never through a shell, with timeouts.
- SQL is parameterised; schema changes only through numbered migrations.
- No API keys are stored.
