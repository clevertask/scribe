import { Editor, generateHTML } from "@tiptap/core";
import { Theme } from "@radix-ui/themes";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef, useEffect, useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ScribeAttachment, ScribeAttachmentOptions } from "../lib/attachments";
import { Scribe, type ScribeRef } from "../lib/components/Scribe";
import { initExtensions } from "../lib/components/Scribe/extension";
import { getScribePendingAttachments } from "../lib/components/Scribe/extension/attachment";
import { createScribeSchemaExtensions } from "../lib/schema";

const picture: ScribeAttachment = {
  attachmentId: "picture_123",
  name: "Screenshot.png",
  mimeType: "image/png",
  size: 5,
  kind: "image",
};
const file: ScribeAttachment = {
  attachmentId: "file_123",
  name: "Notes.txt",
  mimeType: "text/plain",
  size: 5,
  kind: "file",
};
const html = generateHTML(
  { type: "doc", content: [picture, file].map((attrs) => ({ type: "attachment", attrs })) },
  createScribeSchemaExtensions(),
);
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};
const flush = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const externalEditors: Editor[] = [];
afterEach(() => externalEditors.splice(0).forEach((editor) => editor.destroy()));

const mount = (mode: string, initialOptions?: ScribeAttachmentOptions, editable = false) => {
  let currentOptions = initialOptions;
  const externalEditor =
    mode === "external"
      ? new Editor({
          content: html,
          editable,
          extensions: initExtensions({}, undefined, () => currentOptions),
        })
      : undefined;
  if (externalEditor) externalEditors.push(externalEditor);
  const ref = createRef<ScribeRef>();
  const element = () => (
    <Theme>
      <Scribe
        ref={ref}
        content={externalEditor ? undefined : html}
        externalEditor={externalEditor}
        attachments={currentOptions}
        editable={editable}
      />
    </Theme>
  );
  let view = render(element());
  return {
    ref,
    editor: ref.current!.editor,
    rerender(options?: ScribeAttachmentOptions) {
      currentOptions = options;
      view.rerender(element());
    },
    remount() {
      view.unmount();
      view = render(element());
    },
  };
};

describe.each(["owned", "external"])("live attachment options in %s Scribe", (mode) => {
  it("enables existing attachments, avoids refetching for stable resolvers and clears removed capability", async () => {
    const resolve = vi.fn().mockResolvedValue({ url: "https://files.test/current-image" });
    const view = mount(mode);
    const original = view.editor.getJSON();
    const image = screen.getByRole("img", { name: picture.name });
    expect(screen.getByRole("button", { name: `Download ${picture.name}` })).toBeDisabled();
    expect(screen.getByRole("button", { name: `Download ${file.name}` })).toBeDisabled();
    view.rerender({ resolve });
    await flush();
    expect(image).toHaveAttribute("src", "https://files.test/current-image");
    expect(screen.getByRole("button", { name: `Download ${picture.name}` })).toBeEnabled();
    expect(screen.getByRole("button", { name: `Download ${file.name}` })).toBeEnabled();
    const requests = resolve.mock.calls.length;
    view.rerender({ resolve });
    await flush();
    expect(resolve).toHaveBeenCalledTimes(requests);
    view.rerender();
    await flush();
    expect(image).not.toHaveAttribute("src");
    expect(screen.getByRole("button", { name: `Download ${picture.name}` })).toBeDisabled();
    expect(screen.getByRole("button", { name: `Download ${file.name}` })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Retry", exact: true })).toBeNull();
    expect(view.ref.current!.editor).toBe(view.editor);
    expect(view.editor.getJSON()).toEqual(original);
  });

  it.each(["replace", "remove"])(
    "aborts and ignores an old preview after resolver %s",
    async (action) => {
      const first = deferred<{ url: string }>();
      const oldResolve = vi.fn((_attachment, _context) => first.promise);
      const next = deferred<{ url: string }>();
      const nextResolve = vi.fn(() => next.promise);
      const view = mount(mode, { resolve: oldResolve });
      await flush();
      const signal = oldResolve.mock.calls.at(-1)![1].signal;
      view.rerender(action === "replace" ? { resolve: nextResolve } : undefined);
      await flush();
      expect(signal.aborted).toBe(true);
      first.resolve({ url: "https://files.test/obsolete-image" });
      await flush();
      const image = screen.getByRole("img", { name: picture.name });
      expect(image).not.toHaveAttribute("src");
      if (action === "replace") {
        next.resolve({ url: "https://files.test/replacement-image" });
        await flush();
        expect(image).toHaveAttribute("src", "https://files.test/replacement-image");
      } else {
        expect(screen.getByRole("button", { name: `Download ${picture.name}` })).toBeDisabled();
      }
      expect(view.editor.getHTML()).not.toContain("https://files.test");
    },
  );

  it.each(["replace", "remove"])(
    "aborts an old download after resolver %s without reopening or changing newer controls",
    async (action) => {
      const oldDownload = deferred<{ url: string }>();
      const nextDownload = deferred<{ url: string }>();
      const oldResolve = vi.fn((_attachment, { download }) =>
        download ? oldDownload.promise : Promise.resolve({ url: "https://files.test/image" }),
      );
      const nextResolve = vi.fn((_attachment, { download }) =>
        download ? nextDownload.promise : Promise.resolve({ url: "https://files.test/new-image" }),
      );
      const clickedUrls: string[] = [];
      vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function () {
        clickedUrls.push(this.href);
      });
      const view = mount(mode, { resolve: oldResolve });
      await flush();
      const button = screen.getByRole("button", { name: `Download ${file.name}` });
      fireEvent.click(button);
      const signal = oldResolve.mock.calls.at(-1)![1].signal;
      view.rerender(action === "replace" ? { resolve: nextResolve } : undefined);
      await flush();
      expect(signal.aborted).toBe(true);
      if (action === "replace") fireEvent.click(button);
      oldDownload.resolve({ url: "https://files.test/obsolete-download" });
      await flush();
      expect(clickedUrls).toEqual([]);
      expect(button).toBeDisabled();
      if (action === "replace") {
        nextDownload.resolve({ url: "https://files.test/current-download" });
        await flush();
        expect(clickedUrls).toEqual(["https://files.test/current-download"]);
        expect(button).toBeEnabled();
      }
    },
  );

  it("keeps the editor, saved document and pending upload intact when the resolver changes", async () => {
    const pending = deferred<ScribeAttachment>();
    const upload = vi.fn((_file, _context) => pending.promise);
    const resolve = vi.fn().mockResolvedValue({ url: "https://files.test/first-image" });
    const view = mount(mode, { upload, resolve }, true);
    await flush();
    fireEvent.change(screen.getByLabelText("Choose attachments"), {
      target: { files: [new File(["notes"], "Pending.txt", { type: "text/plain" })] },
    });
    await flush();
    const original = view.editor.getJSON();
    const jobs = getScribePendingAttachments(view.editor);
    const signal = upload.mock.calls[0][1].signal;
    view.rerender({
      upload,
      resolve: vi.fn().mockResolvedValue({ url: "https://files.test/next-image" }),
    });
    await flush();
    expect(view.ref.current!.editor).toBe(view.editor);
    expect(view.editor.getJSON()).toEqual(original);
    expect(getScribePendingAttachments(view.editor)).toEqual(jobs);
    expect(signal.aborted).toBe(false);
    expect(upload).toHaveBeenCalledOnce();
    pending.resolve({ ...file, attachmentId: "completed_upload" });
    await flush();
    expect(getScribePendingAttachments(view.editor)).toEqual([]);
    expect(
      view.editor.getJSON().content?.filter((node) => node.type === "attachment"),
    ).toHaveLength(3);
  });
});

it("synchronizes caller-owned attachment views after Scribe unmounts and remounts", async () => {
  const view = mount("external");
  view.remount();
  expect(view.editor.isDestroyed).toBe(false);
  const resolve = vi.fn().mockResolvedValue({ url: "https://files.test/remounted-image" });
  view.rerender({ resolve });
  await flush();
  expect(screen.getByRole("img", { name: picture.name })).toHaveAttribute(
    "src",
    "https://files.test/remounted-image",
  );
  expect(screen.getByRole("button", { name: `Download ${picture.name}` })).toBeEnabled();
  expect(view.ref.current!.editor).toBe(view.editor);
  view.rerender();
  await flush();
  expect(screen.getByRole("img", { name: picture.name })).not.toHaveAttribute("src");
});

it("reads external getter refs after the parent's passive effects update them", async () => {
  const Host = ({ options }: { options?: ScribeAttachmentOptions }) => {
    const optionsRef = useRef(options);
    useEffect(() => {
      optionsRef.current = options;
    }, [options]);
    const [editor] = useState(() => {
      const externalEditor = new Editor({
        content: html,
        editable: false,
        extensions: initExtensions({}, undefined, () => optionsRef.current),
      });
      externalEditors.push(externalEditor);
      return externalEditor;
    });
    return (
      <Theme>
        <Scribe externalEditor={editor} attachments={options} editable={false} />
      </Theme>
    );
  };
  const { rerender } = render(<Host />);
  const result = deferred<{ url: string }>();
  const resolve = vi.fn((_attachment, _context) => result.promise);
  rerender(<Host options={{ resolve }} />);
  await flush();
  expect(resolve).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: `Download ${picture.name}` })).toBeEnabled();
  const signal = resolve.mock.calls[0][1].signal;
  rerender(<Host />);
  result.resolve({ url: "https://files.test/obsolete-parent-image" });
  await flush();
  expect(signal.aborted).toBe(true);
  expect(screen.getByRole("img", { name: picture.name })).not.toHaveAttribute("src");
  expect(screen.getByRole("button", { name: `Download ${picture.name}` })).toBeDisabled();
});
