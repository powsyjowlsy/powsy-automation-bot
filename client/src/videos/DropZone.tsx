import { useRef, useState, type DragEvent, type ReactElement } from "react";
import { UploadIcon } from "../icons";
import { useAppStore } from "../store/useAppStore";

export function DropZone(): ReactElement {
  const enqueueUploads = useAppStore((s) => s.enqueueUploads);
  const formats = useAppStore((s) => s.acceptedFormats);
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    e.preventDefault();
    setOver(false);
    const files = [...e.dataTransfer.files];
    if (files.length > 0) enqueueUploads(files);
  };

  return (
    <div
      className={over ? "dropzone dropzone-over" : "dropzone"}
      onDragOver={(e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        if (!over) setOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setOver(false);
      }}
      onDrop={onDrop}
    >
      <UploadIcon className="icon dropzone-icon" />
      <p className="dropzone-title">Drop videos here</p>
      <p className="muted small">{formats === null ? "Videos up to the size limit." : `${formats.join(", ")} files. One or many.`}</p>
      <button
        type="button"
        className="button button-secondary"
        onClick={() => {
          input.current?.click();
        }}
      >
        Choose videos
      </button>
      <input
        ref={input}
        className="visually-hidden"
        type="file"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        accept={formats === null ? "video/*" : formats.join(",")}
        onChange={(e) => {
          const files = e.target.files === null ? [] : [...e.target.files];
          if (files.length > 0) enqueueUploads(files);
          // Lets the same file be picked again after a refusal.
          e.target.value = "";
        }}
      />
    </div>
  );
}
