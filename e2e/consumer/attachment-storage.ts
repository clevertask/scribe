import type { IncomingMessage, ServerResponse } from "node:http";

type StoredFile = { bytes: Buffer; mimeType: string; name: string };
type Limits = { fileBytes: number; totalBytes: number; entries: number };
const allowedTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "video/mp4",
  "application/pdf",
  "text/plain",
]);
const defaultLimits: Limits = {
  fileBytes: 25 * 1024 * 1024,
  totalBytes: 100 * 1024 * 1024,
  entries: 1000,
};

/** Development fixture only: bytes stay in this process until it restarts. */
export const createAttachmentDemoStorage = (limits: Limits = defaultLimits) => {
  // Null entries remember cancellation while an interrupted PUT is still arriving.
  const files = new Map<string, StoredFile | null>();
  const writing = new Set<string>();
  let occupiedBytes = 0;
  return async (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (!url.pathname.startsWith("/__attachment-fixture/")) return next();
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    const id = url.pathname.slice("/__attachment-fixture/".length);
    const finish = (status: number, message = "") => {
      response.statusCode = status;
      response.end(message);
    };
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) {
      finish(400, "Invalid demo attachment ID.");
      return;
    }
    if (request.method === "GET") {
      const file = files.get(id);
      if (!file) {
        finish(404, "This file is no longer in the local demo. Attach it again.");
        return;
      }
      const download = url.searchParams.get("download") === "true";
      const inline =
        (file.mimeType.startsWith("image/") || file.mimeType === "video/mp4") && !download;
      const encodedName = encodeURIComponent(file.name).replace(
        /['()*]/g,
        (character) => "%" + character.charCodeAt(0).toString(16).toUpperCase(),
      );
      response.setHeader("Content-Type", file.mimeType);
      let body = file.bytes;
      if (inline && file.mimeType === "video/mp4") {
        // Chromium seeks by requesting a single byte range from the media URL.
        response.setHeader("Accept-Ranges", "bytes");
        const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
        if (range) {
          const start = Number(range[1]);
          const end = Math.min(Number(range[2] || body.length - 1), body.length - 1);
          if (start > end) {
            response.setHeader("Content-Range", "bytes */" + body.length);
            finish(416);
            return;
          }
          response.statusCode = 206;
          response.setHeader("Content-Range", `bytes ${start}-${end}/${body.length}`);
          body = body.subarray(start, end + 1);
        }
      }
      response.setHeader("Content-Length", body.length);
      response.setHeader(
        "Content-Disposition",
        (inline ? "inline" : "attachment") + "; filename*=UTF-8''" + encodedName,
      );
      response.end(body);
      return;
    }
    if (request.method !== "PUT" && request.method !== "DELETE") {
      response.setHeader("Allow", "GET, PUT, DELETE");
      finish(405, "Method not allowed.");
      return;
    }
    // The browser demo may write only to its own origin, even on a shared dev machine.
    let sameOrigin = false;
    try {
      const origin = new URL(request.headers.origin ?? "");
      sameOrigin =
        origin.protocol ===
          ("encrypted" in request.socket && request.socket.encrypted ? "https:" : "http:") &&
        origin.host === request.headers.host;
    } catch {
      // Missing or malformed origins are not browser-demo requests.
    }
    if (!sameOrigin) {
      finish(403, "Demo uploads must come from this page.");
      return;
    }
    if (
      !files.has(id) &&
      !writing.has(id) &&
      files.size + [...writing].filter((key) => !files.has(key)).length >= limits.entries
    ) {
      finish(507, "The local demo is full. Restart it to clear stored files.");
      return;
    }
    if (request.method === "DELETE") {
      occupiedBytes -= files.get(id)?.bytes.length ?? 0;
      files.set(id, null);
      finish(204);
      return;
    }
    if (files.has(id) && !files.get(id)) {
      finish(409, "This upload was cancelled.");
      return;
    }
    if (writing.has(id)) {
      finish(409, "This file is already uploading.");
      return;
    }
    const mimeType = request.headers["content-type"]?.split(";")[0].toLowerCase() ?? "";
    if (!allowedTypes.has(mimeType)) {
      finish(415, "Choose a PNG, JPEG, WebP, MP4, PDF or text file.");
      return;
    }
    let name: string;
    try {
      const header = request.headers["x-attachment-name"];
      name = decodeURIComponent(typeof header === "string" ? header : "");
      if (!name || name.length > 512) throw new Error("Invalid name");
    } catch {
      finish(400, "Invalid demo filename.");
      return;
    }
    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    writing.add(id);
    try {
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (receivedBytes + bytes.length > limits.fileBytes) {
          finish(413, "This file exceeds the local demo's 25 MiB limit.");
          return;
        }
        if (occupiedBytes + bytes.length > limits.totalBytes) {
          finish(507, "The local demo is full. Restart it to clear stored files.");
          return;
        }
        chunks.push(bytes);
        receivedBytes += bytes.length;
        occupiedBytes += bytes.length;
      }
      if (files.has(id) && !files.get(id)) {
        finish(409, "This upload was cancelled.");
        return;
      }
      const bytes = Buffer.concat(chunks, receivedBytes);
      occupiedBytes -= files.get(id)?.bytes.length ?? 0;
      files.set(id, { bytes, mimeType, name });
      receivedBytes = 0; // The map now owns the reservation.
      finish(204);
    } catch {
      if (!response.destroyed) finish(400, "The demo upload was interrupted.");
    } finally {
      occupiedBytes -= receivedBytes;
      writing.delete(id);
    }
  };
};
