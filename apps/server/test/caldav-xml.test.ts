import { describe, expect, test } from "bun:test";
import { child, escapeXml, parseXml, XmlError } from "../src/services/caldav-xml";

const fails = (input: string) => { try { parseXml(input); } catch (error) { return error instanceof XmlError; } return false; };

describe("parseXml", () => {
  test("resolves prefixes and the default namespace, entities and attributes", () => {
    const root = parseXml(`<?xml version="1.0" encoding="utf-8"?>
      <!-- comment --><d:propfind xmlns:d="DAV:" xmlns="urn:ietf:params:xml:ns:caldav" xmlns:cs='http://calendarserver.org/ns/'>
        <d:prop><d:displayname/><getetag-ish a="1 &amp; 2"/><cs:getctag/></d:prop>
        <d:note>a &lt;b&gt; &#65;&#x42; <![CDATA[<raw & text>]]></d:note>
      </d:propfind>`);
    expect(root).toMatchObject({ ns: "DAV:", name: "propfind" });
    const prop = child(root, "DAV:", "prop")!;
    expect(prop.children.map((entry) => `${entry.ns}|${entry.name}`)).toEqual([
      "DAV:|displayname", "urn:ietf:params:xml:ns:caldav|getetag-ish", "http://calendarserver.org/ns/|getctag"]);
    expect(prop.children[1]!.attrs).toEqual({ a: "1 & 2" });
    expect(child(root, "DAV:", "note")!.text.trim()).toBe("a <b> AB <raw & text>");
  });

  test("lets an inner declaration override an outer one", () => {
    const root = parseXml('<a xmlns="x"><b xmlns="y"><c/></b><d/></a>');
    expect(root.children[0]).toMatchObject({ ns: "y", name: "b" });
    expect(root.children[0]!.children[0]).toMatchObject({ ns: "y", name: "c" });
    expect(root.children[1]).toMatchObject({ ns: "x", name: "d" });
  });

  test("refuses entities, doctypes and malformed documents", () => {
    expect(fails('<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>')).toBe(true);
    expect(fails("<a>&nope;</a>")).toBe(true);
    expect(fails("<a>&#0;</a>")).toBe(true);
    expect(fails("<a><b></a></b>")).toBe(true);
    expect(fails("<a>")).toBe(true);
    expect(fails("<a/><b/>")).toBe(true);
    expect(fails("text<a/>")).toBe(true);
    expect(fails("<p:a/>")).toBe(true);
    expect(fails("")).toBe(true);
    expect(fails("<a><b ")).toBe(true);
    expect(fails(`${"<a>".repeat(60)}${"</a>".repeat(60)}`)).toBe(true);
    expect(fails("x".repeat(300_000))).toBe(true);
  });
});

test("escapeXml escapes markup and drops characters XML cannot carry", () => {
  expect(escapeXml(`a<b>&"c"\u0000\u0007中`)).toBe("a&lt;b&gt;&amp;&quot;c&quot;中");
});
