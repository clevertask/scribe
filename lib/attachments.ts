export interface ScribeVideoTimestamp {
  timeMs: number;
  label: string;
}

/** The only attachment data stored in the document. Storage and authorization belong to the host. */
export interface ScribeAttachment {
  attachmentId: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image" | "file";
  /** Optional, ordered navigation points for this placement of a video/mp4 file. */
  timestamps?: readonly ScribeVideoTimestamp[];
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

export const MAX_VIDEO_TIMESTAMPS = 100;
export const MAX_TIMESTAMP_LABEL = 120;

export const isVideoAttachment = (attrs: Pick<ScribeAttachment, "kind" | "mimeType">) =>
  attrs.kind === "file" && attrs.mimeType === "video/mp4";

const hasControlCharacters = (text: string) =>
  Array.from(text).some(
    (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
  );

export const validTimestamps = (value: unknown): value is readonly ScribeVideoTimestamp[] => {
  if (!Array.isArray(value) || value.length > MAX_VIDEO_TIMESTAMPS) return false;
  let previous = -1;
  for (const point of value) {
    if (
      !point ||
      !Number.isSafeInteger(point.timeMs) ||
      point.timeMs <= previous ||
      typeof point.label !== "string" ||
      !point.label.trim() ||
      point.label.length > MAX_TIMESTAMP_LABEL ||
      hasControlCharacters(point.label)
    )
      return false;
    previous = point.timeMs;
  }
  return true;
};

export const isScribeAttachment = (value: unknown): value is ScribeAttachment => {
  if (!value || typeof value !== "object") return false;
  const attrs = value as Record<string, unknown>;
  return (
    typeof attrs.attachmentId === "string" &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(attrs.attachmentId) &&
    typeof attrs.name === "string" &&
    attrs.name.length > 0 &&
    attrs.name.length <= 255 &&
    !hasControlCharacters(attrs.name) &&
    typeof attrs.mimeType === "string" &&
    /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(attrs.mimeType) &&
    attrs.mimeType.length <= 127 &&
    typeof attrs.size === "number" &&
    Number.isSafeInteger(attrs.size) &&
    attrs.size >= 0 &&
    (attrs.timestamps === undefined ||
      (attrs.kind === "file" &&
        attrs.mimeType === "video/mp4" &&
        validTimestamps(attrs.timestamps))) &&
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
  ...(value.timestamps?.length && {
    timestamps: value.timestamps.map(({ timeMs, label }) => ({ timeMs, label })),
  }),
});
