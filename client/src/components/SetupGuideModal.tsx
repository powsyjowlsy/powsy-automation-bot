import { useRef, type ReactElement } from "react";
import { useAppStore } from "../store/useAppStore";
import { Modal, useModalClose } from "./Modal";

function Code({ children }: { readonly children: string }): ReactElement {
  return <code translate="no">{children}</code>;
}

function OpenEnginesButton({ onPress }: { readonly onPress: () => void }): ReactElement {
  const close = useModalClose();
  return (
    <button
      type="button"
      className="button"
      aria-haspopup="dialog"
      onClick={() => {
        onPress();
        close();
      }}
    >
      Open AI Engines
    </button>
  );
}

export function SetupGuideModal({ onClosed }: { readonly onClosed: () => void }): ReactElement {
  const setOpenModal = useAppStore((s) => s.setOpenModal);
  const enginesNext = useRef(false);
  return (
    <Modal
      title="Setup guide"
      onClosed={() => {
        onClosed();
        // After onClosed, which clears the open modal, so the engines modal is what stays.
        if (enginesNext.current) setOpenModal({ kind: "engines" });
      }}
    >
      <div className="modal-body help-body">
        <p>Powsy uses your Claude Pro and Google AI Pro subscriptions through their own apps. It never uses paid API keys.</p>
        <ol className="help-list">
          <li>
            Claude Code: install it, open a terminal, run <Code>claude</Code> and sign in with your Claude Pro account.
          </li>
          <li>
            Antigravity CLI (optional, for Gemini): install it from antigravity.google, run <Code>agy login</Code> and sign in with your Google AI Pro account. Without it, Claude looks at still frames and can&apos;t hear speech.
          </li>
          <li>Keep Antigravity&apos;s Use AI Credits setting off, so Gemini only uses your Google AI Pro quota. Powsy won&apos;t call Gemini while it is on.</li>
          <li>
            FFmpeg: on Windows run <Code>winget install Gyan.FFmpeg</Code>; on a Mac run <Code>brew install ffmpeg</Code>. Then restart Powsy.
          </li>
          <li>
            Don&apos;t set <Code>ANTHROPIC_API_KEY</Code>, <Code>GEMINI_API_KEY</Code> or <Code>GOOGLE_API_KEY</Code>. Powsy won&apos;t start a batch while one is set.
          </li>
          <li>Claude in Chrome: install the extension and sign in, for Hand to Claude.</li>
          <li>Open AI Engines and press Check again. Test Gemini sends one short prompt to check Gemini works.</li>
        </ol>
      </div>
      <div className="modal-foot help-foot">
        <OpenEnginesButton
          onPress={() => {
            enginesNext.current = true;
          }}
        />
      </div>
    </Modal>
  );
}
