export const safeAttachmentUrl = (url: string): string => {
  const parsed = new URL(url, document.baseURI);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error("The attachment service returned an unsupported URL.");
  }
  return parsed.href;
};
