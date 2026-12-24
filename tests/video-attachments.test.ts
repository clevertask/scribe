import { Editor, generateHTML, generateJSON } from "@tiptap/core";
import { fireEvent, within } from "@testing-library/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScribeAttachment, ScribeAttachmentOptions } from "../lib/attachments";
import { initExtensions } from "../lib/components/Scribe/extension";
import { synchronizeScribeAttachments } from "../lib/components/Scribe/extension/attachment";
import {
  createScribeSchemaExtensions,
  isScribeAttachment,
  pickScribeAttachment,
} from "../lib/schema";
import { html2md, md2html } from "../lib/utils";

const clip: ScribeAttachment = {
  attachmentId: "recording_01",
  name: "Review.mp4",
  kind: "file",
  size: 341456,
  mimeType: "video/mp4",
};
const labeled = {
  ...clip,
  timestamps: [
    { timeMs: 0, label: "Start" },
    { timeMs: 55125, label: 'AI <result> & "review"' },
  ],
};
const createDoc = (...files: ScribeAttachment[]) => ({
  type: "doc",
  content: files.map((attrs) => ({ type: "attachment", attrs })),
});

describe("optional timestamps in the shared attachment schema", () => {
  it("preserves per-placement labels in HTML, Markdown and editor JSON", () => {
    const schema = createScribeSchemaExtensions();
    const doc = createDoc(clip, labeled);
    const html = generateHTML(doc, schema);
    expect(html.match(/data-timestamps=/g)).toHaveLength(1);
    expect(html).not.toMatch(/<video|<result>|src=|href=/);
    expect(generateJSON(html, schema)).toEqual(doc);
    expect(generateJSON(html, initExtensions({}))).toEqual(doc);
    expect(generateJSON(md2html(html2md(html)), schema)).toEqual(doc);
    expect(
      generateJSON(html.replace('data-timestamps="', 'data-timestamps="{'), schema).content?.filter(
        ({ type }) => type === "attachment",
      ),
    ).toHaveLength(1);
  });

  it("picks only the stable fields inside each timestamp", () => {
    const data = {
      ...clip,
      timestamps: [{ timeMs: 123, label: "Note", url: "https://temporary.test" }],
    };
    const picked = pickScribeAttachment(data);
    expect(picked.timestamps).toEqual([{ timeMs: 123, label: "Note" }]);
    expect(generateHTML(createDoc(data), createScribeSchemaExtensions())).not.toContain(
      "temporary.test",
    );
    data.timestamps[0].label = "Changed";
    expect(picked.timestamps?.[0].label).toBe("Note");
  });

  it("requires strictly ordered millisecond offsets and bounded labels on MP4s only", () => {
    for (const timestamps of [
      null,
      {},
      [null],
      [{ timeMs: 1.5, label: "fraction" }],
      [{ timeMs: -1, label: "negative" }],
      [{ timeMs: 0, label: " " }],
      [{ timeMs: 0, label: "x".repeat(121) }],
      [{ timeMs: 0, label: "two\nlines" }],
      [...labeled.timestamps].reverse(),
      [labeled.timestamps[0], labeled.timestamps[0]],
      Array.from({ length: 101 }, (_, timeMs) => ({ timeMs, label: "Point" })),
    ])
      expect(isScribeAttachment({ ...clip, timestamps })).toBe(false);
    expect(isScribeAttachment({ ...labeled, mimeType: "application/pdf" })).toBe(false);
    expect(isScribeAttachment({ ...labeled, mimeType: "image/png", kind: "image" })).toBe(false);
  });
});

const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};
const editors: Editor[] = [];
const mount = (
  getOptions: () => ScribeAttachmentOptions | undefined,
  ...files: ScribeAttachment[]
) => {
  const editor = new Editor({
    content: createDoc(...files),
    extensions: initExtensions({}, undefined, getOptions),
  });
  editors.push(editor);
  const root = editor.view.dom;
  return { editor, root, ui: within(root), video: root.querySelector("video")! };
};
const loaded = (video: HTMLVideoElement) => {
  Object.defineProperties(video, {
    duration: { configurable: true, value: 60 },
    readyState: { configurable: true, value: 4 },
  });
  fireEvent.loadedMetadata(video);
};

describe("video attachments", () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  });
  afterEach(() => editors.splice(0).forEach((editor) => editor.destroy()));

  it("accepts a typed timestamp before playback without fetching the recording", () => {
    const resolve = vi.fn();
    const { editor, ui, video } = mount(() => ({ resolve }), labeled);
    fireEvent.click(ui.getByRole("button", { name: "Add timestamp" }));
    const at = ui.getByLabelText(/minutes:seconds/);
    const label = ui.getByLabelText("Timestamp label");
    const save = ui.getByRole("button", { name: "Save" });
    expect(at).toHaveValue("");
    fireEvent.input(label, { target: { value: "Still waiting" } });
    for (const value of ["", "0:60", "-1:40", "0:05.1234"]) {
      fireEvent.input(at, { target: { value } });
      fireEvent.click(save);
      expect(ui.getByRole("alert")).toHaveTextContent("Enter a time");
    }
    fireEvent.input(at, { target: { value: "0:00" } });
    fireEvent.click(save);
    expect(ui.getByRole("alert")).toHaveTextContent("already");
    fireEvent.input(at, { target: { value: "0:18.25" } });
    fireEvent.click(save);
    expect(editor.getJSON().content?.[0].attrs?.timestamps).toEqual([
      labeled.timestamps[0],
      { timeMs: 18250, label: "Still waiting" },
      labeled.timestamps[1],
    ]);
    expect(video.hasAttribute("src")).toBe(false);
    expect(video.play).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it("keeps pre-play controls out of read mode and respects the timestamp limit", () => {
    const resolve = vi.fn();
    const { editor, ui } = mount(() => ({ resolve }), clip);
    const add = () => ui.queryByRole("button", { name: "Add timestamp" });
    expect(add()).toBeEnabled();
    editor.setEditable(false);
    expect(add()).toBeNull();
    editor.setEditable(true);
    expect(add()).toBeEnabled();
    const timestamps = Array.from({ length: 100 }, (_, timeMs) => ({ timeMs, label: "Note" }));
    editor.view.dispatch(editor.state.tr.setNodeAttribute(0, "timestamps", timestamps));
    expect(add()).toBeNull();
    fireEvent.click(ui.getByRole("button", { name: "Edit timestamp at 0:00" }));
    fireEvent.click(ui.getByRole("button", { name: "Remove timestamp" }));
    expect(add()).toBeEnabled();
    expect(resolve).not.toHaveBeenCalled();
  });

  it("does not start playback during manual entry if a play request was already pending", async () => {
    const resolve = vi.fn().mockResolvedValue({ url: "/video" });
    const { ui, video } = mount(() => ({ resolve }), clip);
    fireEvent.click(ui.getByRole("button", { name: /Play Review/ }));
    fireEvent.click(ui.getByRole("button", { name: "Add timestamp" }));
    const at = ui.getByLabelText(/minutes:seconds/);
    fireEvent.input(at, { target: { value: "1:02" } });
    await flush();
    loaded(video);
    expect(video.play).not.toHaveBeenCalled();
    expect(at).toHaveValue("1:02");
    fireEvent.click(ui.getByRole("button", { name: "Save" }));
    expect(ui.getByRole("alert")).toHaveTextContent("before the end");
  });

  it("waits for a gesture and uses the most recent jump while resolving once", async () => {
    const resolve = vi.fn().mockResolvedValue({ url: "/signed/clip" });
    const { editor, ui, video } = mount(() => ({ resolve }), labeled);
    editor.setEditable(false);
    expect(ui.queryByRole("button", { name: /Edit timestamp/ })).toBeNull();
    expect(resolve).not.toHaveBeenCalled();
    expect(video.hasAttribute("src")).toBe(false);
    fireEvent.click(ui.getByRole("button", { name: /0:00 Start/ }));
    fireEvent.click(ui.getByRole("button", { name: /0:55.125 AI/ }));
    await flush();
    expect(resolve).toHaveBeenCalledExactlyOnceWith(
      labeled,
      expect.objectContaining({ download: false }),
    );
    loaded(video);
    expect(video.currentTime).toBe(55.125);
    expect(video.play).toHaveBeenCalledTimes(1);
    expect(ui.queryByRole("button", { name: "Add timestamp" })).toBeNull();
    fireEvent.change(ui.getByLabelText("Playback speed"), { target: { value: "1.5" } });
    expect(video.playbackRate).toBe(1.5);
    expect(editor.getHTML()).not.toContain("/signed/");
    expect(editor.getJSON().content?.[0].attrs).toEqual(labeled);
  });

  it("edits only this occurrence, survives a mapped position change and keeps playback", async () => {
    const resolve = vi.fn().mockResolvedValue({ url: "/signed" });
    const { editor, root } = mount(() => ({ resolve }), clip, clip);
    const card = root.querySelectorAll<HTMLElement>(".scribe-attachment")[1];
    const ui = within(card);
    const video = card.querySelector("video")!;
    fireEvent.click(ui.getByRole("button", { name: /Play Review/ }));
    await flush();
    loaded(video);
    video.currentTime = 5.125;
    fireEvent.click(ui.getByRole("button", { name: "Add timestamp" }));
    editor.commands.insertContentAt(0, {
      type: "paragraph",
      content: [{ type: "text", text: "Intro" }],
    });
    const label = ui.getByLabelText("Timestamp label");
    fireEvent.input(label, { target: { value: "Submit" } });
    fireEvent.keyDown(label, { key: "Enter" });
    expect(editor.getJSON().content?.[1].attrs).toEqual(clip);
    expect(editor.getJSON().content?.[2].attrs?.timestamps).toEqual([
      { timeMs: 5125, label: "Submit" },
    ]);
    expect(card.querySelector("video")).toBe(video);
    expect(video.currentTime).toBe(5.125);
    fireEvent.click(ui.getByRole("button", { name: /Edit timestamp/ }));
    fireEvent.input(ui.getByLabelText(/minutes:seconds/), { target: { value: "1:01" } });
    fireEvent.click(ui.getByRole("button", { name: "Save" }));
    expect(ui.getByRole("alert")).toHaveTextContent("Enter a time");
    fireEvent.input(ui.getByLabelText(/minutes:seconds/), { target: { value: "0:55" } });
    fireEvent.input(ui.getByLabelText("Timestamp label"), { target: { value: "Review" } });
    fireEvent.click(ui.getByRole("button", { name: "Save" }));
    fireEvent.click(ui.getByRole("button", { name: /0:55 Review/ }));
    expect(video.currentTime).toBe(55);
    fireEvent.click(ui.getByRole("button", { name: /Edit timestamp/ }));
    fireEvent.click(ui.getByRole("button", { name: "Remove timestamp" }));
    expect(editor.getHTML()).not.toContain("data-timestamps");
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("keeps label edits undoable and drops stale drafts on remote edits or read mode", () => {
    const resolve = vi.fn();
    const { editor, ui } = mount(() => ({ resolve }), labeled);
    const edit = () => fireEvent.click(ui.getByRole("button", { name: "Edit timestamp at 0:00" }));
    edit();
    fireEvent.input(ui.getByLabelText("Timestamp label"), { target: { value: "First step" } });
    fireEvent.click(ui.getByRole("button", { name: "Save" }));
    expect(editor.getHTML()).toContain("First step");
    expect(editor.commands.undo()).toBe(true);
    expect(editor.getJSON().content?.[0].attrs).toEqual(labeled);
    expect(editor.commands.redo()).toBe(true);
    edit();
    const save = ui.getByRole("button", { name: "Save" });
    const other = [{ timeMs: 1000, label: "Another editor" }];
    editor.view.dispatch(editor.state.tr.setNodeAttribute(0, "timestamps", other));
    expect(ui.queryByLabelText("Timestamp label")).toBeNull();
    fireEvent.click(save);
    fireEvent.click(ui.getByRole("button", { name: "Edit timestamp at 0:01" }));
    editor.setEditable(false);
    expect(ui.queryByLabelText("Timestamp label")).toBeNull();
    expect(editor.getJSON().content?.[0].attrs?.timestamps).toEqual(other);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("rejects duplicate and end-of-recording jumps and resolves the latest labels on retry", async () => {
    const resolve = vi.fn().mockResolvedValue({ url: "/recording" });
    const { ui, video } = mount(() => ({ resolve }), labeled);
    fireEvent.click(ui.getByRole("button", { name: /Play Review/ }));
    await flush();
    loaded(video);
    video.currentTime = 60;
    fireEvent.click(ui.getByRole("button", { name: "Add timestamp" }));
    const at = ui.getByLabelText(/minutes:seconds/);
    expect(at).toHaveValue("0:59.999");
    const save = ui.getByRole("button", { name: "Save" });
    fireEvent.input(at, { target: { value: "1:00" } });
    fireEvent.click(save);
    expect(ui.getByRole("alert")).toHaveTextContent("before the end");
    fireEvent.input(at, { target: { value: "0:00" } });
    fireEvent.click(save);
    expect(ui.getByRole("alert")).toHaveTextContent("already");
    fireEvent.input(at, { target: { value: "0:59.5" } });
    fireEvent.input(ui.getByLabelText("Timestamp label"), { target: { value: "Finish" } });
    fireEvent.click(save);
    fireEvent.error(video);
    await flush();
    expect(resolve.mock.lastCall?.[0].timestamps).toEqual([
      ...labeled.timestamps,
      { timeMs: 59500, label: "Finish" },
    ]);
  });

  it("keeps non-MP4 files as downloads and never plays an unsupported URL", async () => {
    const resolve = vi.fn().mockResolvedValue({ url: "data:video/mp4;base64,AAAA" });
    const { ui, root, video } = mount(
      () => ({ resolve }),
      { ...clip, mimeType: "video/webm", name: "Other.webm" },
      clip,
    );
    expect(root.querySelectorAll("video")).toHaveLength(1);
    expect(ui.getByRole("button", { name: "Download Other.webm" })).toBeEnabled();
    fireEvent.click(ui.getByRole("button", { name: /Play Review/ }));
    await flush();
    expect(video.hasAttribute("src")).toBe(false);
    expect(ui.getByRole("button", { name: /Retry playback/ })).toBeEnabled();
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it("aborts a stale resolver and discards the media on permission changes", async () => {
    let finish!: (value: { url: string }) => void;
    const old = vi.fn<NonNullable<ScribeAttachmentOptions["resolve"]>>(
      () =>
        new Promise((done) => {
          finish = done;
        }),
    );
    let options: ScribeAttachmentOptions | undefined = { resolve: old };
    const { editor, ui, video, root } = mount(() => options, clip);
    fireEvent.click(ui.getByRole("button", { name: /Play Review/ }));
    const signal = old.mock.calls[0][1].signal;
    options = { resolve: async () => ({ url: "/replacement" }) };
    synchronizeScribeAttachments(editor);
    expect(signal.aborted).toBe(true);
    finish({ url: "/stale" });
    fireEvent.click(ui.getByRole("button", { name: /Play Review/ }));
    await flush();
    const replacement = root.querySelector("video")!;
    expect(video.hasAttribute("src")).toBe(false);
    expect(replacement.src).toContain("/replacement");
    options = undefined;
    synchronizeScribeAttachments(editor);
    expect(replacement.hasAttribute("src")).toBe(false);
    expect(ui.getByRole("button", { name: /Play Review/ })).toBeDisabled();
  });

  it("stops if the link expires during loading and retries the requested moment on demand", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(100);
    const resolve = vi
      .fn()
      .mockResolvedValueOnce({ url: "/first", expiresAt: 150 })
      .mockResolvedValue({ url: "/fresh" });
    const { ui, video } = mount(() => ({ resolve }), labeled);
    fireEvent.click(ui.getByRole("button", { name: /0:55.125 AI/ }));
    await flush();
    now.mockReturnValue(200);
    loaded(video);
    fireEvent.seeking(video);
    fireEvent.play(video);
    expect(video.hasAttribute("src")).toBe(false);
    expect(resolve).toHaveBeenCalledTimes(1);
    fireEvent.click(ui.getByRole("button", { name: /Retry playback/ }));
    await flush();
    loaded(video);
    expect(video.currentTime).toBe(55.125);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])(
    "preserves paused=%s when seeking fails without an expiry time",
    async (paused) => {
      const resolve = vi
        .fn()
        .mockResolvedValueOnce({ url: "/initial" })
        .mockResolvedValue({ url: "/renewed" });
      const { ui, video } = mount(() => ({ resolve }), labeled);
      fireEvent.click(ui.getByRole("button", { name: /0:55.125 AI/ }));
      await flush();
      loaded(video);
      expect(video.play).toHaveBeenCalledTimes(1);
      fireEvent.pause(video);
      Object.defineProperty(video, "paused", { configurable: true, value: paused });
      if (!paused) fireEvent.play(video);
      video.currentTime = 0;
      fireEvent.seeking(video);
      fireEvent.error(video);
      await flush();
      loaded(video);
      expect(video.play).toHaveBeenCalledTimes(paused ? 1 : 2);
      expect(video.currentTime).toBe(0);
      expect(video.src).toContain("/renewed");
      expect(resolve).toHaveBeenCalledTimes(2);
    },
  );

  it("refreshes expired playback on demand and bounds automatic retries", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(100);
    const resolve = vi
      .fn()
      .mockResolvedValueOnce({ url: "/first", expiresAt: 200 })
      .mockResolvedValue({ url: "/fresh" });
    const { ui, video } = mount(() => ({ resolve }), clip);
    fireEvent.click(ui.getByRole("button", { name: /Play Review/ }));
    await flush();
    loaded(video);
    video.currentTime = 48;
    now.mockReturnValue(250);
    fireEvent.seeking(video);
    await flush();
    loaded(video);
    expect(video.src).toContain("/fresh");
    expect(video.currentTime).toBe(48);
    expect(video.play).toHaveBeenCalledTimes(1);
    fireEvent.error(video);
    await flush();
    fireEvent.error(video);
    await flush();
    expect(resolve).toHaveBeenCalledTimes(3);
    expect(ui.getByRole("button", { name: /Retry playback/ })).toBeEnabled();
    expect(video.hasAttribute("src")).toBe(false);
  });
});
