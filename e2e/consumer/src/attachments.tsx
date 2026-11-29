import { Scribe, type ScribeAttachmentOptions } from "@clevertask/scribe";
import { Theme } from "@radix-ui/themes";
import { useMemo, useState } from "react";

/** A local transport fixture: no credentials or external storage services. */
export const AttachmentsFixture = () => {
  const [editable, setEditable] = useState(true);
  const [pending, setPending] = useState(0);
  const [cancelled, setCancelled] = useState(0);
  const [html, setHtml] = useState(
    sessionStorage.getItem("attachment-fixture") ?? "<p>Before.</p><p>After.</p>",
  );
  const [initialContent] = useState(html);
  const attachments = useMemo<ScribeAttachmentOptions>(() => {
    const failed = new Set<string>();
    return {
      accept: "image/png,image/jpeg,image/webp,application/pdf,text/plain",
      onPendingChange: setPending,
      cancelUpload: async () => {
        setCancelled((count) => count + 1);
      },
      upload: async (file, { signal, uploadId, onProgress }) => {
        onProgress(0.5);
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            signal.removeEventListener("abort", abort);
            resolve();
          }, 1200);
          const abort = () => {
            clearTimeout(timer);
            reject(new DOMException("Cancelled", "AbortError"));
          };
          signal.addEventListener("abort", abort, { once: true });
        });
        if (file.name.startsWith("retry") && !failed.has(uploadId)) {
          failed.add(uploadId);
          throw new Error("Connection interrupted. Try again.");
        }
        onProgress(1);
        return {
          attachmentId: uploadId,
          name: file.name,
          mimeType: file.type,
          size: file.size,
          kind: file.type.startsWith("image/") ? "image" : "file",
        };
      },
      resolve: async (attachment, { download }) => ({
        url:
          attachment.kind === "image" && !download
            ? "/link-preview-assets/edward-jacket.svg"
            : "/attachment-fixture.txt",
      }),
    };
  }, []);
  return (
    <Theme>
      <main style={{ maxWidth: 760, margin: "1rem auto", padding: "1rem" }}>
        <h1>Attachments</h1>
        <button type="button" onClick={() => setEditable((value) => !value)}>
          {editable ? "Read document" : "Edit document"}
        </button>
        <output aria-label="Pending uploads">{pending}</output>
        <output aria-label="Cancelled uploads">{cancelled}</output>
        <Scribe
          attachments={attachments}
          content={initialContent}
          editable={editable}
          onContentChange={({ htmlContent }) => {
            const content = String(htmlContent);
            setHtml(content);
            sessionStorage.setItem("attachment-fixture", content);
          }}
        />
        <output data-testid="attachment-html" hidden>
          {html}
        </output>
      </main>
    </Theme>
  );
};
