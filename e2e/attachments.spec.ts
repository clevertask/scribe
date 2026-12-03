import { expect, test } from "@playwright/test";

test("opens the upload alias with Enter and inserts at the slash position", async ({ page }) => {
  await page.goto("/?attachments=true");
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
  const chooserPromise = page.waitForEvent("filechooser");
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

test("uploads at the original position, saves/reloads and reads/downloads files", async ({
  page,
}) => {
  await page.goto("/?attachments=true");
  const editor = page.getByRole("textbox", { name: "Rich text editor" });
  await editor.locator("p").first().click();
  await page.keyboard.press("End");
  await page.getByLabel("Choose attachments").setInputFiles({
    name: "Screenshot.png",
    mimeType: "image/png",
    buffer: Buffer.from("test image bytes are handled by the fixture"),
  });
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", "0.5");
  await editor.locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" New");
  await expect(editor.locator(".scribe-attachment-image")).toBeVisible();
  await expect(editor.locator("p").first()).toHaveText("Before.");
  await expect(editor.locator("p").last()).toContainText("New");
  await expect(editor.locator(":scope > .scribe-attachment + p")).toContainText("New");
  await expect(page.getByLabel("Pending uploads", { exact: true })).toHaveText("0");
  await expect(page.getByTestId("attachment-html")).not.toContainText("data:image");
  await expect(page.getByTestId("attachment-html")).not.toContainText("edward-jacket");
  await page.reload();
  await expect(editor.locator(".scribe-attachment-image")).toBeVisible();
  await page.getByRole("button", { name: "Read document" }).click();
  await expect(page.getByRole("button", { name: "Attach files", exact: true })).toHaveCount(0);
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Screenshot.png" }).click();
  expect((await download).suggestedFilename()).toBe("Screenshot.png");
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
