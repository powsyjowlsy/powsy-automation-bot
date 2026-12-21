import type { ReactElement } from "react";
import { DropZone } from "./DropZone";
import { UploadQueue } from "./UploadQueue";
import { VideoList } from "./VideoList";

export function VideosCard(): ReactElement {
  return (
    <section className="card" aria-labelledby="videos-title">
      <div className="card-head">
        <h2 id="videos-title">Videos</h2>
      </div>
      <div className="stack">
        <DropZone />
        <UploadQueue />
        <VideoList />
      </div>
    </section>
  );
}
