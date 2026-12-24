// @vitest-environment node
import { createServer, request, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAttachmentDemoStorage } from "../e2e/consumer/attachment-storage";

const firstId = "00000000-0000-0000-0000-000000000001";
const secondId = "00000000-0000-0000-0000-000000000002";
const thirdId = "00000000-0000-0000-0000-000000000003";

describe("local attachment demo storage", () => {
  let server: Server;
  let origin: string;
  beforeEach(async () => {
    const middleware = createAttachmentDemoStorage({ fileBytes: 8, totalBytes: 10, entries: 10 });
    server = createServer((incoming, response) => {
      void middleware(incoming, response, () => {
        response.statusCode = 404;
        response.end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    origin = "http://127.0.0.1:" + address.port;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  const endpoint = (id: string) => origin + "/__attachment-fixture/" + id;
  const put = (id: string, body: string, mimeType = "image/png", from = origin) =>
    fetch(endpoint(id), {
      method: "PUT",
      headers: {
        Origin: from,
        "Content-Type": mimeType,
        "X-Attachment-Name": encodeURIComponent("photo é.png"),
      },
      body,
    });

  it("serves original bytes with image and download dispositions", async () => {
    expect((await put(firstId, "image")).status).toBe(204);
    const image = await fetch(endpoint(firstId));
    expect(await image.text()).toBe("image");
    expect(image.headers.get("Content-Type")).toBe("image/png");
    expect(image.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(image.headers.get("Cache-Control")).toBe("no-store");
    expect(image.headers.get("Content-Disposition")).toBe(
      "inline; filename*=UTF-8''photo%20%C3%A9.png",
    );
    const download = await fetch(endpoint(firstId) + "?download=true");
    expect(download.headers.get("Content-Disposition")).toMatch(/^attachment;/);
    expect(await download.text()).toBe("image");
    expect((await put(secondId, "pdf", "application/pdf")).status).toBe(204);
    expect((await fetch(endpoint(secondId))).headers.get("Content-Disposition")).toMatch(
      /^attachment;/,
    );
  });

  it("rejects writes from another origin and unsupported content", async () => {
    expect((await put(firstId, "image", "image/png", "https://example.invalid")).status).toBe(403);
    expect((await put(firstId, "svg", "image/svg+xml")).status).toBe(415);
    expect((await fetch(endpoint(firstId))).status).toBe(404);
  });

  it("serves seekable MP4 ranges without truncating downloads", async () => {
    expect((await put(firstId, "record", "video/mp4")).status).toBe(204);
    const getRange = (range: string) => fetch(endpoint(firstId), { headers: { Range: range } });
    const chunk = await getRange("bytes=2-4");
    expect(chunk.status).toBe(206);
    expect(chunk.headers.get("Content-Range")).toBe("bytes 2-4/6");
    expect(chunk.headers.get("Content-Disposition")).toMatch(/^inline;/);
    expect(await chunk.text()).toBe("cor");
    expect(await (await getRange("bytes=4-")).text()).toBe("rd");
    expect((await getRange("bytes=6-")).status).toBe(416);
    const download = await fetch(endpoint(firstId) + "?download=true");
    expect(download.headers.get("Content-Disposition")).toMatch(/^attachment;/);
    expect(await download.text()).toBe("record");
  });

  it("enforces the file limit on chunked bytes and releases rejected reservations", async () => {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const upload = request(
        endpoint(firstId),
        {
          method: "PUT",
          headers: {
            Origin: origin,
            "Content-Type": "image/png",
            "X-Attachment-Name": "large.png",
          },
        },
        (response) => {
          response.resume();
          response.on("end", () => resolve(response.statusCode));
        },
      );
      upload.on("error", reject);
      upload.write("123456");
      upload.end("789");
    });
    expect(status).toBe(413);
    expect((await put(secondId, "12345678")).status).toBe(204);
  });

  it("bounds total bytes and removes cancelled files without restoring them on a late PUT", async () => {
    expect((await put(firstId, "123456")).status).toBe(204);
    expect((await put(secondId, "12345")).status).toBe(507);
    expect((await put(secondId, "1234")).status).toBe(204);
    expect(
      (await fetch(endpoint(firstId), { method: "DELETE", headers: { Origin: origin } })).status,
    ).toBe(204);
    expect((await fetch(endpoint(firstId))).status).toBe(404);
    expect((await put(firstId, "late")).status).toBe(409);
    expect((await put(thirdId, "123456")).status).toBe(204);
  });
});
