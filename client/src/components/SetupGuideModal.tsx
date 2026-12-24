import { useRef, type ReactElement } from "react";
import { useAppStore } from "../store/useAppStore";
import { AppVersion } from "./AppVersion";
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
        <p>
          You need a paid Claude plan. A Google AI plan is optional: with it, Gemini watches and hears your videos. You pay Anthropic and Google directly. Powsy is free, and its work uses up the quota of your plans.
        </p>
        <p>Powsy is an independent app. Anthropic and Google did not make or approve it.</p>
        <ol className="help-list">
          <li>Claude Code: open AI Engines and press Install Claude Code. If that button is not there, install it as code.claude.com/docs/en/setup shows.</li>
          <li>Antigravity (optional, for Gemini): press Install Antigravity there, or install it as antigravity.google/docs/cli/install shows. Without it, Claude looks at still frames and can&apos;t hear speech.</li>
          <li>
            FFmpeg: press Install FFmpeg there. Or type it in a terminal: <Code>winget install Gyan.FFmpeg.Essentials</Code> on Windows, <Code>brew install ffmpeg</Code> on a Mac.
          </li>
          <li>In AI Engines, press Sign in to Claude Code. For Gemini, press Sign in to Antigravity. A window opens; finish signing in there.</li>
          <li>For Claude, turn off Usage credits (also called extra usage) at claude.ai/settings/usage. Powsy won&apos;t call Claude while they are on.</li>
          <li>
            For Gemini, turn off paid credits. Open a terminal (on Windows, press Start, type Terminal and press Enter). Type <Code>agy</Code> and press Enter. Type <Code>/config</Code> and press Enter, turn Use AI Credits off, then close the terminal. Powsy won&apos;t call Gemini while it is on.
          </li>
          <li>
            Don&apos;t set <Code>ANTHROPIC_API_KEY</Code>, <Code>GEMINI_API_KEY</Code> or <Code>GOOGLE_API_KEY</Code>. Powsy won&apos;t start a batch while one is set.
          </li>
          <li>Claude in Chrome: install the extension and sign in, for Hand to Claude.</li>
          <li>In AI Engines, press Check again. Test Gemini sends one short prompt to check Gemini works.</li>
        </ol>
        <p>Never share your Powsy data folder. It holds your sign-in.</p>
        <AppVersion />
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
