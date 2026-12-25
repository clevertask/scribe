import { Node } from "@tiptap/core";
import {
  isScribeAttachment,
  pickScribeAttachment,
  type ScribeAttachment,
} from "../../../../attachments.js";

export const readAttachmentElement = (element: HTMLElement): ScribeAttachment | null => {
  const encoded = element.getAttribute("data-timestamps");
  let timestamps: unknown;
  if (encoded !== null) {
    try {
      timestamps = JSON.parse(encoded);
    } catch {
      return null;
    }
  }
  const value = {
    attachmentId: element.getAttribute("data-attachment-id"),
    name: element.getAttribute("data-name"),
    mimeType: element.getAttribute("data-mime-type"),
    size: Number(element.getAttribute("data-size") ?? NaN),
    kind: element.getAttribute("data-kind"),
    timestamps,
  };
  return isScribeAttachment(value) ? pickScribeAttachment(value) : null;
};

export const attachmentHtmlAttributes = (attrs: ScribeAttachment) => ({
  "data-type": "attachment",
  "data-attachment-id": attrs.attachmentId,
  "data-name": attrs.name,
  "data-mime-type": attrs.mimeType,
  "data-size": String(attrs.size),
  "data-kind": attrs.kind,
  ...(attrs.timestamps?.length && {
    // Keep literal angle brackets out of exports even in headless HTML serializers.
    "data-timestamps": JSON.stringify(pickScribeAttachment(attrs).timestamps)
      .replace(/</g, "\\u003c")
      .replace(/>/g, "\\u003e"),
  }),
});

/** Identical persistent schema for interactive and headless consumers. */
export const ScribeAttachmentSchema = Node.create({
  name: "attachment",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      attachmentId: { default: "", rendered: false },
      name: { default: "", rendered: false },
      mimeType: { default: "", rendered: false },
      size: { default: 0, rendered: false },
      kind: { default: "file", rendered: false },
      // Only read the validated data attribute, never an arbitrary HTML "timestamps" value.
      timestamps: { default: undefined, rendered: false, parseHTML: () => null },
    };
  },
  parseHTML() {
    return [
      {
        tag: 'div[data-type="attachment"]',
        getAttrs: (element) => readAttachmentElement(element) ?? false,
      },
    ];
  },
  renderHTML({ node }) {
    const attrs = node.attrs as ScribeAttachment;
    if (!isScribeAttachment(attrs)) return ["div", {}, "Unavailable attachment"];
    return ["div", attachmentHtmlAttributes(attrs), attrs.name];
  },
  renderText({ node }) {
    return typeof node.attrs.name === "string" ? node.attrs.name : "Attachment";
  },
});
