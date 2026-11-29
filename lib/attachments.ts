/** The only attachment data stored in the document. Storage and authorization belong to the host. */
export interface ScribeAttachment {
  attachmentId: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image" | "file";
}

export interface ScribeAttachmentOptions {
  /** Omit upload to render existing attachments without offering uploads. */
  upload?: (
    file: File,
    context: {
      signal: AbortSignal;
      /** A UUID, retained for retry of this file. Hosts should use it as their idempotency key. */
      uploadId: string;
      /** Upload progress between zero and one. */
      onProgress: (fraction: number) => void;
    },
  ) => Promise<ScribeAttachment>;
  /** Return a fresh authorized URL. It is never written to document content. */
  resolve: (
    attachment: ScribeAttachment,
    context: { signal: AbortSignal; download: boolean },
  ) => Promise<{ url: string; /** Absolute epoch milliseconds. */ expiresAt?: number }>;
  /** Includes failed files awaiting retry/cancel, so navigation cannot silently lose them. */
  onPendingChange?: (count: number) => void;
  /** Best-effort cleanup of a cancelled upload, including a failed attempt awaiting retry. */
  cancelUpload?: (uploadId: string) => Promise<void>;
  onError?: (error: Error) => void;
  /** Native file-picker hint only; the host must validate actual content and limits. */
  accept?: string;
}

export const isScribeAttachment = (value: unknown): value is ScribeAttachment => {
  if (!value || typeof value !== "object") return false;
  const attrs = value as Record<string, unknown>;
  return (
    typeof attrs.attachmentId === "string" &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(attrs.attachmentId) &&
    typeof attrs.name === "string" &&
    attrs.name.length > 0 &&
    attrs.name.length <= 255 &&
    !Array.from(attrs.name).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) &&
    typeof attrs.mimeType === "string" &&
    /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(attrs.mimeType) &&
    attrs.mimeType.length <= 127 &&
    typeof attrs.size === "number" &&
    Number.isSafeInteger(attrs.size) &&
    attrs.size >= 0 &&
    (attrs.kind === "file" ||
      (attrs.kind === "image" &&
        ["image/png", "image/jpeg", "image/webp"].includes(attrs.mimeType)))
  );
};

/** Pick only durable metadata even if a host accidentally returns extra fields. */
export const pickScribeAttachment = (value: ScribeAttachment): ScribeAttachment => ({
  attachmentId: value.attachmentId,
  name: value.name,
  mimeType: value.mimeType,
  size: value.size,
  kind: value.kind,
});
