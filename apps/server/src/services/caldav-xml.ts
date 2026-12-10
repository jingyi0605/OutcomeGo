/**
 * The little XML CalDAV needs (specs/004.13 design §3.3.2): request bodies of `PROPFIND` and `REPORT`, and escaping for
 * the responses. A document type declaration is refused outright, so no entity can ever be defined or fetched.
 */

export interface XmlElement {
  /** Namespace URI, empty when none applies. */
  ns: string;
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

export class XmlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XmlError";
  }
}

const MAX_BYTES = 256 * 1024;
const MAX_DEPTH = 40;
const entities: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1] === "x" ? Number.parseInt(body.slice(2), 16) : Number(body.slice(1));
      if (!Number.isInteger(code) || code < 1 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw new XmlError("Invalid character reference");
      return String.fromCodePoint(code);
    }
    const replacement = entities[body];
    if (replacement === undefined) throw new XmlError(`Unknown entity &${body};`);
    return replacement;
  });
}

export const escapeXml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  // Characters XML 1.0 cannot carry at all.
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");

export function parseXml(input: string, maxBytes = MAX_BYTES): XmlElement {
  if (Buffer.byteLength(input) > maxBytes) throw new XmlError("The XML document is too large");
  const source = input.replace(/^﻿/, "");
  let position = 0;
  let root: XmlElement | null = null;
  const stack: Array<{ element: XmlElement; scope: Map<string, string> }> = [];
  const resolve = (scope: Map<string, string>, prefix: string, attribute: boolean) => {
    if (prefix === "xml") return "http://www.w3.org/XML/1998/namespace";
    if (!prefix && attribute) return "";
    const uri = scope.get(prefix);
    if (uri === undefined) {
      if (!prefix) return "";
      throw new XmlError(`Unbound namespace prefix ${prefix}`);
    }
    return uri;
  };

  while (position < source.length) {
    const open = source.indexOf("<", position);
    const text = source.slice(position, open < 0 ? source.length : open);
    if (text.length) {
      if (stack.length) stack.at(-1)!.element.text += decodeEntities(text);
      else if (text.trim()) throw new XmlError("Text outside the root element");
    }
    if (open < 0) break;
    if (source.startsWith("<!--", open)) {
      const end = source.indexOf("-->", open + 4);
      if (end < 0) throw new XmlError("Unterminated comment");
      position = end + 3;
    } else if (source.startsWith("<![CDATA[", open)) {
      const end = source.indexOf("]]>", open + 9);
      if (end < 0 || !stack.length) throw new XmlError("Misplaced CDATA section");
      stack.at(-1)!.element.text += source.slice(open + 9, end);
      position = end + 3;
    } else if (source.startsWith("<?", open)) {
      const end = source.indexOf("?>", open + 2);
      if (end < 0) throw new XmlError("Unterminated processing instruction");
      position = end + 2;
    } else if (source.startsWith("<!", open)) {
      throw new XmlError("Document type declarations are not allowed");
    } else if (source.startsWith("</", open)) {
      const end = source.indexOf(">", open);
      const name = source.slice(open + 2, end < 0 ? undefined : end).trim();
      const top = stack.pop();
      if (end < 0 || !top || top.element.name !== name.replace(/^.*:/, "") || !name) throw new XmlError("Mismatched end tag");
      position = end + 1;
    } else {
      const match = source.slice(open).match(/^<([^\s/>=]+)((?:\s+[^\s/>=]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/);
      if (!match) throw new XmlError("Malformed start tag");
      if (!stack.length && root) throw new XmlError("More than one root element");
      if (stack.length >= MAX_DEPTH) throw new XmlError("The XML document is nested too deeply");
      const [whole, qualified, attributeText, selfClosing] = match as unknown as [string, string, string, string];
      const rawAttributes: Array<[string, string]> = [];
      for (const attribute of attributeText.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
        rawAttributes.push([attribute[1]!, decodeEntities(attribute[2] ?? attribute[3] ?? "")]);
      const scope = new Map(stack.at(-1)?.scope ?? []);
      for (const [name, value] of rawAttributes) {
        if (name === "xmlns") scope.set("", value);
        else if (name.startsWith("xmlns:")) scope.set(name.slice(6), value);
      }
      const colon = qualified.indexOf(":");
      const element: XmlElement = {
        ns: resolve(scope, colon < 0 ? "" : qualified.slice(0, colon), false), name: colon < 0 ? qualified : qualified.slice(colon + 1),
        attrs: {}, children: [], text: "",
      };
      for (const [name, value] of rawAttributes) {
        if (name === "xmlns" || name.startsWith("xmlns:")) continue;
        const split = name.indexOf(":");
        element.attrs[split < 0 ? name : name.slice(split + 1)] = value;
      }
      if (stack.length) stack.at(-1)!.element.children.push(element);
      else root = element;
      if (!selfClosing) stack.push({ element, scope });
      position = open + whole.length;
    }
  }
  if (stack.length || !root) throw new XmlError("The XML document is incomplete");
  return root;
}

export const child = (element: XmlElement, ns: string, name: string) => element.children.find((entry) => entry.ns === ns && entry.name === name);
