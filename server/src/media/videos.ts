import {
  MediaUnderstandingSchema,
  PlatformSchema,
  TranscriptSourceSchema,
  VideoStatusSchema,
  type MediaUnderstanding,
  type Platform,
  type Transcript,
  type TranscriptSource,
  type VideoAsset,
  type VideoStatus,
} from "@powsy/shared";
import { z } from "zod";
import type { Db } from "../db/database.js";

const VideoRowSchema = z.object({
  id: z.string(),
  original_name: z.string(),
  sha256: z.string(),
  stored_path: z.string(),
  audio_path: z.string().nullable(),
  duration_ms: z.number().int().nullable(),
  width: z.number().int().nullable(),
  height: z.number().int().nullable(),
  size_bytes: z.number().int(),
  batch_tag: z.string().nullable(),
  status: VideoStatusSchema,
  note: z.string().nullable(),
  created_at: z.string(),
});

const VIDEO_COLUMNS =
  "id, original_name, sha256, stored_path, audio_path, duration_ms, width, height, size_bytes, batch_tag, status, note, created_at";

export interface StoredVideo extends VideoAsset {
  /** The creator's own note: context, product names, or pasted subtitles. */
  readonly note: string | null;
}

function toVideo(raw: unknown): StoredVideo {
  const r = VideoRowSchema.parse(raw);
  return {
    id: r.id,
    originalName: r.original_name,
    sha256: r.sha256,
    storedPath: r.stored_path,
    audioPath: r.audio_path,
    durationMs: r.duration_ms,
    width: r.width,
    height: r.height,
    sizeBytes: r.size_bytes,
    batchTag: r.batch_tag,
    status: r.status,
    createdAt: r.created_at,
    note: r.note,
  };
}

export interface NewVideo {
  readonly id: string;
  readonly originalName: string;
  readonly sha256: string;
  readonly storedPath: string;
  readonly sizeBytes: number;
  readonly durationMs: number | null;
  readonly width: number | null;
  readonly height: number | null;
  readonly batchTag: string | null;
}

/** Inserts a new video as "queued". Throws on a duplicate sha256 (UNIQUE). */
export function insertVideo(db: Db, v: NewVideo, now: Date): StoredVideo {
  const at = now.toISOString();
  db.prepare(
    `INSERT INTO videos (id, original_name, sha256, stored_path, size_bytes, duration_ms, width, height, status, batch_tag, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
  ).run(v.id, v.originalName, v.sha256, v.storedPath, v.sizeBytes, v.durationMs, v.width, v.height, v.batchTag, at, at);
  const created = getVideo(db, v.id);
  if (created === null) throw new Error("The new video row was not found after inserting it.");
  return created;
}

export function getVideo(db: Db, id: string): StoredVideo | null {
  const raw = db.prepare(`SELECT ${VIDEO_COLUMNS} FROM videos WHERE id = ?`).get(id);
  return raw === undefined ? null : toVideo(raw);
}

export function findVideoBySha(db: Db, sha256: string): StoredVideo | null {
  const raw = db.prepare(`SELECT ${VIDEO_COLUMNS} FROM videos WHERE sha256 = ?`).get(sha256);
  return raw === undefined ? null : toVideo(raw);
}

/** Newest first, at most `limit` (1..1000). */
export function listVideos(db: Db, limit = 500): StoredVideo[] {
  const safe = Math.min(1000, Math.max(1, Math.trunc(limit)));
  return db.prepare(`SELECT ${VIDEO_COLUMNS} FROM videos ORDER BY created_at DESC, id DESC LIMIT ?`).all(safe).map(toVideo);
}

export function setVideoStatus(db: Db, id: string, status: VideoStatus, now: Date): void {
  db.prepare("UPDATE videos SET status = ?, updated_at = ? WHERE id = ?").run(status, now.toISOString(), id);
}

export function setVideoAudio(db: Db, id: string, audioPath: string, now: Date): void {
  db.prepare("UPDATE videos SET audio_path = ?, updated_at = ? WHERE id = ?").run(audioPath, now.toISOString(), id);
}

export function setVideoNote(db: Db, id: string, note: string | null, now: Date): boolean {
  const res = db.prepare("UPDATE videos SET note = ?, updated_at = ? WHERE id = ?").run(note, now.toISOString(), id);
  return Number(res.changes) === 1;
}

/* ---------- Transcripts (what the AI saw and heard) ---------- */

const TranscriptRowSchema = z.object({
  video_id: z.string(),
  source: TranscriptSourceSchema,
  language: z.string(),
  text: z.string(),
  on_screen: z.string().nullable(),
  created_at: z.string(),
});

export function saveTranscript(db: Db, videoId: string, source: TranscriptSource, u: MediaUnderstanding, now: Date): void {
  const clean = MediaUnderstandingSchema.parse(u);
  db.prepare(
    `INSERT INTO video_transcripts (video_id, source, language, text, on_screen, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(video_id) DO UPDATE SET source = excluded.source, language = excluded.language, text = excluded.text,
       on_screen = excluded.on_screen, created_at = excluded.created_at`,
  ).run(videoId, source, clean.language, clean.transcript, clean.onScreen, now.toISOString());
}

export function getTranscript(db: Db, videoId: string): Transcript | null {
  const raw = db.prepare("SELECT video_id, source, language, text, on_screen, created_at FROM video_transcripts WHERE video_id = ?").get(videoId);
  if (raw === undefined) return null;
  const r = TranscriptRowSchema.parse(raw);
  return { videoId: r.video_id, source: r.source, language: r.language, text: r.text, onScreen: r.on_screen, createdAt: r.created_at };
}

/* ---------- Captions ---------- */

export interface StoredCaption {
  readonly videoId: string;
  readonly platform: Platform;
  readonly caption: string;
  readonly hashtags: string[];
}

const CaptionRowSchema = z.object({ video_id: z.string(), platform: PlatformSchema, caption: z.string(), hashtags_json: z.string() });

function toCaption(raw: unknown): StoredCaption {
  const r = CaptionRowSchema.parse(raw);
  const tags = z.array(z.string()).safeParse(JSON.parse(r.hashtags_json));
  return { videoId: r.video_id, platform: r.platform, caption: r.caption, hashtags: tags.success ? tags.data : [] };
}

export function saveCaption(db: Db, c: StoredCaption, now: Date): void {
  db.prepare(
    `INSERT INTO captions (video_id, platform, caption, hashtags_json, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(video_id, platform) DO UPDATE SET caption = excluded.caption, hashtags_json = excluded.hashtags_json, created_at = excluded.created_at`,
  ).run(c.videoId, c.platform, c.caption, JSON.stringify(c.hashtags), now.toISOString());
}

export function captionsFor(db: Db, videoId: string): StoredCaption[] {
  return db.prepare("SELECT video_id, platform, caption, hashtags_json FROM captions WHERE video_id = ? ORDER BY platform").all(videoId).map(toCaption);
}
