import type { NodeViewRendererProps } from "@tiptap/core";
import type { NodeView } from "@tiptap/pm/view";
import {
  isScribeAttachment,
  isVideoAttachment,
  pickScribeAttachment,
  type ScribeAttachment,
  type ScribeAttachmentOptions,
} from "../../../../attachments";

import { safeAttachmentUrl } from "./url";
import { createVideoPlayer } from "./video-player";
import { createVideoTimestamps } from "./video-timestamps";

export const createAttachmentNodeView = (
  props: NodeViewRendererProps,
  getOptions: () => ScribeAttachmentOptions | undefined,
): NodeView & { synchronize: () => void } => {
  const dom = document.createElement("div");
  dom.className = "scribe-attachment";
  dom.contentEditable = "false";
  const image = document.createElement("img");
  image.className = "scribe-attachment-image";
  image.loading = "lazy";
  image.referrerPolicy = "no-referrer";
  const caption = document.createElement("div");
  caption.className = "scribe-attachment-caption";
  const name = document.createElement("span");
  const size = document.createElement("small");
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  const download = document.createElement("button");
  download.type = "button";
  download.textContent = "Download";
  const retry = document.createElement("button");
  retry.type = "button";
  retry.textContent = "Retry";
  retry.hidden = true;
  caption.append(name, size, download, status, retry);
  dom.append(image, caption);

  let node = props.node;
  let player: ReturnType<typeof createVideoPlayer> | undefined;
  let timestamps: ReturnType<typeof createVideoTimestamps> | undefined;
  const removePlayer = () => {
    timestamps?.destroy();
    player?.destroy();
    player?.dom.remove();
    player = undefined;
    timestamps = undefined;
  };
  let disposed = false;
  let sequence = 0;
  let previewController: AbortController | undefined;
  let downloadController: AbortController | undefined;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let automaticRetryUsed = false;
  let renderedResolver = getOptions()?.resolve;

  const showError = () => {
    status.textContent = "File unavailable";
    retry.hidden = !getOptions()?.resolve;
    image.removeAttribute("src");
  };
  const refresh = async () => {
    const currentSequence = ++sequence;
    previewController?.abort();
    clearTimeout(expiryTimer);
    const attrs = node.attrs;
    const resolve = getOptions()?.resolve;
    renderedResolver = resolve;
    if (!isScribeAttachment(attrs)) {
      showError();
      return;
    }
    name.textContent = attrs.name;
    image.alt = attrs.name;
    image.hidden = attrs.kind !== "image";
    size.textContent =
      attrs.size < 1024
        ? `${attrs.size} B`
        : `${(attrs.size / 1024).toLocaleString(undefined, { maximumFractionDigits: 1 })} KB`;
    download.setAttribute("aria-label", `Download ${attrs.name}`);
    download.disabled = !resolve;
    retry.hidden = true;
    status.textContent = resolve ? "" : "File unavailable";
    if (isVideoAttachment(attrs)) {
      player = createVideoPlayer(
        () => pickScribeAttachment(node.attrs as ScribeAttachment),
        getOptions,
      );
      timestamps = createVideoTimestamps(props, player, attrs.timestamps);
      dom.prepend(player.dom);
    }
    if (attrs.kind !== "image" || !resolve) return;

    const controller = new AbortController();
    previewController = controller;
    status.textContent = "Loading image…";
    try {
      const result = await resolve(pickScribeAttachment(attrs), {
        signal: controller.signal,
        download: false,
      });
      if (
        disposed ||
        controller.signal.aborted ||
        currentSequence !== sequence ||
        resolve !== getOptions()?.resolve
      ) {
        return;
      }
      const url = safeAttachmentUrl(result.url);
      image.src = url;
      status.textContent = "";
      if (typeof result.expiresAt === "number" && Number.isFinite(result.expiresAt)) {
        // Avoid a busy loop if a host accidentally returns an already expired URL.
        expiryTimer = setTimeout(
          () => void refresh(),
          Math.min(2_147_483_647, Math.max(30_000, result.expiresAt - Date.now())),
        );
      }
    } catch {
      if (
        !disposed &&
        !controller.signal.aborted &&
        currentSequence === sequence &&
        resolve === getOptions()?.resolve
      ) {
        showError();
      }
    }
  };

  const synchronize = () => {
    if (disposed) return;
    if (renderedResolver === getOptions()?.resolve) {
      timestamps?.synchronize();
      return;
    }
    removePlayer();
    downloadController?.abort();
    image.removeAttribute("src");
    automaticRetryUsed = false;
    void refresh();
  };

  image.addEventListener("error", () => {
    if (disposed) return;
    if (automaticRetryUsed) {
      showError();
      return;
    }
    automaticRetryUsed = true;
    void refresh();
  });
  retry.addEventListener("click", () => {
    automaticRetryUsed = false;
    void refresh();
  });
  download.addEventListener("click", async () => {
    const resolve = getOptions()?.resolve;
    if (!resolve || !isScribeAttachment(node.attrs)) return;
    downloadController?.abort();
    const controller = new AbortController();
    downloadController = controller;
    const attrs = pickScribeAttachment(node.attrs);
    download.disabled = true;
    status.textContent = "Preparing download…";
    try {
      const result = await resolve(attrs, { signal: controller.signal, download: true });
      if (disposed || controller.signal.aborted || resolve !== getOptions()?.resolve) return;
      const anchor = document.createElement("a");
      anchor.href = safeAttachmentUrl(result.url);
      anchor.download = attrs.name;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      anchor.click();
      status.textContent = "";
    } catch {
      if (!disposed && !controller.signal.aborted && resolve === getOptions()?.resolve)
        status.textContent = "Download unavailable. Try again.";
    } finally {
      if (!disposed && !controller.signal.aborted && resolve === getOptions()?.resolve)
        download.disabled = false;
    }
  });
  void refresh();

  return {
    dom,
    synchronize,
    stopEvent: (event) =>
      event.target instanceof Element && Boolean(event.target.closest("button, a, .scribe-video")),
    ignoreMutation: () => true,
    update(nextNode) {
      if (
        nextNode.type !== node.type ||
        !isScribeAttachment(node.attrs) ||
        !isScribeAttachment(nextNode.attrs)
      )
        return false;
      // Remount a different file, but keep the current playhead during timestamp edits.
      if (
        ["attachmentId", "kind", "mimeType", "name", "size"].some(
          (key) => nextNode.attrs[key] !== node.attrs[key],
        )
      )
        return false;
      if (!nextNode.sameMarkup(node)) timestamps?.update(nextNode.attrs.timestamps);
      node = nextNode;
      return true;
    },
    destroy() {
      disposed = true;
      removePlayer();
      sequence++;
      previewController?.abort();
      downloadController?.abort();
      clearTimeout(expiryTimer);
    },
  };
};
