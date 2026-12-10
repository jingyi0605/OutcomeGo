import { corsHeaders } from "../http";
import type { CalDavAuth } from "../services/caldav-auth";
import { child, escapeXml, parseXml, XmlError, type XmlElement } from "../services/caldav-xml";
import {
  type CalDavAccount, type CalDavCollection, type CalDavCollectionName, type CalDavResource, type CalDavService,
} from "../services/caldav-service";

/**
 * The CalDAV protocol surface (specs/004.13 design §3.3.2). It reads and answers; what a change means for OutcomeGo is
 * decided by the writer behind `CalDavWriter`.
 */

const DAV = "DAV:";
const CALDAV = "urn:ietf:params:xml:ns:caldav";
const CS = "http://calendarserver.org/ns/";
const prefixes: Record<string, string> = { [DAV]: "D", [CALDAV]: "C", [CS]: "CS" };
const namespaces = `xmlns:D="${DAV}" xmlns:C="${CALDAV}" xmlns:CS="${CS}"`;
const MAX_BODY_BYTES = 256 * 1024;

export interface CalDavWriter {
  put(account: CalDavAccount, collection: CalDavCollectionName, name: string, request: Request, now: Date): Promise<Response>;
  delete(account: CalDavAccount, collection: CalDavCollectionName, name: string, request: Request, now: Date): Promise<Response>;
}

export interface CalDavDeps {
  service: CalDavService;
  auth: CalDavAuth;
  find: (id: string) => Promise<CalDavAccount | null>;
  writer?: CalDavWriter;
}

type Target =
  | { type: "root" }
  | { type: "principal"; id: string }
  | { type: "home"; id: string }
  | { type: "collection"; id: string; name: CalDavCollectionName }
  | { type: "object"; id: string; collection: CalDavCollectionName; name: string };

const base = "/caldav/";
const principalHref = (id: string) => `${base}principals/${id}/`;
const homeHref = (id: string) => `${base}calendars/${id}/`;
const collectionHref = (id: string, name: CalDavCollectionName) => `${homeHref(id)}${name}/`;
const objectHref = (id: string, name: CalDavCollectionName, resource: string) => `${collectionHref(id, name)}${resource}`;

function parseTarget(pathname: string): Target | null {
  const rest = pathname.replace(/^\/caldav\/?/, "");
  let parts: string[];
  try {
    parts = rest.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  const [first, id, collection, name] = parts;
  if (!parts.length) return { type: "root" };
  if (first === "principals" && id && parts.length === 2) return { type: "principal", id };
  if (first !== "calendars" || !id) return null;
  if (parts.length === 2) return { type: "home", id };
  if (collection !== "events" && collection !== "tasks") return null;
  if (parts.length === 3) return { type: "collection", id, name: collection };
  // A resource is always named in its canonical encoding, however the client happened to write the path.
  if (parts.length === 4 && name) return { type: "object", id, collection, name: encodeURIComponent(name) };
  return null;
}

function canonicalName(segment: string): string {
  try {
    return encodeURIComponent(decodeURIComponent(segment));
  } catch {
    return segment;
  }
}

const allowFor = (target: Target) => ({
  root: "OPTIONS, PROPFIND", principal: "OPTIONS, PROPFIND", home: "OPTIONS, PROPFIND", collection: "OPTIONS, PROPFIND, REPORT",
  object: "OPTIONS, GET, HEAD, PUT, DELETE",
})[target.type];

const davHeaders = { dav: "1, calendar-access", "cache-control": "no-store" };
const respond = (status: number, headers: Record<string, string> = {}, body: BodyInit | null = null) =>
  new Response(body, { status, headers: { ...corsHeaders, ...davHeaders, ...headers } });
const xmlResponse = (status: number, body: string, headers: Record<string, string> = {}) =>
  respond(status, { "content-type": "application/xml; charset=utf-8", ...headers }, body);
const errorXml = (status: number, condition: string, ns = DAV) =>
  xmlResponse(status, `<?xml version="1.0" encoding="utf-8"?><D:error ${namespaces}><${prefixes[ns]}:${condition}/></D:error>`);

// --- properties ------------------------------------------------------------------------------------------------

interface Prop {
  ns: string;
  name: string;
  /** Inner XML; empty for an empty element. */
  value: string;
}

const prop = (ns: string, name: string, value = ""): Prop => ({ ns, name, value });
const href = (value: string) => `<D:href>${escapeXml(value)}</D:href>`;
const privileges = (writable: boolean, collection: boolean) =>
  `<D:privilege><D:read/></D:privilege>${writable ? `<D:privilege><D:write/></D:privilege><D:privilege><D:write-content/></D:privilege>${collection ? "<D:privilege><D:bind/></D:privilege><D:privilege><D:unbind/></D:privilege>" : ""}` : ""}`;
const reports = `<D:supported-report><D:report><C:calendar-query/></D:report></D:supported-report><D:supported-report><D:report><C:calendar-multiget/></D:report></D:supported-report>`;
const httpDate = (date: Date) => date.toUTCString();

function propsOf(target: Target, account: CalDavAccount, collection?: CalDavCollection, resource?: CalDavResource): Prop[] {
  const principal = prop(DAV, "current-user-principal", href(principalHref(account.id)));
  switch (target.type) {
    case "root":
      return [prop(DAV, "resourcetype", "<D:collection/>"), prop(DAV, "displayname", "OutcomeGo"), principal,
        prop(DAV, "current-user-privilege-set", privileges(false, true))];
    case "principal":
      return [prop(DAV, "resourcetype", "<D:collection/><D:principal/>"), prop(DAV, "displayname", escapeXml(account.name)), principal,
        prop(DAV, "principal-URL", href(principalHref(account.id))), prop(CALDAV, "calendar-home-set", href(homeHref(account.id))),
        prop(DAV, "current-user-privilege-set", privileges(false, true))];
    case "home":
      return [prop(DAV, "resourcetype", "<D:collection/>"), prop(DAV, "displayname", "OutcomeGo"), principal, prop(DAV, "owner", href(principalHref(account.id))),
        prop(DAV, "current-user-privilege-set", privileges(false, true))];
    case "collection":
      return [prop(DAV, "resourcetype", "<D:collection/><C:calendar/>"),
        prop(DAV, "displayname", target.name === "events" ? "OutcomeGo" : "OutcomeGo Tasks"), principal, prop(DAV, "owner", href(principalHref(account.id))),
        prop(CALDAV, "supported-calendar-component-set", `<C:comp name="${target.name === "events" ? "VEVENT" : "VTODO"}"/>`),
        prop(DAV, "supported-report-set", reports), prop(CS, "getctag", collection?.ctag ?? ""),
        prop(DAV, "current-user-privilege-set", privileges(account.writable, true))];
    case "object":
      return resource ? [prop(DAV, "resourcetype"), prop(DAV, "getetag", escapeXml(resource.etag)),
        prop(DAV, "getcontenttype", `text/calendar; charset=utf-8; component=${resource.component}`), prop(DAV, "getcontentlength", String(resource.bytes)),
        prop(DAV, "getlastmodified", httpDate(resource.lastModified)), principal,
        prop(DAV, "current-user-privilege-set", privileges(account.writable, false)), prop(CALDAV, "calendar-data", escapeXml(resource.ics))] : [];
  }
}

const element = (entry: { ns: string; name: string }, value = "") => {
  const prefix = prefixes[entry.ns];
  const open = prefix ? `${prefix}:${entry.name}` : entry.name;
  const declaration = prefix ? "" : ` xmlns="${escapeXml(entry.ns)}"`;
  return value ? `<${open}${declaration}>${value}</${open}>` : `<${open}${declaration}/>`;
};

type Requested = { mode: "all" } | { mode: "names" } | { mode: "props"; props: Array<{ ns: string; name: string }> };

function responseXml(hrefValue: string, available: Prop[], requested: Requested): string {
  const known = new Map(available.map((entry) => [`${entry.ns}|${entry.name}`, entry]));
  let found: string[];
  let missing: string[] = [];
  if (requested.mode === "all") found = available.filter((entry) => entry.name !== "calendar-data").map((entry) => element(entry, entry.value));
  else if (requested.mode === "names") found = available.map((entry) => element(entry));
  else {
    found = [];
    for (const wanted of requested.props) {
      const entry = known.get(`${wanted.ns}|${wanted.name}`);
      if (entry) found.push(element(entry, entry.value));
      else missing.push(element(wanted));
    }
  }
  const propstats = [
    ...(found.length || !missing.length ? [`<D:propstat><D:prop>${found.join("")}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat>`] : []),
    ...(missing.length ? [`<D:propstat><D:prop>${missing.join("")}</D:prop><D:status>HTTP/1.1 404 Not Found</D:status></D:propstat>`] : []),
  ];
  return `<D:response>${href(hrefValue)}${propstats.join("")}</D:response>`;
}

const multistatus = (responses: string[], headers: Record<string, string> = {}) =>
  xmlResponse(207, `<?xml version="1.0" encoding="utf-8"?><D:multistatus ${namespaces}>${responses.join("")}</D:multistatus>`, headers);

function requestedProps(prop: XmlElement | undefined): Array<{ ns: string; name: string }> {
  return prop ? prop.children.map((entry) => ({ ns: entry.ns, name: entry.name })) : [];
}

async function readXml(request: Request): Promise<XmlElement | "empty"> {
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw new XmlError("The request body is too large");
  return text.trim() ? parseXml(text) : "empty";
}

// --- methods ---------------------------------------------------------------------------------------------------

async function propfind(deps: CalDavDeps, request: Request, target: Target, account: CalDavAccount, now: Date): Promise<Response> {
  const depth = request.headers.get("depth") ?? "1";
  if (depth !== "0" && depth !== "1") return errorXml(403, "propfind-finite-depth");
  const body = await readXml(request);
  let requested: Requested = { mode: "all" };
  if (body !== "empty") {
    if (body.ns !== DAV || body.name !== "propfind") return errorXml(400, "valid-propfind");
    const wanted = child(body, DAV, "prop");
    if (wanted) requested = { mode: "props", props: requestedProps(wanted) };
    else if (child(body, DAV, "propname")) requested = { mode: "names" };
  }
  const responses: string[] = [];
  const headers: Record<string, string> = {};
  const send = (path: string, entry: Target, collection?: CalDavCollection, resource?: CalDavResource) =>
    responses.push(responseXml(path, propsOf(entry, account, collection, resource), requested));

  if (target.type === "root") send(base, target);
  else if (target.type === "principal") send(principalHref(account.id), target);
  else if (target.type === "home") {
    send(homeHref(account.id), target);
    if (depth === "1") for (const name of collectionsOf(account)) send(collectionHref(account.id, name), { type: "collection", id: account.id, name }, await deps.service.collection(account, name, now));
  } else if (target.type === "collection") {
    const collection = await deps.service.collection(account, target.name, now);
    send(collectionHref(account.id, target.name), target, collection);
    if (depth === "1") {
      for (const resource of collection.resources) send(objectHref(account.id, target.name, resource.name), { type: "object", id: account.id, collection: target.name, name: resource.name }, collection, resource);
      if (collection.truncated) headers["x-outcomego-truncated"] = "true";
    }
  } else {
    const resource = await deps.service.resource(account, target.collection, target.name, now);
    if (!resource) return respond(404);
    send(objectHref(account.id, target.collection, resource.name), target, undefined, resource);
  }
  return multistatus(responses, headers);
}

const collectionsOf = (account: CalDavAccount): CalDavCollectionName[] => account.includeTasks ? ["events", "tasks"] : ["events"];

/** `20260308T140000Z`. */
function utcStamp(value: string | undefined): number | null {
  if (!value) return null;
  const match = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!match) throw new XmlError("A time range needs UTC times such as 20260308T140000Z");
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]));
}

/** The innermost component a calendar-query asks for and its time range. Other filters are ignored: the answer is a superset. */
function queryFilter(query: XmlElement): { component: string | null; start: number | null; end: number | null } {
  let node = child(query, CALDAV, "filter");
  let component: string | null = null;
  let range: XmlElement | undefined;
  for (let depth = 0; node && depth < 4; depth++) {
    const next: XmlElement | undefined = node.children.find((entry) => entry.ns === CALDAV && entry.name === "comp-filter");
    if (!next) {
      range = node.children.find((entry) => entry.ns === CALDAV && entry.name === "time-range") ?? range;
      break;
    }
    component = next.attrs.name?.toUpperCase() ?? null;
    range = next.children.find((entry) => entry.ns === CALDAV && entry.name === "time-range") ?? range;
    node = next;
  }
  return { component, start: utcStamp(range?.attrs.start), end: utcStamp(range?.attrs.end) };
}

function overlaps(resource: CalDavResource, start: number | null, end: number | null): boolean {
  const { range } = resource;
  if (end !== null && range.start >= end) return false;
  if (start === null) return true;
  return range.end > start || (range.end === range.start && range.start >= start);
}

async function report(deps: CalDavDeps, request: Request, target: Target, account: CalDavAccount, now: Date): Promise<Response> {
  if (target.type !== "collection") return errorXml(403, "supported-report");
  const body = await readXml(request);
  if (body === "empty" || body.ns !== CALDAV || (body.name !== "calendar-query" && body.name !== "calendar-multiget")) return errorXml(403, "supported-report");
  const wanted = requestedProps(child(body, DAV, "prop"));
  const requested: Requested = { mode: "props", props: wanted };
  const collection = await deps.service.collection(account, target.name, now);
  const component = target.name === "events" ? "VEVENT" : "VTODO";
  const headers: Record<string, string> = collection.truncated ? { "x-outcomego-truncated": "true" } : {};
  const send = (resource: CalDavResource) => responseXml(objectHref(account.id, target.name, resource.name), propsOf({ type: "object", id: account.id, collection: target.name, name: resource.name }, account, collection, resource), requested);

  if (body.name === "calendar-multiget") {
    const responses: string[] = [];
    for (const entry of body.children.filter((node) => node.ns === DAV && node.name === "href")) {
      const text = entry.text.trim();
      const name = canonicalName(text.split("/").filter(Boolean).at(-1) ?? "");
      const inCollection = text.replace(/[^/]*$/, "").replace(/\/+$/, "").endsWith(`/${target.name}`);
      const resource = inCollection ? collection.resources.find((candidate) => candidate.name === name) : undefined;
      responses.push(resource ? send(resource) : `<D:response>${href(text)}<D:status>HTTP/1.1 404 Not Found</D:status></D:response>`);
    }
    return multistatus(responses, headers);
  }
  const filter = queryFilter(body);
  if (filter.component && filter.component !== "VCALENDAR" && filter.component !== component) return multistatus([], headers);
  return multistatus(collection.resources.filter((resource) => overlaps(resource, filter.start, filter.end)).map(send), headers);
}

async function get(deps: CalDavDeps, request: Request, target: Target, account: CalDavAccount, now: Date): Promise<Response> {
  if (target.type !== "object") return respond(405, { allow: allowFor(target) });
  const resource = await deps.service.resource(account, target.collection, target.name, now);
  if (!resource) return respond(404);
  const headers = { "content-type": "text/calendar; charset=utf-8", etag: resource.etag, "last-modified": httpDate(resource.lastModified) };
  return respond(200, headers, request.method === "HEAD" ? null : resource.ics);
}

// --- entry point -------------------------------------------------------------------------------------------------

export async function caldavResponse(deps: CalDavDeps, request: Request, url: URL, address: string, now = new Date()): Promise<Response> {
  const { pathname } = url;
  if (pathname === "/.well-known/caldav") return respond(301, { location: base });
  const target = parseTarget(pathname);
  if (!target) return respond(404);
  const method = request.method.toUpperCase();
  if (method === "OPTIONS") return respond(200, { allow: allowFor(target) });

  const login = await deps.auth.authenticate(request, address, now);
  if ("response" in login) return login.response;
  const account = await deps.find(login.account.id);
  if (!account) return respond(401, { "www-authenticate": 'Basic realm="OutcomeGo", charset="UTF-8"' });
  // Somebody else's account ID is no different from one that does not exist.
  if (target.type !== "root" && target.id !== account.id) return respond(404);
  const named = target.type === "collection" ? target.name : target.type === "object" ? target.collection : null;
  if (named === "tasks" && !account.includeTasks) return respond(404);

  try {
    switch (method) {
      case "PROPFIND": return await propfind(deps, request, target, account, now);
      case "REPORT": return await report(deps, request, target, account, now);
      case "GET":
      case "HEAD": return await get(deps, request, target, account, now);
      case "PUT":
      case "DELETE": {
        if (target.type !== "object") return respond(405, { allow: allowFor(target) });
        if (!account.writable || !deps.writer) return respond(403, { "content-type": "text/plain; charset=utf-8" }, "This calendar is read-only");
        return method === "PUT" ? await deps.writer.put(account, target.collection, target.name, request, now) : await deps.writer.delete(account, target.collection, target.name, request, now);
      }
      default: return respond(405, { allow: allowFor(target) });
    }
  } catch (error) {
    if (error instanceof XmlError) return xmlResponse(400, `<?xml version="1.0" encoding="utf-8"?><D:error ${namespaces}><D:bad-request/></D:error>`);
    console.error(`CalDAV request failed: ${method} ${target.type} (account ${account.id})`);
    return respond(500, { "content-type": "text/plain; charset=utf-8" }, "Could not complete the calendar request");
  }
}
