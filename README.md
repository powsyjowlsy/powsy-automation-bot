# Powsy Automation Bot

Powsy is a free app that turns your short videos into edited, captioned and scheduled social posts. It runs on your own PC, and seven bots do the work: Loader, Video Editor, RVS Revise, SEO Caption, Scheduler, Bot Manager and Posting. The last step, uploading, is done by Claude in Chrome.

The first part of this page is for using Powsy. The part for developers starts at [For developers](#for-developers).

> Status: prototype. There is no public download of the installer yet. On a Mac, Powsy only runs from the source code.

## What you need

- A Windows 10 or 11 PC (64-bit).
- A paid Claude plan. Claude does the reviewing and writes the captions.
- Optional: a Google AI plan. With it, Gemini watches and hears your videos, so the captions can use what is said (Taglish included). Without it, Claude looks at still pictures from the video and hears nothing.
- Google Chrome with the Claude in Chrome extension, for posting.
- An internet connection.

You pay Anthropic and Google directly. Powsy is free, and its work uses up the quota of your plans. Powsy is an independent app: Anthropic and Google did not make or approve it. See [LICENSE](LICENSE) for what you may do with it.

You do not need to install Node.js. Powsy brings its own.

## Install

1. Open `Powsy-Setup-<version>.exe`.
2. Accept the licence and click through. It installs for you only and does not ask for an administrator password. You can tick the box for a desktop icon.
3. Leave **Open Powsy** ticked on the last page.

Windows shows a warning on a downloaded copy because the installer isn't signed. A PC with Smart App Control turned on will block it, and Powsy can't be installed there.

## Open it

Start **Powsy Automation Bot** from the Start menu. Powsy starts and shows its page in your browser. The first start can take a little longer.

While Powsy runs, it has a small icon by the clock. If you don't see it, press the arrow next to the clock. Right-click the icon for:

- **Open Powsy**: shows the page again. Double-clicking the icon does the same.
- **Show log**: opens a text file of what Powsy did, useful when something goes wrong.
- **Quit**: stops Powsy.

Closing the browser tab does not stop Powsy. Use **Quit**. Work that was running when you quit goes on the next time you open Powsy. Work that was paused, or waiting for you to press **Continue**, stays that way. A video that was still uploading has to be added again.

## Set up and sign in

Open **AI Engines** in Powsy. It shows what is missing.

1. For each tool that is missing, press its button: **Install Claude Code**, **Install FFmpeg** and, if you have a Google AI plan, **Install Antigravity**. FFmpeg is the program that edits the videos. A window opens for each install; read and answer its questions yourself. If your PC can't install it this way, there is a link to the official page instead of a button.
2. Press **Sign in to Claude Code** (and **Sign in to Antigravity** for Gemini). The maker's own sign-in opens. Powsy never sees your password.
3. Turn off **Usage credits** (also called extra usage) at https://claude.ai/settings/usage. Powsy won't call Claude while they are on.
4. For Gemini, turn off paid credits: press Start, type Terminal, press Enter, type `agy`, press Enter, type `/config`, press Enter, and turn **Use AI Credits** off. Powsy won't call Gemini while it is on.
5. Install the Claude in Chrome extension and sign in to it.
6. Press **Check again**.

Powsy refuses to run its bots while `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_API_KEY` is set on your PC, because those are billed per use and not by your plan.

## Update

There are no automatic updates. Run the installer of the new version. It asks to close Powsy if it is open. Your videos, settings and sign-in stay.

## Uninstall

In Windows, open **Settings**, then **Apps**, then **Installed apps**, and uninstall **Powsy Automation Bot**.

This removes the program. These stay on your PC:

- The folder `%LOCALAPPDATA%\Powsy Automation Bot`, with your videos (original and edited), your settings, your Claude sign-in and the logs. Installing Powsy again picks them up.
- Claude Code, Antigravity and FFmpeg. Uninstall them on their own if you no longer want them.
- Gemini's sign-in, which is shared with the Antigravity app and its editor extensions.

Never share the data folder. It holds your sign-in.

### Remove your data by hand

This can't be undone.

1. If you want to sign out of Claude, do it before uninstalling: open **AI Engines** and press **Disconnect**. If Powsy is already uninstalled, install it again first. Do this if the PC goes to someone else.
2. Uninstall Powsy.
3. Copy any finished videos you want to keep. They are in `data\edited` inside the folder.
4. Press the Windows key and R, type `%LOCALAPPDATA%`, press Enter, and delete the folder `Powsy Automation Bot`.

## For developers

The app is a local Fastify server with a React page. It uses no paid API keys, only:

- **Claude Code** on your Claude plan (`claude -p`). The default AI engine.
- **Antigravity CLI** on your Google AI plan (`agy -p`). Gemini watches and listens to each video through it, so the SEO bot knows what is said (Taglish included) and what is on screen. Optional: without it, Claude looks at still frames instead and hears nothing. Gemini CLI no longer accepts personal Google AI plans, so it is not used.
- **FFmpeg**, for checking videos, pulling out audio and editing them. Drawing captions needs a build with the `ass` filter, and converting HDR clips one with `zscale` and `tonemap`; without them that step is skipped with a note.
- **Claude in Chrome**, for uploading posts ("Hand to Claude").

> Status: prototype. All the stages run: upload, Loader checks, editing, review, Gemini listening, SEO captions, Scheduler, Bot Manager audit and the Hand to Claude package, with a live Bot log. Uploading to the platforms is done by Claude in Chrome.

No AI model runs on your computer. All AI work goes through your Claude plan and your Google AI plan.

## Requirements to run from source

| Tool | Notes |
| --- | --- |
| Node.js 22.13 or newer (LTS). No C++ build tools needed | https://nodejs.org |
| FFmpeg and ffprobe on your PATH | macOS: `brew install ffmpeg`. Windows: `winget install Gyan.FFmpeg.Essentials` |
| Claude Code | Use the native installer: https://code.claude.com/docs/en/setup. On Windows the app needs `claude.exe`; the npm `.cmd` shim is not supported. Keep **Usage credits** (also called extra usage) off at https://claude.ai/settings/usage: the app won't call Claude while they are on, and says so when it can't check |
| Antigravity CLI (optional) | Install from https://antigravity.google/docs/cli/install. Once signed in, Gemini is used straight away: its first real call is the test, and if it fails Claude takes over until you fix it and press **Check again**. Keep **Use AI Credits** off in Antigravity's settings: the app won't call agy unless `~/.gemini/config/config.json` says it is off |
| Claude in Chrome extension | Needed for posting |

**Do not set `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` or `GOOGLE_API_KEY`.** Any of them switches a CLI from your Claude plan or your Google AI plan to pay-per-use API billing. The app refuses to run bots while one is set, and never passes them to child processes.

## Run from source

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

All 17 fonts are free to use under the SIL Open Font License. The licence texts are in `server/fonts/licences`, and those of the five built-in fonts also in the installed `THIRD-PARTY-NOTICES.txt`.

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
| `packaging/` | The Windows launcher and the installer build |

## Develop

```bash
npm run dev                        # builds shared, then the API server with reload
npm run dev --workspace client     # UI on http://127.0.0.1:5173 (proxies /api)
npm run check                      # typecheck + lint + tests
npm run check:media                # editing checks on made-up clips, with your FFmpeg
npm run check:media -- --only preview   # only the checks with this word in their name
```

## Build the Windows installer

Needs Windows, Inno Setup 6.7 (`winget install JRSoftware.InnoSetup`) and a network connection.

```bash
npm run package:windows
```

The result is `packaging/out/Powsy-Setup-<version>.exe`. The CI job "Windows installer" builds it, installs it, installs over it and uninstalls it on a GitHub build machine, and uploads nothing. Its script, `packaging/windows/check-installer.ps1`, refuses to run anywhere else.

The installed app keeps its data in `%LOCALAPPDATA%\Powsy Automation Bot\data` and uses the first free port from 4317 to 4326. A copy run from source uses `./data` and port 4317.

## How it stays safe

- Listens on 127.0.0.1 only and rejects other Host headers.
- Write requests need a same-origin `Origin` and a per-launch token.
- External programs run with argument arrays, timeouts and output caps, not through a shell. Only the windows for signing in and installing a tool need one: their commands are fixed, and nothing from the page or from a video goes into them.
- Bot settings are validated against the shared schemas before they are saved.
- SQL is parameterised; schema changes only through numbered migrations, which never drop tables.
- No API keys are stored.
