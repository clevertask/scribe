import type { Editor, Extensions, Range } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  isScribeAttachment,
  pickScribeAttachment,
  type ScribeAttachmentOptions,
} from "../../../../attachments";
import { ScribeAttachmentSchema } from "./schema";
import { createAttachmentNodeView } from "./node-view";

export interface ScribePendingAttachment {
  uploadId: string;
  name: string;
  phase: "uploading" | "failed";
  progress: number;
  error?: string;
}

type Upload = ScribePendingAttachment & {
  file: File;
  controller: AbortController;
  cancelUpload: ScribeAttachmentOptions["cancelUpload"];
  previewUrl?: string;
};

const createPreviewUrl = (file: File): string | undefined => {
  if (
    !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
    typeof URL.createObjectURL !== "function" ||
    typeof URL.revokeObjectURL !== "function"
  ) {
    return undefined;
  }
  try {
    return URL.createObjectURL(file);
  } catch {
    // A local thumbnail is optional; uploading still works without one.
    return undefined;
  }
};

const releasePreview = (upload: Upload) => {
  const url = upload.previewUrl;
  if (!url) return;
  upload.previewUrl = undefined;
  URL.revokeObjectURL(url);
};

type UploadMeta = {
  add?: { id: string; pos: number };
  remove?: string;
  refresh?: true;
  inserting?: true;
};
const attachmentUploadsKey = new PluginKey<Map<string, number>>("scribeAttachmentUploads");
const controllers = new WeakMap<Editor, AttachmentController>();
const filePickers = new WeakMap<Editor, () => void>();
const emptySnapshot: { pending: ScribePendingAttachment[]; error: string | undefined } = {
  pending: [],
  error: undefined,
};

class AttachmentController {
  snapshot = emptySnapshot;
  error: string | undefined;
  readonly uploads = new Map<string, Upload>();
  readonly synchronizeViews = new Set<() => void>();
  disposed = false;
  constructor(
    readonly editor: Editor,
    readonly getOptions: () => ScribeAttachmentOptions | undefined,
  ) {}

  notify() {
    this.snapshot = {
      pending: [...this.uploads.values()].map(({ uploadId, name, phase, progress, error }) => ({
        uploadId,
        name,
        phase,
        progress,
        error,
      })),
      error: this.error,
    };
    this.getOptions()?.onPendingChange?.(this.uploads.size);
    if (!this.disposed && !this.editor.isDestroyed) {
      this.editor.view.dispatch(
        this.editor.state.tr.setMeta(attachmentUploadsKey, { refresh: true }),
      );
    }
  }

  start(files: File[], pos: number) {
    if (this.disposed || !this.editor.isEditable || !this.getOptions()?.upload || !files.length)
      return false;
    this.error = undefined;
    for (const file of files) {
      const upload: Upload = {
        uploadId: crypto.randomUUID(),
        name: file.name,
        phase: "uploading",
        progress: 0,
        file,
        controller: new AbortController(),
        cancelUpload: this.getOptions()?.cancelUpload,
        previewUrl: createPreviewUrl(file),
      };
      this.uploads.set(upload.uploadId, upload);
      this.editor.view.dispatch(
        this.editor.state.tr.setMeta(attachmentUploadsKey, { add: { id: upload.uploadId, pos } }),
      );
      void this.run(upload);
    }
    this.notify();
    return true;
  }

  unavailable() {
    const error = new Error("File uploads are unavailable right now.");
    this.error = error.message;
    this.notify();
    this.getOptions()?.onError?.(error);
  }

  async run(upload: Upload) {
    const options = this.getOptions();
    if (!options?.upload) return;
    const controller = upload.controller;
    try {
      const attachment = await options.upload(upload.file, {
        signal: controller.signal,
        uploadId: upload.uploadId,
        onProgress: (fraction) => {
          if (
            controller.signal.aborted ||
            !this.uploads.has(upload.uploadId) ||
            !Number.isFinite(fraction)
          )
            return;
          upload.progress = Math.max(0, Math.min(1, fraction));
          this.notify();
        },
      });
      if (
        this.disposed ||
        this.editor.isDestroyed ||
        controller.signal.aborted ||
        !this.uploads.has(upload.uploadId)
      )
        return;
      if (!isScribeAttachment(attachment))
        throw new Error("The upload service returned invalid attachment metadata.");
      const pos = attachmentUploadsKey.getState(this.editor.state)?.get(upload.uploadId);
      if (pos === undefined || !this.editor.isEditable) {
        this.cancel(upload.uploadId);
        return;
      }
      // insertContentAt maps a block into the original text position; it must not
      // move the user's current caret after a slow upload.
      const inserted = this.editor
        .chain()
        .command(({ tr }) => {
          tr.setMeta(attachmentUploadsKey, { inserting: true });
          return true;
        })
        .insertContentAt(
          pos,
          { type: "attachment", attrs: pickScribeAttachment(attachment) },
          { updateSelection: false },
        )
        .run();
      if (!inserted)
        throw new Error("The file could not be inserted here. Try again or cancel it.");
      releasePreview(upload);
      this.uploads.delete(upload.uploadId);
      this.editor.view.dispatch(
        this.editor.state.tr.setMeta(attachmentUploadsKey, { remove: upload.uploadId }),
      );
      this.notify();
    } catch (cause) {
      if (this.disposed || controller.signal.aborted || !this.uploads.has(upload.uploadId)) return;
      const error = cause instanceof Error ? cause : new Error("The file could not be uploaded.");
      upload.phase = "failed";
      upload.error = error.message;
      this.notify();
      this.getOptions()?.onError?.(error);
    }
  }

  cancel(id: string) {
    const upload = this.uploads.get(id);
    if (!upload) return false;
    upload.controller.abort();
    releasePreview(upload);
    this.uploads.delete(id);
    if (!this.disposed && !this.editor.isDestroyed) {
      this.editor.view.dispatch(this.editor.state.tr.setMeta(attachmentUploadsKey, { remove: id }));
    }
    void Promise.resolve()
      .then(() => upload.cancelUpload?.(id))
      .catch((cause) => {
        this.getOptions()?.onError?.(
          cause instanceof Error
            ? cause
            : new Error("The cancelled upload could not be cleaned up."),
        );
      });
    this.notify();
    return true;
  }

  retry(id: string) {
    const upload = this.uploads.get(id);
    if (
      !upload ||
      upload.phase !== "failed" ||
      !this.editor.isEditable ||
      !this.getOptions()?.upload
    )
      return false;
    upload.controller.abort();
    upload.controller = new AbortController();
    upload.phase = "uploading";
    upload.progress = 0;
    upload.error = undefined;
    this.notify();
    void this.run(upload);
    return true;
  }

  destroy() {
    this.disposed = true;
    [...this.uploads.keys()].forEach((id) => this.cancel(id));
    if (controllers.get(this.editor) === this) controllers.delete(this.editor);
  }
}

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    attachments: {
      uploadAttachments: (files: File[], position?: number) => ReturnType;
      cancelAttachmentUpload: (uploadId: string) => ReturnType;
      retryAttachmentUpload: (uploadId: string) => ReturnType;
    };
  }
}

export const getScribePendingAttachments = (editor: Editor): ScribePendingAttachment[] =>
  [...(controllers.get(editor)?.uploads.values() ?? [])].map(
    ({ uploadId, name, phase, progress, error }) => ({ uploadId, name, phase, progress, error }),
  );

export const subscribeScribeAttachmentUploads = (
  editor: Editor,
  listener: () => void,
): (() => void) => {
  editor.on("transaction", listener);
  return () => {
    editor.off("transaction", listener);
  };
};

export const getScribeAttachmentState = (editor: Editor) =>
  controllers.get(editor)?.snapshot ?? emptySnapshot;

export const synchronizeScribeAttachments = (editor: Editor) => {
  controllers.get(editor)?.synchronizeViews.forEach((synchronize) => synchronize());
};

/** The React controls register their own input, never another editor's picker. */
export const registerScribeAttachmentPicker = (editor: Editor, open: () => void) => {
  filePickers.set(editor, open);
  return () => {
    if (filePickers.get(editor) === open) filePickers.delete(editor);
  };
};

export const canOpenScribeAttachmentPicker = (editor: Editor) => {
  const controller = controllers.get(editor);
  return Boolean(
    !editor.isDestroyed &&
    editor.isEditable &&
    controller &&
    !controller.disposed &&
    controller.getOptions()?.upload &&
    filePickers.has(editor),
  );
};

export const openScribeAttachmentPicker = (editor: Editor, slashRange?: Range) => {
  if (!canOpenScribeAttachmentPicker(editor)) return false;
  if (slashRange && !editor.chain().focus().deleteRange(slashRange).run()) return false;
  // Keep the native chooser in the originating click/key event's user activation.
  filePickers.get(editor)?.();
  return true;
};

export const dismissScribeAttachmentError = (editor: Editor) => {
  const controller = controllers.get(editor);
  if (controller) {
    controller.error = undefined;
    controller.notify();
  }
};

/** For caller-owned editors: replace their schema-only attachment extension with this one. */
export const createScribeAttachmentExtensions = (
  options: ScribeAttachmentOptions | (() => ScribeAttachmentOptions | undefined) | undefined,
): Extensions => {
  const getOptions = typeof options === "function" ? options : () => options;
  return [
    ScribeAttachmentSchema.extend({
      addNodeView() {
        return (props) => {
          const view = createAttachmentNodeView(props, getOptions);
          const controller = controllers.get(this.editor);
          controller?.synchronizeViews.add(view.synchronize);
          return {
            ...view,
            destroy() {
              controller?.synchronizeViews.delete(view.synchronize);
              view.destroy?.();
            },
          };
        };
      },
      addCommands() {
        return {
          uploadAttachments:
            (files, position) =>
            ({ editor, dispatch, tr }) => {
              const controller = controllers.get(editor);
              if (!controller || !editor.isEditable || !getOptions()?.upload || !files.length)
                return false;
              if (dispatch) {
                const anchorId = crypto.randomUUID();
                tr.setMeta(attachmentUploadsKey, {
                  add: { id: anchorId, pos: position ?? tr.selection.from },
                });
                queueMicrotask(() => {
                  if (controller.disposed || editor.isDestroyed) return;
                  const mappedPosition = attachmentUploadsKey.getState(editor.state)?.get(anchorId);
                  if (mappedPosition !== undefined) controller.start(files, mappedPosition);
                  editor.view.dispatch(
                    editor.state.tr.setMeta(attachmentUploadsKey, { remove: anchorId }),
                  );
                });
              }
              return true;
            },
          cancelAttachmentUpload:
            (id) =>
            ({ editor, dispatch }) => {
              const controller = controllers.get(editor);
              if (!controller?.uploads.has(id)) return false;
              if (dispatch) queueMicrotask(() => controller.cancel(id));
              return true;
            },
          retryAttachmentUpload:
            (id) =>
            ({ editor, dispatch }) => {
              const controller = controllers.get(editor);
              if (controller?.uploads.get(id)?.phase !== "failed") return false;
              if (dispatch) queueMicrotask(() => controller.retry(id));
              return true;
            },
        };
      },
      addProseMirrorPlugins() {
        const controller = new AttachmentController(this.editor, getOptions);
        controllers.set(this.editor, controller);
        return [
          new Plugin<Map<string, number>>({
            key: attachmentUploadsKey,
            state: {
              init: () => new Map(),
              apply(tr, previous) {
                const meta = tr.getMeta(attachmentUploadsKey) as UploadMeta | undefined;
                const next = new Map<string, number>();
                for (const [id, position] of previous) {
                  const mapped = tr.mapping.mapResult(position, 1);
                  // A successful block insertion can replace an empty paragraph.
                  // Other files anchored there belong immediately after that block.
                  if (mapped.deleted && !meta?.inserting) {
                    queueMicrotask(() => controller.cancel(id));
                  } else next.set(id, mapped.pos);
                }
                if (meta?.add) next.set(meta.add.id, meta.add.pos);
                if (meta?.remove) next.delete(meta.remove);
                return next;
              },
            },
            props: {
              decorations(state) {
                const positions = attachmentUploadsKey.getState(state);
                const decorations = [...(positions ?? [])].flatMap(([id, pos]) => {
                  const upload = controller.uploads.get(id);
                  if (!upload) return [];
                  return [
                    Decoration.widget(
                      pos,
                      () => {
                        const placeholder = document.createElement("span");
                        placeholder.className = "scribe-attachment-placeholder";
                        placeholder.contentEditable = "false";
                        placeholder.textContent =
                          upload.phase === "failed"
                            ? `[Upload failed: ${upload.name}]`
                            : `[Uploading ${upload.name}…]`;
                        const previewUrl = upload.previewUrl;
                        if (previewUrl) {
                          const image = document.createElement("img");
                          image.className = "scribe-attachment-pending-image";
                          image.alt = `Preview of ${upload.name}`;
                          image.draggable = false;
                          image.addEventListener("error", () => {
                            // A previous widget may finish decoding after a retry redraw.
                            if (
                              upload.previewUrl !== previewUrl ||
                              !controller.editor.view.dom.contains(image)
                            ) {
                              return;
                            }
                            releasePreview(upload);
                            image.remove();
                          });
                          image.src = previewUrl;
                          placeholder.prepend(image);
                        }
                        return placeholder;
                      },
                      { key: `${id}:${upload.phase}`, side: -1 },
                    ),
                  ];
                });
                return DecorationSet.create(state.doc, decorations);
              },
              handlePaste(view, event) {
                const files = Array.from(event.clipboardData?.files ?? []);
                if (!files.length || !getOptions() || !controller.editor.isEditable) return false;
                event.preventDefault();
                if (!getOptions()?.upload) {
                  controller.unavailable();
                  return true;
                }
                return controller.start(files, view.state.selection.from);
              },
              handleDrop(view, event, _slice, moved) {
                const files = Array.from(event.dataTransfer?.files ?? []);
                if (moved || !files.length || !getOptions() || !controller.editor.isEditable)
                  return false;
                event.preventDefault();
                if (!getOptions()?.upload) {
                  controller.unavailable();
                  return true;
                }
                const pos =
                  view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos ??
                  view.state.selection.from;
                return controller.start(files, pos);
              },
            },
            view: () => {
              // Tiptap can remount the same plugin when attaching an owned editor
              // to EditorContent. Its previous view has already cancelled local work.
              controller.disposed = false;
              controllers.set(controller.editor, controller);
              let editable = controller.editor.isEditable;
              return {
                update() {
                  if (editable !== controller.editor.isEditable) {
                    editable = controller.editor.isEditable;
                    controller.synchronizeViews.forEach((synchronize) => synchronize());
                  }
                  if (!controller.editor.isEditable && controller.uploads.size) {
                    queueMicrotask(() =>
                      [...controller.uploads.keys()].forEach((id) => controller.cancel(id)),
                    );
                  }
                },
                destroy: () => controller.destroy(),
              };
            },
          }),
        ];
      },
    }),
  ];
};
