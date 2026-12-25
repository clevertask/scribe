import { Scribe, type ScribeAttachmentOptions, type ScribeRef } from "@clevertask/scribe";
import { Button, Flex, Text, Theme } from "@radix-ui/themes";
import { useMemo, useRef, useState } from "react";

const samples = new WeakSet<File>();

/** A local transport fixture: no credentials or external storage services. */
export const AttachmentsFixture = () => {
  const scribe = useRef<ScribeRef>(null);
  const addSample = async () => {
    const response = await fetch("/sample-video.mp4");
    if (!response.ok) throw new Error("Could not load the sample recording.");
    const sample = new File([await response.blob()], "Sample recording.mp4", { type: "video/mp4" });
    samples.add(sample);
    scribe.current?.editor.commands.uploadAttachments([sample]);
  };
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
      accept: "image/png,image/jpeg,image/webp,video/mp4,application/pdf,text/plain",
      onPendingChange: setPending,
      cancelUpload: async (uploadId) => {
        setCancelled((count) => count + 1);
        const response = await fetch("/__attachment-fixture/" + uploadId, { method: "DELETE" });
        if (!response.ok) throw new Error(await response.text());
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
        const response = await fetch("/__attachment-fixture/" + uploadId, {
          method: "PUT",
          headers: {
            "Content-Type": file.type,
            "X-Attachment-Name": encodeURIComponent(file.name),
          },
          body: file,
          signal,
        });
        if (!response.ok) throw new Error(await response.text());
        onProgress(1);
        return {
          attachmentId: uploadId,
          name: file.name,
          mimeType: file.type,
          size: file.size,
          kind: file.type.startsWith("image/") ? "image" : "file",
          timestamps: samples.has(file)
            ? [
                { timeMs: 0, label: "Select tasks" },
                { timeMs: 5000, label: "Start review" },
                { timeMs: 55000, label: "Review complete" },
              ]
            : undefined,
        };
      },
      resolve: async (attachment, { download }) => ({
        url:
          "/__attachment-fixture/" + attachment.attachmentId + (download ? "?download=true" : ""),
      }),
    };
  }, []);
  return (
    <Theme>
      <main style={{ maxWidth: 760, margin: "1rem auto", padding: "1rem" }}>
        <h1>Attachments</h1>
        <p>
          Files stay in this local demo until the server restarts. The one-minute sample includes a
          50-second wait between starting the review and seeing the result.
        </p>
        <Flex wrap="wrap" align="center" gap="3" mb="4">
          <Button type="button" variant="soft" onClick={() => setEditable((value) => !value)}>
            {editable ? "Read document" : "Edit document"}
          </Button>
          {editable && (
            <Button type="button" onClick={addSample}>
              Insert sample video
            </Button>
          )}
          <Text size="2" color="gray">
            Pending <output aria-label="Pending uploads">{pending}</output>
          </Text>
          <Text size="2" color="gray">
            Cancelled <output aria-label="Cancelled uploads">{cancelled}</output>
          </Text>
        </Flex>
        <Scribe
          ref={scribe}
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
