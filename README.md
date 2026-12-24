# Powsy Automation Bot

A local app that turns raw videos into edited, captioned and scheduled social posts. Seven bots do the work: Loader, Video Editor, RVS Revise, SEO Caption, Scheduler, Bot Manager and Posting.

It runs on your own computer (Windows or macOS) and uses no paid API keys, only:

- **Claude Code** on your Claude plan (`claude -p`). The default AI engine.
- **Antigravity CLI** on your Google AI plan (`agy -p`). Gemini watches and listens to each video through it, so the SEO bot knows what is said (Taglish included) and what is on screen. Optional: without it, Claude looks at still frames instead and hears nothing. Gemini CLI no longer accepts personal Google AI plans, so it is not used.
- **FFmpeg**, for checking videos, pulling out audio and editing them. Drawing captions needs a build with the `ass` filter, and converting HDR clips one with `zscale` and `tonemap`; without them that step is skipped with a note.
- **Claude in Chrome**, for uploading posts ("Hand to Claude").

> Status: prototype. All the stages run: upload, Loader checks, editing, review, Gemini listening, SEO captions, Scheduler, Bot Manager audit and the Hand to Claude package, with a live Bot log. Uploading to the platforms is done by Claude in Chrome.

No AI model runs on your computer. All AI work goes through your Claude plan and your Google AI plan.

## Before you start

You need a paid Claude plan. A Google AI plan is optional: with it, Gemini watches and hears your videos. You pay Anthropic and Google directly. Powsy is free, and its work uses up the quota of your plans.

Powsy is an independent app. Anthropic and Google did not make or approve it.

## Requirements

| Tool | Notes |
| --- | --- |
| Node.js 22.13 or newer (LTS). No C++ build tools needed | https://nodejs.org |
| FFmpeg and ffprobe on your PATH | macOS: `brew install ffmpeg`. Windows: `winget install Gyan.FFmpeg` |
| Claude Code | Use the native installer: https://code.claude.com/docs/en/setup. On Windows the app needs `claude.exe`; the npm `.cmd` shim is not supported. Keep **Usage credits** (also called extra usage) off at https://claude.ai/settings/usage: the app won't call Claude while they are on, and says so when it can't check |
| Antigravity CLI (optional) | Install from https://antigravity.google/docs/cli/install. Once signed in, Gemini is used straight away: its first real call is the test, and if it fails Claude takes over until you fix it and press **Check again**. Keep **Use AI Credits** off in Antigravity's settings: the app won't call agy unless `~/.gemini/config/config.json` says it is off |
| Claude in Chrome extension | Needed for posting |

**Do not set `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_API_KEY`.** Any of them switches a CLI from your Claude plan or your Google AI plan to pay-per-use API billing. The app refuses to run bots while one is set, and never passes them to child processes.

## Run it

```bash
npm install
npm run build
npm start
```

Then open http://127.0.0.1:4317, open **AI Engines** and press **Sign in to Claude Code** (and **Sign in to Antigravity** for Gemini). The tool's own sign-in opens in a window; Powsy never sees your password. It keeps its own Claude sign-in in the data folder, so your normal Claude Code sign-in is not changed. Gemini's sign-in is shared with the Antigravity app and its editor extensions. Never share your Powsy data folder. It holds your sign-in.

The AI Engines card shows anything that still needs fixing. **Check again** re-runs the checks without using any quota; **Test Gemini** sends Antigravity one short prompt, if you want to know it works before a batch.

Settings, via environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `POWSY_PORT` | `4317` | Port on 127.0.0.1 |
| `POWSY_DATA_DIR` | `./data` | Database and media (git-ignored) |
| `POWSY_MAX_UPLOAD_MB` | `4096` | Largest video the app accepts |

## What the Video Editor does

For each video it makes a new MP4 in `data/edited`. Your original file is never changed, and the app keeps every finished clip.

- Cuts quiet parts (by default, stretches under -35 dB that last 0.6 seconds or more). A clip that is mostly quiet is left uncut.
- Fits the picture to 1080 x 1920 at 30 fps. Wide and square videos keep their whole picture, over a blurred copy of it.
- Evens out the loudness (by default to -14 LUFS). An almost silent clip is left alone.
- Optionally adds your watermark image, and draws captions on the video (see below).

Size, frame rate, cuts, loudness, watermark and captions are set in the bot's settings. With editing off, the original file goes on unchanged.

RVS Revise then reviews the clip: Claude looks at still frames, or Gemini watches it, depending on the engine you pick. It can send the clip back to be edited again (up to 2 times by default) with softer or no cuts, a later start or no captions. A clip that still has a problem is reported by the audit, as a warning or, if you choose Block posting, as something to fix first.

### Captions and fonts

Captions are off by default. Turn on **Burn captions into the clip** in the Video Editor's settings to use them. Gemini then listens for the timing, which uses one more AI call per video. It times whole lines, so there are no word-by-word effects.

- Pick a look, text size, position, font and animation (fade, pop or slide up). A short preview shows them on a made-up picture, using your FFmpeg and no AI call.
- Montserrat, Poppins, Anton, Bebas Neue and Inter come with the app. **More fonts** has 12 more from Google Fonts. A font is only downloaded when you press **Download**, is checked before it is used, and is kept in the `fonts` folder of your data folder.
- If the font you saved is not on the computer, captions use Montserrat and the app says so.

All 17 fonts are free to use under the SIL Open Font License. The licence texts are in `server/fonts/licences`.

## How a batch runs

1. **Upload.** `POST /api/videos?name=clip.mp4` with the raw file as the body. The file streams to `data/staging`, is hashed (the same file twice is refused), and must be a format the Loader accepts and that ffprobe confirms.
2. **Run everything.** `POST /api/batches` takes every queued video, or the `videoIds` you send. Stages run in order: Loader (16 kHz mono WAV), Video Editor (FFmpeg), RVS Revise (one AI review per edit), SEO (Gemini watches the original video, then Claude writes captions), Scheduler, Bot Manager audit. In step-by-step mode the batch waits after each stage for `POST /api/batches/:id/continue`.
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
npm run check:media                # editing checks on made-up clips, with your FFmpeg
npm run check:media -- --only preview   # only the checks with this word in their name
```

## How it stays safe

- Listens on 127.0.0.1 only and rejects other Host headers.
- Write requests need a same-origin `Origin` and a per-launch token.
- External programs run with argument arrays, never through a shell, with timeouts and output caps.
- Bot settings are validated against the shared schemas before they are saved.
- SQL is parameterised; schema changes only through numbered migrations, which never drop tables.
- No API keys are stored.
