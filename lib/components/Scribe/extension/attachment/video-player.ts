import type { ScribeAttachment, ScribeAttachmentOptions } from "../../../../attachments";
import { safeAttachmentUrl } from "./url";

/** An unopened recording never obtains a playback URL or starts a media request. */
export const createVideoPlayer = (
  getAttachment: () => ScribeAttachment,
  getOptions: () => ScribeAttachmentOptions | undefined,
) => {
  const { name } = getAttachment();
  const dom = document.createElement("div");
  dom.className = "scribe-video";
  const video = document.createElement("video");
  video.playsInline = true;
  video.controls = true;
  // Prefer the host's separate download route where the browser supports this hint.
  video.setAttribute("controlslist", "nodownload");
  video.preload = "none";
  video.hidden = true;
  video.setAttribute("aria-label", name);

  const controls = document.createElement("div");
  controls.className = "scribe-video-controls";
  const open = document.createElement("button");
  open.type = "button";
  open.textContent = "Play video";
  open.setAttribute("aria-label", `Play ${name}`);
  const resolve = getOptions()?.resolve;
  open.disabled = !resolve;
  const speed = document.createElement("select");
  speed.setAttribute("aria-label", "Playback speed");
  for (const rate of [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]) {
    speed.add(new Option(rate + "×", String(rate), rate === 1, rate === 1));
  }
  speed.hidden = true;
  speed.addEventListener("change", () => {
    video.playbackRate = Number(speed.value);
  });
  video.addEventListener("ratechange", () => {
    // Keep the native controls and the menu in sync, including across URL changes.
    speed.value = String(video.playbackRate);
    if (video.defaultPlaybackRate !== video.playbackRate)
      video.defaultPlaybackRate = video.playbackRate;
  });
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  controls.append(open, speed, status);
  dom.append(video, controls);

  let request: AbortController | undefined;
  let disposed = false;
  let expiresAt: number | undefined;
  let retried = false;
  let position = 0;
  let resume = true;
  const expired = () => expiresAt !== undefined && expiresAt <= Date.now();
  const current = () => !disposed && resolve && resolve === getOptions()?.resolve;
  const reset = () => {
    expiresAt = undefined;
    if (video.hasAttribute("src")) {
      video.pause();
      video.removeAttribute("src");
      video.load();
    }
    speed.hidden = video.hidden = true;
  };
  const fail = () => {
    reset();
    open.hidden = open.disabled = false;
    open.textContent = "Retry playback";
    open.setAttribute("aria-label", "Retry playback of " + name);
    status.textContent = "Video unavailable. Try again or download the file.";
  };
  const seek = () => {
    if (Number.isFinite(video.duration) && position >= video.duration) {
      status.textContent = "This timestamp is outside the recording.";
      return;
    }
    video.currentTime = position;
    // Some browsers require another user gesture after an asynchronous resolution.
    if (resume) void video.play().catch(() => {});
  };

  const load = async () => {
    if (request || !resolve || !current()) return;
    const controller = new AbortController();
    request = controller;
    reset();
    open.disabled = true;
    status.textContent = "Loading video…";
    try {
      const result = await resolve(getAttachment(), { signal: controller.signal, download: false });
      if (controller.signal.aborted || !current()) return;
      expiresAt = result.expiresAt;
      if (expired()) return fail();
      video.src = safeAttachmentUrl(result.url);
      video.preload = "metadata";
      video.hidden = false;
      open.hidden = true;
    } catch {
      if (!controller.signal.aborted && current()) fail();
    } finally {
      request = undefined;
    }
  };
  const playAt = (seconds: number) => {
    if (!current()) return;
    position = seconds;
    resume = true;
    retried = false;
    if (!video.hasAttribute("src") || expired()) {
      void load();
    } else if (video.readyState >= 1) {
      status.textContent = "";
      seek();
    }
  };
  open.addEventListener("click", () => playAt(position));
  video.addEventListener("loadedmetadata", () => {
    if (!current() || !video.hasAttribute("src")) return;
    // A link that expires during metadata loading must not start a seek/renew loop.
    if (expired()) return fail();
    status.textContent = "";
    speed.hidden = false;
    seek();
  });
  // A failed request can pause the player or reset its clock. Remember the reader's
  // last action before that happens, even when the host didn't provide an expiry time.
  const rememberPlayback = (event: Event) => {
    if (!current() || !video.hasAttribute("src") || video.readyState < 1 || video.error) return;
    position = video.currentTime;
    resume = !video.paused;
    if (event.type !== "pause" && expired()) void load();
  };
  video.addEventListener("play", rememberPlayback);
  video.addEventListener("pause", rememberPlayback);
  video.addEventListener("seeking", rememberPlayback);
  video.addEventListener("error", () => {
    if (!current() || !video.hasAttribute("src")) return;
    if (retried) return fail();
    retried = true;
    if (video.currentTime > 0) position = video.currentTime;
    void load();
  });

  return {
    dom,
    video,
    controls,
    playAt,
    pause() {
      // A pending URL or metadata request should also stay paused while the author types.
      resume = false;
      if (!video.paused) video.pause();
    },
    available: Boolean(resolve),
    destroy() {
      disposed = true;
      request?.abort();
      reset();
    },
  };
};
