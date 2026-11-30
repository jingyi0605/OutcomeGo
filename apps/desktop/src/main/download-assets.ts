const ASSET_ID = /^[a-f0-9]{64}$/i;
const UUID_PATH_SEGMENT = "[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}";
const OUTPUT_PATH = new RegExp(`^/api/v0/outcomes/${UUID_PATH_SEGMENT}/outputs/${UUID_PATH_SEGMENT}/file$`);
const RAW_OUTPUT_URL = /^https?:\/\/[^/?#@]+(\/[^?#]*)(?:\?download=1)?$/;

export const isTrustedOutputDownloadUrl = (value: string, url: URL, base: URL): boolean => {
  if (url.origin !== base.origin || /[\\\u0000-\u0020\u007f]/.test(value)) return false;
  const rawPath = RAW_OUTPUT_URL.exec(value)?.[1];
  const prefix = base.pathname.replace(/\/+$/, "");
  return rawPath === url.pathname && rawPath.startsWith(prefix) && OUTPUT_PATH.test(rawPath.slice(prefix.length));
};

/** Validate a renderer-provided asset URL against the server bases known by the main process. */
export const isTrustedAssetDownloadUrl = (
  value: string,
  trustedBases: readonly string[]
): boolean => {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol)) {
      return false;
    }
    return trustedBases.some((candidate) => {
      try {
        const base = new URL(candidate);
        if (base.origin !== url.origin) return false;
        const prefix = base.pathname.replace(/\/+$/, "");
        const assetPath = `${prefix}/api/v0/assets/`;
        if (url.pathname.startsWith(assetPath) && ASSET_ID.test(url.pathname.slice(assetPath.length))) return true;
        return isTrustedOutputDownloadUrl(value, url, base);
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
};
