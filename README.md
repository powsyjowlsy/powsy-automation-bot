# Powsy Automation Bot

A local app that turns raw videos into edited, captioned and scheduled social posts. Seven bots do the work: Loader, Video Editor, RVS Revise, SEO Caption, Scheduler, Bot Manager and Posting.

It runs on your own computer (Windows or macOS) and uses no paid API keys, only:

- **Claude Code** signed in with your **Claude Pro** account (`claude -p`). The default AI engine.
- **Antigravity CLI** signed in with your **Google AI Pro** account (`agy -p`). Gemini watches and listens to each video through it, so the SEO bot knows what is said (Taglish included) and what is on screen. Optional: without it, Claude looks at still frames instead and hears nothing. Gemini CLI no longer accepts Google AI Pro sign-ins, so it is not used.
- **FFmpeg**, for checking videos, pulling out audio and, later, editing.
- **Claude in Chrome**, for uploading posts ("Hand to Claude").

> Status: prototype, phase 2 of 5. The pipeline runs on the server: upload, Loader checks, Gemini listening, SEO captions, Scheduler, Bot Manager audit and the Hand to Claude package, with a live Bot log. Video Editor and RVS Revise pass clips through unchanged until phase 5. The canvas and settings windows arrive in phase 3.

No AI model runs on your computer. All AI work goes through your Claude Pro and Google AI Pro subscriptions.

## Requirements

| Tool | Notes |
| --- | --- |
| Node.js 22.13 or newer (LTS). No C++ build tools needed | https://nodejs.org |
| FFmpeg and ffprobe on your PATH | macOS: `brew install ffmpeg`. Windows: `winget install Gyan.FFmpeg` |
| Claude Code, signed in with your Pro account | Use the native installer: https://code.claude.com/docs/en/setup. On Windows the app needs `claude.exe`; the npm `.cmd` shim is not supported |
| Antigravity CLI (optional) | Install from https://antigravity.google/docs/cli/install, then sign in once with `agy login`. Once signed in, Gemini is used straight away: its first real call is the test, and if it fails Claude takes over until you fix it and press **Check again**. Keep **Use AI Credits** off in Antigravity's settings: the app won't call agy unless `~/.gemini/config/config.json` says it is off |
| Claude in Chrome extension | Needed for posting |

**Do not set `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_API_KEY`.** Any of them switches a CLI from your subscription to pay-per-use API billing. The app refuses to run bots while one is set, and never passes them to child processes.

## Run it

```bash
npm install
npm run build
npm start
```

Then open http://127.0.0.1:4317. The AI Engines card shows anything that still needs fixing. **Check again** re-runs the checks without using any quota; **Test Gemini** sends Antigravity one short prompt, if you want to know it works before a batch.

Settings, via environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `POWSY_PORT` | `4317` | Port on 127.0.0.1 |
| `POWSY_DATA_DIR` | `./data` | Database and media (git-ignored) |
| `POWSY_MAX_UPLOAD_MB` | `4096` | Largest video the app accepts |

## How a batch runs

1. **Upload.** `POST /api/videos?name=clip.mp4` with the raw file as the body. The file streams to `data/staging`, is hashed (the same file twice is refused), and must be a format the Loader accepts and that ffprobe confirms.
2. **Run everything.** `POST /api/batches` takes every queued video, or the `videoIds` you send. Stages run in order: Loader (16 kHz mono WAV), SEO (Gemini watches the video, then Claude writes captions), Scheduler, Bot Manager audit. In step-by-step mode the batch waits after each stage for `POST /api/batches/:id/continue`.
3. **Hand to Claude.** When the audit passes, `GET /api/batches/:id/handoff` returns the copy-paste package for Claude in Chrome. `POST /api/batches/:id/handed` marks those posts as handed over.

The Bot log streams live at `GET /api/log/stream` (server-sent events; reconnecting resumes where it left off).

**Quota.** Every AI call, retries included, counts against the batch's AI call budget (Bot Manager, `maxCliCallsPerBatch`) and is recorded with its token counts. A usage limit parks the job until the limit resets instead of retrying. Measured on 2026-12-21: one Gemini call on a 14-second 720p clip took about 2 minutes and 69k input tokens; one Claude caption call took about 9 seconds and 10k input tokens. Longer clips cost Gemini more.

## Layout

| Folder | What's in it |
| --- | --- |
| `shared/` | Zod schemas, types and defaults for every bot's settings and every message between server and client. The bot registry lives here |
| `server/` | Fastify API, SQLite migrations, engine checks, process runner, media intake, the bots, the job queue and the Bot log stream |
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
