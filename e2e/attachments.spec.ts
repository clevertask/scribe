import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

// A valid two-pixel PNG; preview dimensions and downloaded bytes identify the selected file.
const imageBytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAADklEQVR4nGP4z8AAQv8BD/kD/YURmXYAAAAASUVORK5CYII=",
  "base64",
);

test("opens the upload alias with Enter and inserts at the slash position", async ({ page }) => {
  await page.goto("/?attachments=true");
  // Arm native chooser interception before the keyboard interaction begins.
  const chooserPromise = page.waitForEvent("filechooser");
  const editor = page.getByRole("textbox", { name: "Rich text editor" });
  await editor.locator("p").first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/upload");
  await expect(
    page
      .getByRole("group", { name: "Block suggestions" })
      .getByRole("button", { name: "Attach files", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  const chooser = await chooserPromise;
  await expect(editor).not.toContainText("/upload");
  await expect(editor).toContainText("Before.");
  await expect(editor).toContainText("After.");
  await chooser.setFiles({
    name: "slash-notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("notes"),
  });
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", "0.5");
  await editor.locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Continued");
  await expect(page.getByRole("button", { name: "Download slash-notes.txt" })).toBeVisible();
  await expect(editor.locator(":scope > .scribe-attachment + p")).toHaveText("After. Continued");
  await expect(editor.locator("p").first()).toHaveText("Before.");
});

test("opens the file alias with a click, cancels cleanly and reuses the toolbar picker", async ({
  page,
}) => {
  await page.goto("/?attachments=true");
  const editor = page.getByRole("textbox", { name: "Rich text editor" });
  await editor.locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/file");
  const chooserPromise = page.waitForEvent("filechooser");
  await page
    .getByRole("group", { name: "Block suggestions" })
    .getByRole("button", { name: "Attach files", exact: true })
    .click();
  const chooser = await chooserPromise;
  await expect(editor).not.toContainText("/file");
  await chooser.setFiles([]);
  await expect(page.getByLabel("Pending uploads", { exact: true })).toHaveText("0");
  await expect(editor.locator(".scribe-attachment")).toHaveCount(0);
  const toolbarChooserPromise = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Attach files", exact: true }).click();
  await (
    await toolbarChooserPromise
  ).setFiles({ name: "toolbar.txt", mimeType: "text/plain", buffer: Buffer.from("notes") });
  await expect(page.getByRole("button", { name: "Download toolbar.txt" })).toBeVisible();
});

test("omits the attachment command when the host has no upload callback", async ({ page }) => {
  await page.goto("/");
  const editor = page.getByRole("textbox", { name: "Document content" });
  await editor.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/");
  const menu = page.getByRole("group", { name: "Block suggestions" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("button", { name: "Attach files", exact: true })).toHaveCount(0);
});

test("previews the selected image while uploading, then saves/reloads and downloads its bytes", async ({
  page,
}) => {
  let releaseUpload!: () => void;
  const uploadGate = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  await page.route("**/__attachment-fixture/*", async (route) => {
    if (route.request().method() === "PUT") await uploadGate;
    await route.continue();
  });
  await page.goto("/?attachments=true");
  const editor = page.getByRole("textbox", { name: "Rich text editor" });
  await editor.locator("p").first().click();
  await page.keyboard.press("End");
  await page.getByLabel("Choose attachments").setInputFiles({
    name: "Screenshot.png",
    mimeType: "image/png",
    buffer: imageBytes,
  });
  const pendingImage = editor.getByRole("img", { name: "Preview of Screenshot.png", exact: true });
  await expect(pendingImage).toBeVisible();
  await expect
    .poll(() => pendingImage.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(2);
  await expect(pendingImage).toHaveAttribute("src", /^blob:/);
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", "0.5");
  await expect(page.getByTestId("attachment-html")).not.toContainText("blob:");
  await editor.locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" New");
  releaseUpload();

  const completedImage = editor.getByRole("img", { name: "Screenshot.png", exact: true });
  await expect(completedImage).toBeVisible();
  await expect
    .poll(() => completedImage.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(2);
  await expect(completedImage).toHaveAttribute("src", /\/__attachment-fixture\//);
  await expect(pendingImage).toHaveCount(0);
  await expect(editor.locator("p").first()).toHaveText("Before.");
  await expect(editor.locator("p").last()).toContainText("New");
  await expect(editor.locator(":scope > .scribe-attachment + p")).toContainText("New");
  await expect(page.getByLabel("Pending uploads", { exact: true })).toHaveText("0");
  await expect(page.getByTestId("attachment-html")).not.toContainText("data:image");
  await expect(page.getByTestId("attachment-html")).not.toContainText("blob:");
  await expect(page.getByTestId("attachment-html")).not.toContainText("/__attachment-fixture/");
  await page.reload();
  await expect(completedImage).toBeVisible();
  await expect
    .poll(() => completedImage.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBe(2);
  await page.getByRole("button", { name: "Read document" }).click();
  await expect(page.getByRole("button", { name: "Attach files", exact: true })).toHaveCount(0);
  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Screenshot.png" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("Screenshot.png");
  const downloadedPath = await download.path();
  expect(downloadedPath).not.toBeNull();
  expect(await readFile(downloadedPath!)).toEqual(imageBytes);
});

test("keeps the local image preview through failure and retry, then removes it on cancellation", async ({
  page,
}) => {
  let releaseUpload!: () => void;
  let uploadStarted!: () => void;
  const uploadGate = new Promise<void>((resolve) => {
    releaseUpload = resolve;
  });
  const started = new Promise<void>((resolve) => {
    uploadStarted = resolve;
  });
  let uploadUrl = "";
  await page.route("**/__attachment-fixture/*", async (route) => {
    if (route.request().method() !== "PUT") {
      await route.continue();
      return;
    }
    uploadUrl = route.request().url();
    uploadStarted();
    await uploadGate;
    await route.abort();
  });
  await page.goto("/?attachments=true");
  await page.getByLabel("Choose attachments").setInputFiles({
    name: "retry-preview.png",
    mimeType: "image/png",
    buffer: imageBytes,
  });
  const preview = page.getByRole("img", { name: "Preview of retry-preview.png", exact: true });
  await expect(preview).toBeVisible();
  const previewUrl = await preview.getAttribute("src");
  await expect(page.getByRole("alert")).toHaveText("Connection interrupted. Try again.");
  await expect(preview).toHaveAttribute("src", previewUrl!);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await started;
  await expect(preview).toHaveAttribute("src", previewUrl!);
  await page.getByRole("button", { name: "Cancel upload of retry-preview.png" }).click();
  await expect(preview).toHaveCount(0);
  await expect(page.getByLabel("Pending uploads", { exact: true })).toHaveText("0");
  await expect(page.getByLabel("Cancelled uploads", { exact: true })).toHaveText("1");
  await expect(page.getByTestId("attachment-html")).not.toContainText("retry-preview.png");
  await expect.poll(async () => (await page.request.get(uploadUrl)).status()).toBe(404);
  releaseUpload();
});

test("retries one failed upload and cancels another without inserting it", async ({ page }) => {
  await page.goto("/?attachments=true");
  await page.getByLabel("Choose attachments").setInputFiles({
    name: "retry.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-fixture"),
  });
  await expect(page.getByRole("alert")).toHaveText("Connection interrupted. Try again.");
  await expect(page.getByLabel("Pending uploads", { exact: true })).toHaveText("1");
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByRole("button", { name: "Download retry.pdf" })).toBeVisible();
  await expect(page.locator(".scribe-attachment-image")).toBeHidden();
  await page.getByLabel("Choose attachments").setInputFiles({
    name: "cancel.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("cancel this"),
  });
  await page.getByRole("button", { name: "Cancel upload of cancel.txt" }).click();
  await expect(page.getByLabel("Cancelled uploads", { exact: true })).toHaveText("1");
  await expect(page.getByLabel("Pending uploads", { exact: true })).toHaveText("0");
  await expect(page.getByTestId("attachment-html")).not.toContainText("cancel.txt");
});

test("keeps upload controls usable in a narrow viewport", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto("/?attachments=true");
  await page.getByLabel("Choose attachments").setInputFiles({
    name: "retry-very-long-file-name-for-mobile.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-fixture"),
  });
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry", exact: true })).toBeInViewport();
  await page.getByRole("button", { name: /Cancel upload of/ }).click();
  await expect(page.getByLabel("Pending uploads", { exact: true })).toHaveText("0");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
