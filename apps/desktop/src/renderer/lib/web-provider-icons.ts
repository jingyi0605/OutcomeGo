const icons = import.meta.glob<string>("../assets/web-providers/*.webp", { eager: true, import: "default" });
const providerIcons = import.meta.glob<string>("../assets/provider-icons/*.svg", { eager: true, query: "?url", import: "default" });

/** A web provider's logo by its brand (see packages/contracts/src/web-search.ts). */
export const webProviderIcon = (brand: string): string | undefined =>
  icons[`../assets/web-providers/${brand}.webp`] ??
  providerIcons[`../assets/provider-icons/${brand}-color.svg`];
