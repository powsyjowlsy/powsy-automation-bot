import type { ReactElement } from "react";
import { AppVersion } from "./AppVersion";
import { Modal } from "./Modal";

export function HowToUseModal({ onClosed }: { readonly onClosed: () => void }): ReactElement {
  return (
    <Modal title="How to use" onClosed={onClosed}>
      <div className="modal-body help-body">
        <ol className="help-list">
          <li>Drop your videos anywhere on the page, or press Choose videos in the Videos card. MP4, MOV and WebM work by default.</li>
          <li>Open a bot to change its settings: click it in the Office or the Canvas, or use its button in the bot list.</li>
          <li>Press Run everything. The Loader checks each video, the Video Editor cuts quiet parts and fits it to 9:16, RVS Revise reviews the edit, Gemini watches and listens to the video, Claude writes the captions, the Scheduler picks the times, and the Bot Manager checks everything.</li>
          <li>Watch the bots work in the Office or the Canvas, and follow each step in the Bot log.</li>
          <li>When the batch is done and the audit passes, press Hand to Claude. Copy the prompt into Claude in Chrome; it uploads and schedules each post and asks you before any sign-in, payment or new terms.</li>
          <li>After Claude has uploaded them, press Mark as handed so the posts aren&apos;t offered again.</li>
        </ol>
        <p className="muted">A video usually takes 3 AI calls on your Claude plan or your Google AI plan, plus one for each re-edit. The Bot Manager stops a batch at its AI call budget (40 by default). Your original videos are never changed.</p>
        <AppVersion />
      </div>
    </Modal>
  );
}
