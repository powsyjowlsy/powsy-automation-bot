# Powsy Automation Bot

A local app that turns raw videos into edited, captioned and scheduled social posts. Seven bots do the work: Loader, Video Editor, RVS Revise, SEO Caption, Scheduler, Bot Manager and Posting.

It runs on your own computer (Windows or macOS) and uses no paid API keys, only:

- **Claude Code** signed in with your **Claude Pro** account (`claude -p`). The default AI engine.
- **Antigravity CLI** signed in with your **Google AI Pro** account (`agy -p`). Optional and experimental. Gemini CLI no longer accepts Google AI Pro sign-ins, so it is not used.
- **FFmpeg**, for audio extraction and video editing.
- **faster-whisper**, for transcribing videos on your computer. Optional.
- **Claude in Chrome**, for uploading posts ("Hand to Claude").

> Status: prototype, phase 1 of 5. This phase has the shared contracts for all 7 bots, the server and database, saved bot settings and the AI Engines check. The bots run from phase 2.

## Requirements

| Tool | Notes |
| --- | --- |
| Node.js 22.13 or newer (LTS). No C++ build tools needed | https://nodejs.org |
| FFmpeg and ffprobe on your PATH | macOS: `brew install ffmpeg`. Windows: `winget install Gyan.FFmpeg` |
| Claude Code, signed in with your Pro account | Use the native installer: https://code.claude.com/docs/en/setup. On Windows the app needs `claude.exe`; the npm `.cmd` shim is not supported |
| Antigravity CLI (optional) | Install from https://antigravity.google/docs/cli/install, then sign in once with `agy login`. Then press **Test Gemini** in the app |
| faster-whisper (optional) | Goes in its own Python 3.12 environment inside the data folder, so your own Python is untouched. The AI Engines card shows the exact `uv` commands |
| Claude in Chrome extension | Needed for posting |

**Do not set `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_API_KEY`.** Any of them switches a CLI from your subscription to pay-per-use API billing. The app refuses to run bots while one is set, and never passes them to child processes.

## Run it

```bash
npm install
npm run build
npm start
```

Then open http://127.0.0.1:4317. The AI Engines card shows anything that still needs fixing. **Check again** re-runs the checks without using any quota; **Test Gemini** sends Antigravity one short prompt.

Settings, via environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `POWSY_PORT` | `4317` | Port on 127.0.0.1 |
| `POWSY_DATA_DIR` | `./data` | Database, media and the Whisper environment (git-ignored) |

## Layout

| Folder | What's in it |
| --- | --- |
| `shared/` | Zod schemas, types and defaults for every bot's settings and every message between server and client. The bot registry lives here |
| `server/` | Fastify API, SQLite migrations, engine checks, process runner |
| `client/` | React UI |

## Develop

```bash
npm run dev                        # builds shared, then the API server with reload
npm run dev --workspace client     # UI on http://127.0.0.1:5173 (proxies /api)
npm run check                      # typecheck + lint + tests
```

## How it stays safe

- Listens on 127.0.0.1 only and rejects other Host headers.
- Write requests need a same-origin `Origin` and a per-launch token.
- External programs run with argument arrays, never through a shell, with timeouts and output caps.
- Bot settings are validated against the shared schemas before they are saved.
- SQL is parameterised; schema changes only through numbered migrations, which never drop tables.
- No API keys are stored.
