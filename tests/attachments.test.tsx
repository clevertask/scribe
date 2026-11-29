import { Editor, generateHTML, generateJSON } from "@tiptap/core";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Theme } from "@radix-ui/themes";
import { Scribe, type ScribeRef } from "../lib/components/Scribe";
import { initExtensions } from "../lib/components/Scribe/extension";
import { getScribePendingAttachments } from "../lib/components/Scribe/extension/attachment";
import { createScribeSchemaExtensions } from "../lib/schema";
import type { ScribeAttachment, ScribeAttachmentOptions } from "../lib/attachments";
import { html2md, md2html } from "../lib/utils";

const attachment: ScribeAttachment = {
  attachmentId: "attachment_123",
  name: "Test document.pdf",
  mimeType: "application/pdf",
  size: 1234,
  kind: "file",
};
const picture: ScribeAttachment = {
  attachmentId: "picture_123",
  name: "Screen.png",
  mimeType: "image/png",
  size: 42,
  kind: "image",
};
const file = () => new File(["hello"], attachment.name, { type: attachment.mimeType });
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const flush = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};
const editors: Editor[] = [];
const createEditor = (
  options?: ScribeAttachmentOptions,
  content = "<p>AB</p><p>Tail</p>",
  editable = true,
) => {
  const editor = new Editor({
    content,
    editable,
    extensions: initExtensions({ attachments: options }),
  });
  editors.push(editor);
  return editor;
};
afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy());
});

describe("durable attachment schema", () => {
  it("round-trips images/files with no provider URLs through browser, headless and Markdown", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "attachment", attrs: attachment },
        { type: "attachment", attrs: picture },
      ],
    };
    const extensions = createScribeSchemaExtensions();
    const html = generateHTML(doc, extensions);
    expect(html).toContain('data-attachment-id="attachment_123"');
    expect(html).not.toMatch(/src=|href=|base64/);
    expect(generateJSON(html, extensions)).toEqual(doc);
    expect(generateJSON(html, initExtensions({}))).toEqual(doc);
    expect(generateJSON(md2html(html2md(html)), extensions)).toEqual(doc);
  });

  it("does not turn malformed attachment markup into a trusted reference", () => {
    const html =
      '<div data-type="attachment" data-attachment-id="../bad" data-name="bad" data-mime-type="text/html" data-kind="image" data-size="-1">bad</div>';
    expect(
      generateJSON(html, createScribeSchemaExtensions()).content?.some(
        (node) => node.type === "attachment",
      ),
    ).toBe(false);
  });

  it("preserves existing URL images", () => {
    const editor = createEditor(
      undefined,
      '<p><img src="https://example.com/existing.png" alt="Existing"></p>',
    );
    expect(editor.getHTML()).toContain('src="https://example.com/existing.png"');
  });
});

describe("uploads and local pending state", () => {
  it("keeps other uploads anchored when the first file replaces an empty paragraph", async () => {
    const first = deferred<ScribeAttachment>();
    const second = deferred<ScribeAttachment>();
    const cancelUpload = vi.fn().mockResolvedValue(undefined);
    const upload = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const editor = createEditor({ upload, resolve: vi.fn(), cancelUpload }, "<p></p>");
    editor.commands.uploadAttachments([file(), file()], 1);
    await flush();
    first.resolve(attachment);
    await flush();
    second.resolve({ ...attachment, attachmentId: "second_attachment" });
    await flush();
    expect(editor.getJSON().content?.filter((node) => node.type === "attachment")).toHaveLength(2);
    expect(cancelUpload).not.toHaveBeenCalled();
  });
  it("keeps binary/pending state out of content, maps the original insertion point and leaves the caret alone", async () => {
    const result = deferred<ScribeAttachment>();
    const pending = vi.fn();
    const upload = vi.fn(() => result.promise);
    const editor = createEditor({ upload, onPendingChange: pending, resolve: vi.fn() });
    const original = editor.getHTML();
    editor.commands.uploadAttachments([file()], 2);
    await flush();
    expect(editor.getHTML()).toBe(original);
    expect(getScribePendingAttachments(editor)).toHaveLength(1);
    editor.commands.insertContentAt(1, "X");
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    result.resolve({
      ...attachment,
      url: "https://secret.test/signed",
      raw: "base64",
    } as ScribeAttachment);
    await flush();
    expect(editor.getJSON().content).toMatchObject([
      { type: "paragraph", content: [{ text: "XA" }] },
      { type: "attachment", attrs: attachment },
      { type: "paragraph", content: [{ text: "B" }] },
      { type: "paragraph", content: [{ text: "Tail" }] },
    ]);
    expect(editor.state.selection.$from.parent.textContent).toBe("Tail");
    expect(editor.getHTML()).not.toMatch(/secret|base64|Uploading/);
    expect(pending).toHaveBeenLastCalledWith(0);
  });

  it("retains failed jobs for retry and reuses the same idempotency key", async () => {
    const upload = vi
      .fn()
      .mockRejectedValueOnce(new Error("Quota exceeded"))
      .mockResolvedValueOnce(attachment);
    const pending = vi.fn();
    const editor = createEditor({ upload, onPendingChange: pending, resolve: vi.fn() });
    editor.commands.uploadAttachments([file()]);
    await flush();
    const job = getScribePendingAttachments(editor)[0];
    expect(job).toMatchObject({ phase: "failed", error: "Quota exceeded" });
    expect(job.uploadId).toMatch(/^[0-9a-f-]{36}$/);
    expect(pending).toHaveBeenLastCalledWith(1);
    editor.commands.retryAttachmentUpload(job.uploadId);
    await flush();
    expect(upload.mock.calls[0][1].uploadId).toBe(upload.mock.calls[1][1].uploadId);
    expect(upload.mock.calls[0][1].signal).not.toBe(upload.mock.calls[1][1].signal);
    expect(getScribePendingAttachments(editor)).toEqual([]);
    expect(editor.getJSON().content?.filter((node) => node.type === "attachment")).toHaveLength(1);
  });

  it("tracks edits made in the same turn as the upload command", async () => {
    const result = deferred<ScribeAttachment>();
    const editor = createEditor({ upload: () => result.promise, resolve: vi.fn() });
    editor.commands.uploadAttachments([file()], 2);
    editor.commands.insertContentAt(1, "X");
    await flush();
    result.resolve(attachment);
    await flush();
    expect(editor.getJSON().content?.[0]).toMatchObject({ content: [{ text: "XA" }] });
    expect(editor.getJSON().content?.[1]).toMatchObject({ type: "attachment", attrs: attachment });
  });

  it("blocks native file paste when upload is temporarily disabled", async () => {
    const onError = vi.fn();
    const editor = createEditor({ resolve: vi.fn(), onError });
    const paste = { clipboardData: { files: [file()] }, preventDefault: vi.fn() };
    let handled = false;
    editor.view.someProp("handlePaste", (handler) => {
      handled = Boolean(handler(editor.view, paste as unknown as ClipboardEvent, undefined!));
      return handled;
    });
    expect(handled).toBe(true);
    expect(paste.preventDefault).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: "File uploads are unavailable right now." }),
    );
    expect(editor.getHTML()).toBe("<p>AB</p><p>Tail</p>");
  });

  it.each(["cancel", "dispose"])("aborts and ignores late completion after %s", async (action) => {
    const result = deferred<ScribeAttachment>();
    const upload = vi.fn(() => result.promise);
    const cancelUpload = vi.fn().mockResolvedValue(undefined);
    const pending = vi.fn();
    const editor = createEditor({
      upload,
      cancelUpload,
      onPendingChange: pending,
      resolve: vi.fn(),
    });
    editor.commands.uploadAttachments([file()]);
    await flush();
    const id = getScribePendingAttachments(editor)[0].uploadId;
    if (action === "cancel") editor.commands.cancelAttachmentUpload(id);
    else editor.destroy();
    await flush();
    result.resolve(attachment);
    await flush();
    expect(upload.mock.calls[0][1].signal.aborted).toBe(true);
    expect(cancelUpload).toHaveBeenCalledExactlyOnceWith(id);
    expect(pending).toHaveBeenLastCalledWith(0);
    expect(editor.getJSON().content?.some((node) => node.type === "attachment")).toBe(false);
  });

  it("cleans a failed upload when explicitly cancelled", async () => {
    const cancelUpload = vi.fn().mockResolvedValue(undefined);
    const editor = createEditor({
      upload: vi.fn().mockRejectedValue(new Error("Network unavailable")),
      resolve: vi.fn(),
      cancelUpload,
    });
    editor.commands.uploadAttachments([file()]);
    await flush();
    const id = getScribePendingAttachments(editor)[0].uploadId;
    editor.commands.cancelAttachmentUpload(id);
    await flush();
    expect(cancelUpload).toHaveBeenCalledExactlyOnceWith(id);
    expect(getScribePendingAttachments(editor)).toEqual([]);
  });

  it("cancels when the original insertion location is removed", async () => {
    const result = deferred<ScribeAttachment>();
    const cancelUpload = vi.fn().mockResolvedValue(undefined);
    const editor = createEditor({ upload: () => result.promise, resolve: vi.fn(), cancelUpload });
    editor.commands.uploadAttachments([file()], 2);
    await flush();
    editor.commands.deleteRange({ from: 0, to: 4 });
    await flush();
    result.resolve(attachment);
    await flush();
    expect(cancelUpload).toHaveBeenCalledTimes(1);
    expect(editor.getJSON().content?.some((node) => node.type === "attachment")).toBe(false);
  });

  it("does not silently insert invalid upload results", async () => {
    const editor = createEditor({
      upload: vi.fn().mockResolvedValue({ ...attachment, attachmentId: "../../private" }),
      resolve: vi.fn(),
    });
    editor.commands.uploadAttachments([file()]);
    await flush();
    expect(getScribePendingAttachments(editor)[0].phase).toBe("failed");
    expect(editor.getJSON().content?.some((node) => node.type === "attachment")).toBe(false);
  });

  it("denies uploads in read-only editors and without an upload host", () => {
    const upload = vi.fn();
    expect(
      createEditor({ upload, resolve: vi.fn() }, "<p>Read</p>", false).commands.uploadAttachments([
        file(),
      ]),
    ).toBe(false);
    expect(createEditor().commands.uploadAttachments([file()])).toBe(false);
    expect(upload).not.toHaveBeenCalled();
  });

  it("routes native paste and drop files through the same upload host", async () => {
    const upload = vi.fn().mockResolvedValue(attachment);
    const editor = createEditor({ upload, resolve: vi.fn() });
    const paste = { clipboardData: { files: [file()] }, preventDefault: vi.fn() };
    editor.view.someProp("handlePaste", (handler) =>
      handler(editor.view, paste as unknown as ClipboardEvent, undefined!),
    );
    await flush();
    expect(paste.preventDefault).toHaveBeenCalled();
    const drop = {
      dataTransfer: { files: [file()] },
      clientX: 0,
      clientY: 0,
      preventDefault: vi.fn(),
    };
    vi.spyOn(editor.view, "posAtCoords").mockReturnValue({ pos: 1, inside: -1 });
    editor.view.someProp("handleDrop", (handler) =>
      handler(editor.view, drop as unknown as DragEvent, undefined!, false),
    );
    await flush();
    expect(drop.preventDefault).toHaveBeenCalled();
    expect(upload).toHaveBeenCalledTimes(2);
  });
});

describe("attachment views and controls", () => {
  it("resolves a private image in read mode without serializing its signed URL", async () => {
    const resolve = vi.fn().mockResolvedValue({ url: "https://files.test/image?secret=yes" });
    const editor = createEditor(
      { resolve },
      generateHTML(
        { type: "doc", content: [{ type: "attachment", attrs: picture }] },
        createScribeSchemaExtensions(),
      ),
      false,
    );
    await flush();
    expect(editor.view.dom.querySelector("img")?.src).toBe("https://files.test/image?secret=yes");
    expect(editor.getHTML()).not.toContain("secret");
    expect(resolve).toHaveBeenCalledWith(picture, expect.objectContaining({ download: false }));
    const requestsBeforeError = resolve.mock.calls.length;
    fireEvent.error(editor.view.dom.querySelector("img")!);
    await flush();
    expect(resolve).toHaveBeenCalledTimes(requestsBeforeError + 1);
  });

  it("rejects unsafe runtime URLs", async () => {
    const editor = createEditor(
      { resolve: vi.fn().mockResolvedValue({ url: "javascript:alert(1)" }) },
      generateHTML(
        { type: "doc", content: [{ type: "attachment", attrs: picture }] },
        createScribeSchemaExtensions(),
      ),
      false,
    );
    await flush();
    expect(editor.view.dom.querySelector("img")?.hasAttribute("src")).toBe(false);
    expect(editor.view.dom.textContent).toContain("File unavailable");
  });

  it("shows progress, failure, retry and cancel controls and uses current callbacks", async () => {
    const firstUpload = vi.fn();
    const secondResult = deferred<ScribeAttachment>();
    const secondUpload = vi.fn((_file, context) => {
      context.onProgress(0.5);
      return secondResult.promise;
    });
    const ref = createRef<ScribeRef>();
    const props = { upload: firstUpload, resolve: vi.fn() };
    const { rerender } = render(
      <Theme>
        <Scribe ref={ref} attachments={props} />
      </Theme>,
    );
    rerender(
      <Theme>
        <Scribe ref={ref} attachments={{ ...props, upload: secondUpload }} />
      </Theme>,
    );
    fireEvent.change(screen.getByLabelText("Choose attachments"), { target: { files: [file()] } });
    await waitFor(() => expect(screen.getByRole("progressbar")).toHaveAttribute("value", "0.5"));
    expect(firstUpload).not.toHaveBeenCalled();
    await act(async () => {
      secondResult.reject(new Error("Upload interrupted"));
      await flush();
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Upload interrupted");
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: `Cancel upload of ${attachment.name}` }));
    await waitFor(() =>
      expect(screen.queryByRole("list", { name: "Attachment uploads" })).toBeNull(),
    );
  });
});
