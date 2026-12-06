import { createSocket as createDgramSocket, type Socket } from "node:dgram";

export const LOCAL_NETWORK_SETTINGS_URL =
  "x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork";

export const MDNS_MULTICAST_ADDRESS = "224.0.0.251";
export const MDNS_MULTICAST_PORT = 5353;

const DEFAULT_PROBE_TIMEOUT_MS = 1_500;
const BLOCKED_ERRNO_CODES = new Set(["EHOSTUNREACH", "EPERM"]);

const parseIpv4Octets = (value: string): [number, number, number, number] | null => {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const numeric = Number(part);
    if (!Number.isInteger(numeric) || numeric < 0 || numeric > 255) return null;
    octets.push(numeric);
  }
  return octets as [number, number, number, number];
};

const isPrivateOrLinkLocalIpv4 = ([a, b]: [number, number, number, number]): boolean => {
  if (a === 127 || a === 0) return false;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
};

const extractMappedIpv4FromIpv6 = (host: string): [number, number, number, number] | null => {
  if (!host.startsWith("::ffff:")) return null;
  const suffix = host.slice("::ffff:".length);
  const dotted = parseIpv4Octets(suffix);
  if (dotted) return dotted;
  const hexParts = suffix.split(":");
  if (hexParts.length !== 2) return null;
  if (!/^[0-9a-f]{1,4}$/.test(hexParts[0]!) || !/^[0-9a-f]{1,4}$/.test(hexParts[1]!)) return null;
  const hi = Number.parseInt(hexParts[0]!, 16);
  const lo = Number.parseInt(hexParts[1]!, 16);
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
};

/**
 * Whether a hostname targets a local-network host (RFC 1918, link-local IPv4/IPv6, IPv6 ULA,
 * `.local` mDNS, or an unqualified single-label LAN host) rather than loopback or the public internet.
 */
export const isLocalNetworkHostname = (rawHostname: string): boolean => {
  const host = rawHostname
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return false;

  const ipv4 = parseIpv4Octets(host);
  if (ipv4) return isPrivateOrLinkLocalIpv4(ipv4);

  if (host.includes(":")) {
    const withoutZone = host.split("%")[0] ?? host;
    if (withoutZone === "::1" || withoutZone === "::") return false;
    const mapped = extractMappedIpv4FromIpv6(withoutZone);
    if (mapped) return isPrivateOrLinkLocalIpv4(mapped);
    if (/^fe[89ab][0-9a-f]:/.test(withoutZone)) return true;
    if (/^f[cd][0-9a-f]{2}:/.test(withoutZone)) return true;
    return false;
  }

  if (host.endsWith(".local")) return true;
  if (!host.includes(".")) return true;
  return false;
};

export const isLocalNetworkUrl = (serverUrl: string): boolean => {
  try {
    return isLocalNetworkHostname(new URL(serverUrl).hostname);
  } catch {
    return false;
  }
};

/**
 * Inspects an error and its nested `cause` / `AggregateError.errors` chain for OS socket errors
 * produced by macOS Local Network privacy denial (`EHOSTUNREACH` / `EPERM`).
 */
export const isLocalNetworkBlockedError = (cause: unknown): boolean => {
  const visited = new Set<unknown>();
  const stack: unknown[] = [cause];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    visited.add(current);
    const record = current as {
      code?: unknown;
      errno?: unknown;
      message?: unknown;
      cause?: unknown;
      errors?: unknown;
    };
    if (typeof record.code === "string" && BLOCKED_ERRNO_CODES.has(record.code.toUpperCase())) {
      return true;
    }
    if (
      typeof record.message === "string" &&
      /\b(?:EHOSTUNREACH|ERR_ADDRESS_UNREACHABLE)\b/i.test(record.message)
    ) {
      return true;
    }
    if (record.cause !== undefined) stack.push(record.cause);
    if (Array.isArray(record.errors)) {
      for (const nested of record.errors) stack.push(nested);
    }
  }
  return false;
};

export interface LocalNetworkProbeSocket {
  once(event: "error", listener: (error: Error) => void): unknown;
  send(
    msg: Buffer,
    port: number,
    address: string,
    callback: (error: Error | null) => void
  ): unknown;
  close(): unknown;
}

export interface RequestLocalNetworkAccessOptions {
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  createSocket?: () => LocalNetworkProbeSocket;
}

/**
 * Triggers macOS's lazy Local Network privacy prompt by sending a 1-byte UDP datagram to the
 * mDNS multicast address and immediately closing the socket. No-op on non-macOS platforms and
 * never throws.
 */
export const requestLocalNetworkAccess = (
  options: RequestLocalNetworkAccessOptions = {}
): Promise<boolean> => {
  if ((options.platform ?? process.platform) !== "darwin") {
    return Promise.resolve(false);
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let socket: LocalNetworkProbeSocket | Socket | null = null;
    const finish = (granted: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (socket) {
        const current = socket;
        socket = null;
        try {
          current.close();
        } catch {
          // Socket may already be closed.
        }
      }
      resolve(granted);
    };

    const timer = setTimeout(
      () => finish(false),
      options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
    );

    try {
      socket = options.createSocket
        ? options.createSocket()
        : createDgramSocket({ type: "udp4", reuseAddr: true });
      socket.once("error", () => finish(false));
      socket.send(Buffer.alloc(1), MDNS_MULTICAST_PORT, MDNS_MULTICAST_ADDRESS, (error) => {
        finish(!error);
      });
    } catch {
      finish(false);
    }
  });
};
