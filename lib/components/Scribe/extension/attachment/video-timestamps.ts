import type { NodeViewRendererProps } from "@tiptap/core";
import {
  MAX_TIMESTAMP_LABEL,
  MAX_VIDEO_TIMESTAMPS,
  validTimestamps,
  type ScribeVideoTimestamp,
} from "../../../../attachments";
import type { createVideoPlayer } from "./video-player";

const formatTime = (ms: number) => {
  const minutes = Math.floor(ms / 60000);
  const seconds = String(Math.floor(ms / 1000) % 60).padStart(2, "0");
  return `${minutes}:${seconds}` + (ms % 1000 ? "." + String(ms % 1000).padStart(3, "0") : "");
};

const parseTime = (value: string) => {
  const parts = /^(\d+):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(value.trim());
  if (!parts) return NaN;
  return (
    Number(parts[1]) * 60000 + Number(parts[2]) * 1000 + Number((parts[3] ?? "").padEnd(3, "0"))
  );
};

const button = (text: string, action: () => void) => {
  const element = document.createElement("button");
  element.type = "button";
  element.textContent = text;
  element.addEventListener("click", action);
  return element;
};

const labeledInput = (title: string, input: HTMLInputElement) => {
  const field = document.createElement("label");
  const caption = document.createElement("span");
  caption.textContent = title;
  field.append(caption, input);
  return field;
};

export const createVideoTimestamps = (
  { view, getPos }: NodeViewRendererProps,
  player: ReturnType<typeof createVideoPlayer>,
  initial: readonly ScribeVideoTimestamp[] = [],
) => {
  const { video, controls, dom, playAt } = player;
  const list = document.createElement("div");
  list.className = "scribe-video-timestamps";
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", "Video timestamps");
  const panel = document.createElement("div");
  panel.className = "scribe-video-editor";
  panel.hidden = true;
  let points = initial;
  let editable = view.editable;
  const add = button("Add timestamp", () => edit());
  controls.append(add);
  dom.append(panel, list);
  const canAdd = () => editable && player.available && points.length < MAX_VIDEO_TIMESTAMPS;
  const hasDuration = () => Number.isFinite(video.duration) && video.duration > 0;
  const updateAdd = () => {
    add.hidden = !panel.hidden || !canAdd();
  };

  // Highlight the current chapter locally. Playback must never dispatch editor transactions.
  const jumps: HTMLButtonElement[] = [];
  let active: HTMLButtonElement | undefined;
  const highlight = () => {
    let index = points.length - 1;
    while (index >= 0 && points[index].timeMs / 1000 > video.currentTime) index--;
    const next = video.hasAttribute("src") && video.readyState >= 1 ? jumps[index] : undefined;
    if (active === next) return;
    active?.removeAttribute("aria-current");
    next?.setAttribute("aria-current", "time");
    active = next;
  };
  video.addEventListener("timeupdate", highlight);
  video.addEventListener("seeking", highlight);
  video.addEventListener("emptied", highlight);

  const close = () => {
    panel.hidden = true;
    panel.onkeydown = null;
    panel.replaceChildren();
    updateAdd();
  };

  function edit(point?: ScribeVideoTimestamp, trigger = add) {
    if (!view.editable || (!point && !canAdd())) return;
    player.pause();
    const at = document.createElement("input");
    at.placeholder = "e.g. 0:15";
    if (point) {
      at.value = formatTime(point.timeMs);
    } else if (hasDuration()) {
      // Playing from the exact end starts the video over in native players.
      const lastMs = Math.ceil(video.duration * 1000) - 1;
      at.value = formatTime(Math.min(lastMs, Math.floor(video.currentTime * 1000)));
    }
    const label = document.createElement("input");
    label.placeholder = "What happens here?";
    label.maxLength = MAX_TIMESTAMP_LABEL;
    label.value = point?.label ?? "";
    const error = document.createElement("span");
    error.setAttribute("role", "alert");
    const commit = (remove = false) => {
      // This form belongs to a single occurrence, even if the file is embedded twice.
      if (!panel.contains(label) || view.isDestroyed || !view.editable) return;
      const pos = getPos();
      if (pos === undefined) return;
      const next = points.filter((entry) => entry !== point);
      const timeMs = parseTime(at.value);
      if (!remove) {
        if (!Number.isSafeInteger(timeMs)) {
          error.textContent = "Enter a time like 0:15 or 0:15.250.";
          at.focus();
          return;
        }
        if (hasDuration() && timeMs / 1000 >= video.duration) {
          error.textContent = "Enter a time before the end of the recording.";
          at.focus();
          return;
        }
        if (next.some((entry) => entry.timeMs === timeMs)) {
          error.textContent = "There is already a label at this time.";
          at.focus();
          return;
        }
        next.push({ timeMs, label: label.value.trim() });
        next.sort((a, b) => a.timeMs - b.timeMs);
      }
      if (!validTimestamps(next)) {
        error.textContent = "Enter a label for this moment.";
        label.focus();
        return;
      }
      view.dispatch(
        view.state.tr.setNodeAttribute(pos, "timestamps", next.length ? next : undefined),
      );
      close();
      const target = jumps[next.findIndex((entry) => entry.timeMs === timeMs)];
      if (target) target.focus();
      else if (!add.hidden) add.focus();
    };
    const cancel = () => {
      close();
      trigger.focus();
    };
    panel.replaceChildren(
      labeledInput("Time (minutes:seconds)", at),
      labeledInput("Timestamp label", label),
      button("Save", () => commit()),
      button("Cancel", cancel),
    );
    if (point) panel.append(button("Remove timestamp", () => commit(true)));
    panel.append(error);
    panel.onkeydown = (event) => {
      if (event.isComposing) return;
      if (
        event.key === "Escape" ||
        (event.key === "Enter" && event.target instanceof HTMLInputElement)
      ) {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") cancel();
        else commit();
      }
    };
    panel.hidden = false;
    updateAdd();
    const initialFocus = at.value ? label : at;
    initialFocus.focus();
    initialFocus.select();
  }

  const render = () => {
    close();
    list.hidden = points.length === 0;
    list.replaceChildren();
    jumps.length = 0;
    for (const point of points) {
      const row = document.createElement("div");
      const time = formatTime(point.timeMs);
      const jump = button("", () => playAt(point.timeMs / 1000));
      jumps.push(jump);
      jump.disabled = !player.available;
      const offset = document.createElement("span");
      offset.textContent = time;
      jump.append(offset, " " + point.label);
      row.append(jump);
      if (editable) {
        const change = button("Edit", () => edit(point, change));
        change.setAttribute("aria-label", "Edit timestamp at " + time);
        row.append(change);
      }
      list.append(row);
    }
    highlight();
  };
  render();

  return {
    update(next: readonly ScribeVideoTimestamp[] = []) {
      points = next;
      render();
    },
    synchronize() {
      if (editable === view.editable) return;
      editable = view.editable;
      render();
    },
    destroy: close,
  };
};
