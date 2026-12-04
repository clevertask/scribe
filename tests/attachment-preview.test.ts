import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScribeAttachment, ScribeAttachmentOptions } from "../lib/attachments";
import { initExtensions } from "../lib/components/Scribe/extension";
import { getScribePendingAttachments } from "../lib/components/Scribe/extension/attachment";

const attachment: ScribeAttachment = {
  attachmentId: "picture_123",
  name: "Screenshot.png",
  mimeType: "image/png",
  size: 5,
  kind: "image",
};
const file = (type = attachment.mimeType) => new File(["image"], attachment.name, { type });
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const editors: Editor[] = [];
const createEditor = (options: ScribeAttachmentOptions) => {
  const editor = new Editor({
    content: "<p>AB</p><p>Tail</p>",
    extensions: initExtensions({ attachments: options }),
  });
  editors.push(editor);
  return editor;
};
const preview = (editor: Editor) =>
  editor.view.dom.querySelector<HTMLImageElement>(".scribe-attachment-pending-image");
const OriginalURL = globalThis.URL;
const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();

beforeEach(() => {
  createObjectURL.mockReset().mockReturnValue("blob:http://localhost/local-preview");
  revokeObjectURL.mockReset();
  vi.stubGlobal(
    "URL",
    class extends OriginalURL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    },
  );
});
afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
  vi.unstubAllGlobals();
});

describe("pending attachment image previews", () => {
  it.each(["image/png", "image/jpeg", "image/webp"])(
    "previews %s locally, excludes it from saved content and releases it on completion",
    async (mimeType) => {
      const result = deferred<ScribeAttachment>();
      const resolve = vi.fn().mockResolvedValue({ url: "https://files.test/completed-image" });
      const upload = vi.fn(() => result.promise);
      const editor = createEditor({ upload, resolve });
      const original = editor.getHTML();
      const selectedFile = file(mimeType);
      editor.commands.uploadAttachments([selectedFile], 2);
      await flush();
      expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(selectedFile);
      expect(preview(editor)?.getAttribute("src")).toBe("blob:http://localhost/local-preview");
      expect(preview(editor)?.alt).toBe("Preview of Screenshot.png");
      expect(preview(editor)?.draggable).toBe(false);
      expect(editor.getHTML()).toBe(original);
      expect(JSON.stringify(editor.getJSON())).not.toMatch(/blob:|local-preview/);
      expect(JSON.stringify(getScribePendingAttachments(editor))).not.toMatch(
        /blob:|local-preview/,
      );
      expect(resolve).not.toHaveBeenCalled();
      editor.commands.insertContentAt(1, "X");
      editor.commands.setTextSelection(editor.state.doc.content.size - 1);
      result.resolve({ ...attachment, mimeType });
      await flush();
      expect(preview(editor)).toBeNull();
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(
        "blob:http://localhost/local-preview",
      );
      expect(resolve).toHaveBeenCalledWith(
        { ...attachment, mimeType },
        expect.objectContaining({ download: false }),
      );
      expect(editor.getJSON().content?.[0]).toMatchObject({ content: [{ text: "XA" }] });
      expect(editor.getJSON().content?.[1]).toMatchObject({ type: "attachment" });
      expect(editor.state.selection.$from.parent.textContent).toBe("Tail");
      expect(editor.getHTML()).not.toMatch(/blob:|local-preview/);
      editor.destroy();
      expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    },
  );

  it("keeps the preview through failure/retry and ignores errors from detached widgets", async () => {
    const first = deferred<ScribeAttachment>();
    const second = deferred<ScribeAttachment>();
    const upload = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const editor = createEditor({ upload, resolve: vi.fn() });
    editor.commands.uploadAttachments([file()]);
    await flush();
    const uploadingImage = preview(editor)!;
    const id = getScribePendingAttachments(editor)[0].uploadId;
    first.reject(new Error("Connection interrupted"));
    await flush();
    const failedImage = preview(editor)!;
    expect(failedImage.src).toBe(uploadingImage.src);
    expect(getScribePendingAttachments(editor)[0].phase).toBe("failed");
    editor.commands.retryAttachmentUpload(id);
    await flush();
    uploadingImage.dispatchEvent(new Event("error"));
    failedImage.dispatchEvent(new Event("error"));
    expect(preview(editor)?.src).toBe("blob:http://localhost/local-preview");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    second.resolve(attachment);
    await flush();
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it.each(["cancel", "anchor removal", "read-only", "dispose"])(
    "releases the preview once after %s and ignores late completion",
    async (action) => {
      const result = deferred<ScribeAttachment>();
      const upload = vi.fn(() => result.promise);
      const editor = createEditor({ upload, resolve: vi.fn() });
      editor.commands.uploadAttachments([file()], 2);
      await flush();
      const image = preview(editor)!;
      const id = getScribePendingAttachments(editor)[0].uploadId;
      if (action === "cancel") editor.commands.cancelAttachmentUpload(id);
      if (action === "anchor removal") editor.commands.deleteRange({ from: 0, to: 4 });
      if (action === "read-only") editor.setEditable(false);
      if (action === "dispose") editor.destroy();
      await flush();
      expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith(
        "blob:http://localhost/local-preview",
      );
      expect(upload.mock.calls[0][1].signal.aborted).toBe(true);
      image.dispatchEvent(new Event("error"));
      result.resolve(attachment);
      await flush();
      expect(getScribePendingAttachments(editor)).toEqual([]);
      expect(editor.getJSON().content?.some((node) => node.type === "attachment")).toBe(false);
      editor.destroy();
      expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    },
  );

  it.each(["application/pdf", "text/plain", "image/svg+xml", "image/gif", ""])(
    "keeps %s uploads on the text placeholder without creating a preview URL",
    async (mimeType) => {
      const result = deferred<ScribeAttachment>();
      const upload = vi.fn(() => result.promise);
      const editor = createEditor({ upload, resolve: vi.fn() });
      editor.commands.uploadAttachments([file(mimeType)]);
      await flush();
      expect(createObjectURL).not.toHaveBeenCalled();
      expect(preview(editor)).toBeNull();
      expect(editor.view.dom.textContent).toContain("[Uploading Screenshot.png…]");
      expect(upload).toHaveBeenCalledOnce();
    },
  );

  it("falls back to the text placeholder if creating the local preview fails", async () => {
    createObjectURL.mockImplementation(() => {
      throw new Error("Preview unavailable");
    });
    const result = deferred<ScribeAttachment>();
    const upload = vi.fn(() => result.promise);
    const editor = createEditor({ upload, resolve: vi.fn() });
    editor.commands.uploadAttachments([file()]);
    await flush();
    expect(preview(editor)).toBeNull();
    expect(editor.view.dom.textContent).toContain("[Uploading Screenshot.png…]");
    expect(upload).toHaveBeenCalledOnce();
    result.resolve(attachment);
    await flush();
    expect(revokeObjectURL).not.toHaveBeenCalled();
    expect(editor.getJSON().content?.some((node) => node.type === "attachment")).toBe(true);
  });

  it("releases an undecodable preview while keeping its upload and retry available", async () => {
    const first = deferred<ScribeAttachment>();
    const second = deferred<ScribeAttachment>();
    const upload = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const editor = createEditor({ upload, resolve: vi.fn() });
    editor.commands.uploadAttachments([file()]);
    await flush();
    preview(editor)!.dispatchEvent(new Event("error"));
    expect(preview(editor)).toBeNull();
    expect(editor.view.dom.textContent).toContain("[Uploading Screenshot.png…]");
    expect(getScribePendingAttachments(editor)[0].phase).toBe("uploading");
    expect(revokeObjectURL).toHaveBeenCalledOnce();
    first.reject(new Error("Connection interrupted"));
    await flush();
    editor.commands.retryAttachmentUpload(getScribePendingAttachments(editor)[0].uploadId);
    await flush();
    expect(preview(editor)).toBeNull();
    second.resolve(attachment);
    await flush();
    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(revokeObjectURL).toHaveBeenCalledOnce();
    expect(editor.getJSON().content?.some((node) => node.type === "attachment")).toBe(true);
  });
});
