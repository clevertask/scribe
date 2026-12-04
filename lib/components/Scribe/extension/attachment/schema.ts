import { Node } from "@tiptap/core";
import { isScribeAttachment, type ScribeAttachment } from "../../../../attachments.js";

export const readAttachmentElement = (element: HTMLElement): ScribeAttachment | null => {
  const value = {
    attachmentId: element.getAttribute("data-attachment-id"),
    name: element.getAttribute("data-name"),
    mimeType: element.getAttribute("data-mime-type"),
    size: Number(element.getAttribute("data-size") ?? NaN),
    kind: element.getAttribute("data-kind"),
  };
  return isScribeAttachment(value) ? value : null;
};

export const attachmentHtmlAttributes = (attrs: ScribeAttachment) => ({
  "data-type": "attachment",
  "data-attachment-id": attrs.attachmentId,
  "data-name": attrs.name,
  "data-mime-type": attrs.mimeType,
  "data-size": String(attrs.size),
  "data-kind": attrs.kind,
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
