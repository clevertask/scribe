import { Editor } from "@tiptap/core";
import { Theme } from "@radix-ui/themes";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { Scribe, type ScribeRef } from "../lib/components/Scribe";
import { initExtensions } from "../lib/components/Scribe/extension";
import { getScribePendingAttachments } from "../lib/components/Scribe/extension/attachment";
import { getSuggestionItems } from "../lib/components/Scribe/extension/slashCommand/items";

const getAttachmentCommand = (editor: Editor, query = "") =>
  getSuggestionItems({ editor, query }).find((item) => item.title === "Attach files");

describe("attachment slash command", () => {
  it("follows the current upload capability and edit mode", () => {
    const ref = createRef<ScribeRef>();
    const options = { upload: vi.fn(), resolve: vi.fn() };
    const { rerender } = render(
      <Theme>
        <Scribe ref={ref} />
      </Theme>,
    );
    const editor = ref.current!.editor;
    expect(getAttachmentCommand(editor)).toBeUndefined();

    rerender(
      <Theme>
        <Scribe ref={ref} attachments={options} />
      </Theme>,
    );
    for (const query of ["attach", "upload", "file", "image", "document", "video"]) {
      expect(getAttachmentCommand(editor, query)).toBeDefined();
    }
    const command = getAttachmentCommand(editor)!;
    rerender(
      <Theme>
        <Scribe ref={ref} attachments={options} editable={false} />
      </Theme>,
    );
    expect(getAttachmentCommand(editor)).toBeUndefined();
    command.command({ editor, range: { from: 1, to: 1 }, props: command });

    rerender(
      <Theme>
        <Scribe ref={ref} attachments={options} editable />
      </Theme>,
    );
    expect(getAttachmentCommand(editor)).toBeDefined();
    rerender(
      <Theme>
        <Scribe ref={ref} attachments={{ resolve: options.resolve }} />
      </Theme>,
    );
    expect(getAttachmentCommand(editor)).toBeUndefined();
    command.command({ editor, range: { from: 1, to: 1 }, props: command });
    expect(options.upload).not.toHaveBeenCalled();
  });

  it("removes only the slash range before opening the picker synchronously and allows cancellation", () => {
    const ref = createRef<ScribeRef>();
    const upload = vi.fn();
    render(
      <Theme>
        <Scribe
          ref={ref}
          content="<p>Before /upload After</p>"
          attachments={{ upload, resolve: vi.fn() }}
        />
      </Theme>,
    );
    const editor = ref.current!.editor;
    const input = screen.getByLabelText("Choose attachments");
    const picker = vi.spyOn(input, "click").mockImplementation(() => {
      expect(editor.getText()).toBe("Before  After");
      expect(editor.state.selection.from).toBe(8);
    });
    const command = getAttachmentCommand(editor, "upload")!;
    act(() => {
      editor.commands.setTextSelection(15);
      command.command({ editor, range: { from: 8, to: 15 }, props: command });
      expect(picker).toHaveBeenCalledOnce();
    });
    fireEvent.change(input, { target: { files: [] } });
    expect(upload).not.toHaveBeenCalled();
    expect(getScribePendingAttachments(editor)).toEqual([]);
    expect(editor.getHTML()).toBe("<p>Before  After</p>");
    fireEvent.click(screen.getByRole("button", { name: "Attach files" }));
    expect(picker).toHaveBeenCalledTimes(2);
  });

  it("uses the picker belonging to an externally owned editor and detaches on unmount", () => {
    const options = { upload: vi.fn(), resolve: vi.fn() };
    const externalEditor = new Editor({ extensions: initExtensions({ attachments: options }) });
    const firstRef = createRef<ScribeRef>();
    // A configured editor without mounted upload controls has no usable picker.
    expect(getAttachmentCommand(externalEditor)).toBeUndefined();
    const { unmount } = render(
      <Theme>
        <Scribe ref={firstRef} attachments={options} />
        <Scribe externalEditor={externalEditor} attachments={options} />
      </Theme>,
    );
    const [firstInput, secondInput] = screen.getAllByLabelText("Choose attachments");
    const firstPicker = vi.spyOn(firstInput, "click").mockImplementation(() => {});
    const secondPicker = vi.spyOn(secondInput, "click").mockImplementation(() => {});
    const command = getAttachmentCommand(externalEditor)!;
    act(() => {
      command.command({ editor: externalEditor, range: { from: 1, to: 1 }, props: command });
    });
    expect(secondPicker).toHaveBeenCalledOnce();
    expect(firstPicker).not.toHaveBeenCalled();
    expect(getAttachmentCommand(firstRef.current!.editor)).toBeDefined();
    unmount();
    expect(externalEditor.isDestroyed).toBe(false);
    expect(getAttachmentCommand(externalEditor)).toBeUndefined();
    externalEditor.destroy();
  });
});
