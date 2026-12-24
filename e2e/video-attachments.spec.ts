import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

// A synthetic 60-second MP4. VP9 avoids relying on proprietary codecs in Chromium CI.
const sample = "e2e/consumer/public/sample-video.mp4";

test("types a timestamp before playback without requesting the recording", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 });
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && request.url().includes("/__attachment-fixture/"))
      reads.push(request.url());
  });
  await page.goto("/?attachments=true");
  await page.getByRole("button", { name: "Insert sample video" }).click();
  const add = page.getByRole("button", { name: "Add timestamp" });
  const time = page.getByLabel("Time (minutes:seconds)");
  const label = page.getByLabel("Timestamp label");
  const marker = page.getByRole("button", { name: "0:18.250 Still waiting" });
  await add.click();
  await expect(page.getByText("Time (minutes:seconds)", { exact: true })).toBeVisible();
  await expect(page.getByText("Timestamp label", { exact: true })).toBeVisible();
  await expect(time).toBeFocused();
  await expect(time).toHaveValue("");
  await time.press("Escape");
  await expect(add).toBeFocused();
  await add.click();
  await page.keyboard.type("0:18.25");
  await page.keyboard.press("Tab");
  await expect(label).toBeFocused();
  await page.keyboard.type("Still waiting");
  await page.keyboard.press("Enter");
  await expect(marker).toBeVisible();
  await expect(page.locator("video")).not.toHaveAttribute("src", /.+/);
  await page.reload();
  await page.getByRole("button", { name: "Read document" }).click();
  await expect(add).toHaveCount(0);
  await expect(marker).toBeVisible();
  expect(reads).toEqual([]);
  await marker.click();
  await expect
    .poll(() => page.locator("video").evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThanOrEqual(18.25);
});

test("plays, labels and downloads a video through the packaged attachment API", async ({
  page,
}) => {
  const reads: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "GET" && request.url().includes("/__attachment-fixture/"))
      reads.push(request.url());
  });
  await page.goto("/?attachments=true");
  const editor = page.getByRole("textbox", { name: "Rich text editor" });
  await editor.locator("p").first().click();
  await page.keyboard.press("End");
  await page.getByLabel("Choose attachments").setInputFiles(sample);
  const play = page.getByRole("button", { name: "Play sample-video.mp4" });
  await expect(play).toBeEnabled();
  await expect(page.getByRole("group", { name: "Video timestamps" })).toHaveCount(0);
  expect(reads).toEqual([]);
  await play.click();
  const video = page.locator("video");
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThan(0);
  await page.getByLabel("Playback speed").selectOption("1.5");
  await expect(video).toHaveJSProperty("playbackRate", 1.5);
  await expect(video).toHaveJSProperty("duration", 60);
  await video.evaluate((v: HTMLVideoElement) => {
    v.pause();
    v.currentTime = 5;
  });
  await page.getByRole("button", { name: "Add timestamp" }).click();
  await expect(page.getByLabel(/minutes:seconds/)).toHaveValue("0:05");
  const label = page.getByLabel("Timestamp label");
  await expect(label).toBeFocused();
  await label.fill("Start review");
  await label.press("Enter");
  await expect(page.getByRole("button", { name: "0:05 Start review" })).toBeVisible();
  await expect(video).toHaveJSProperty("currentTime", 5);
  await page.getByRole("button", { name: "Edit timestamp at 0:05" }).click();
  await page.getByLabel(/minutes:seconds/).fill("0:55");
  await label.fill("Result");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const html = page.getByTestId("attachment-html");
  await expect(html).toContainText("Result");
  await expect(html).not.toContainText("__attachment-fixture");
  const previousReads = reads.length;
  await page.reload();
  await page.getByRole("button", { name: "Read document" }).click();
  await expect(page.getByRole("button", { name: /Edit timestamp/ })).toHaveCount(0);
  expect(reads.length).toBe(previousReads);
  await page.getByRole("button", { name: "0:55 Result" }).click();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThanOrEqual(55);
  await expect(page.getByRole("button", { name: "Add timestamp" })).toHaveCount(0);
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download sample-video.mp4" }).click();
  const file = await downloaded;
  expect(await readFile(await file.path())).toEqual(await readFile(sample));
  await page.getByRole("button", { name: "Edit document" }).click();
  await page.getByRole("button", { name: "Edit timestamp at 0:55" }).click();
  await page.getByRole("button", { name: "Remove timestamp" }).click();
  await expect(html).not.toContainText("data-timestamps");
  await expect(html).toContainText("sample-video.mp4");
});

test("keeps a paused seek after a media error when the host omits expiry", async ({ page }) => {
  await page.goto("/?attachments=true");
  await page.getByRole("button", { name: "Insert sample video" }).click();
  await page.getByRole("button", { name: "0:55 Review complete" }).click();
  const video = page.locator("video");
  await expect(video).toHaveJSProperty("paused", false);
  await video.evaluate((v: HTMLVideoElement) => {
    v.pause();
    v.currentTime = 0;
  });
  await expect(video).toHaveJSProperty("seeking", false);
  // Chromium can reuse buffered bytes when the host returns the same media URL.
  await video.evaluate(
    (v: HTMLVideoElement) =>
      new Promise<void>((resolve) => {
        v.addEventListener("loadedmetadata", () => resolve(), { once: true });
        v.dispatchEvent(new Event("error"));
      }),
  );
  await expect(video).toHaveJSProperty("duration", 60);
  await expect(video).toHaveJSProperty("paused", true);
  await expect(video).toHaveJSProperty("currentTime", 0);
});

test("seeks directly into the sample at phone width", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 });
  await page.goto("/?attachments=true");
  await page.getByRole("button", { name: "Insert sample video" }).click();
  await page.getByRole("button", { name: "0:55 Review complete" }).click();
  const video = page.locator("video");
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime))
    .toBeGreaterThanOrEqual(55);
  await page.getByRole("button", { name: "0:05 Start review" }).click();
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => Math.abs(v.currentTime - 5)))
    .toBeLessThan(1);
  await expect(page.getByRole("button", { name: "0:05 Start review" })).toHaveAttribute(
    "aria-current",
    "time",
  );
  await page.getByRole("button", { name: "Add timestamp" }).click();
  expect(
    await page
      .locator(".scribe-video")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  await page.getByLabel("Timestamp label").press("Escape");
  await expect(page.getByLabel("Timestamp label")).toHaveCount(0);
  expect(
    await page
      .locator(".scribe-video")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
});
