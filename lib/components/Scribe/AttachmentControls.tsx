import { useCallback, useRef, useSyncExternalStore } from "react";
import type { Editor } from "@tiptap/core";
import type { ScribeAttachmentOptions } from "../../attachments";
import {
  getScribeAttachmentState,
  dismissScribeAttachmentError,
  subscribeScribeAttachmentUploads,
} from "./extension/attachment";

export const AttachmentControls = ({
  editor,
  options,
  editable,
}: {
  editor: Editor;
  options?: ScribeAttachmentOptions;
  editable: boolean;
}) => {
  const input = useRef<HTMLInputElement>(null);
  const subscribe = useCallback(
    (listener: () => void) => subscribeScribeAttachmentUploads(editor, listener),
    [editor],
  );
  const getSnapshot = useCallback(() => getScribeAttachmentState(editor), [editor]);
  const { pending, error } = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  if (!editable || (!options?.upload && !pending.length && !error)) return null;
  return (
    <div className="scribe-attachment-controls">
      {error ? (
        <div role="alert">
          {error}{" "}
          <button type="button" onClick={() => dismissScribeAttachmentError(editor)}>
            Dismiss
          </button>
        </div>
      ) : null}
      {options?.upload ? (
        <>
          <button
            type="button"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => input.current?.click()}
          >
            Attach files
          </button>
          <input
            ref={input}
            hidden
            type="file"
            multiple
            accept={options.accept}
            aria-label="Choose attachments"
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              if (files.length) editor.commands.uploadAttachments(files);
              event.currentTarget.value = "";
            }}
          />
        </>
      ) : null}
      {pending.length ? (
        <ul aria-label="Attachment uploads">
          {pending.map((upload) => (
            <li key={upload.uploadId}>
              <span className="scribe-attachment-upload-name">{upload.name}</span>
              {upload.phase === "uploading" ? (
                <>
                  <progress
                    max={1}
                    value={upload.progress}
                    aria-label={`Uploading ${upload.name}`}
                  />
                  <span role="status">{Math.round(upload.progress * 100)}%</span>
                </>
              ) : (
                <>
                  <span role="alert">{upload.error || "Upload failed"}</span>
                  <button
                    type="button"
                    onClick={() => editor.commands.retryAttachmentUpload(upload.uploadId)}
                  >
                    Retry
                  </button>
                </>
              )}
              <button
                type="button"
                aria-label={`Cancel upload of ${upload.name}`}
                onClick={() => editor.commands.cancelAttachmentUpload(upload.uploadId)}
              >
                Cancel
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
};
