// The path the browser sees before every path of the Pi, on a page a proxy serves below a path (Home Assistant's
// ingress), read once from the page's head. Every other file of the page works with the Pi's own addresses (`/w/<ws>`,
// `/x/<plugin>/…`), which start at `/`: only where one goes to the browser (an `href`, a `fetch`, the history) or comes
// from it does it pass through here. Browser only; without a document (a test in Node) there is no prefix.

import { PREFIX_META } from "../../../app.ts";

/** The page's prefix (`/apps/pi`), `""` for a Pi at the root of its origin. */
export const PAGE_PREFIX: string =
	typeof document === "undefined"
		? ""
		: (document.querySelector(`meta[name="${PREFIX_META}"]`)?.getAttribute("content") ?? "");

/**
 * The Pi's address `path` (a route a plugin serves, an address a call answered, an asset's import) as the browser needs
 * it: below the page's prefix. Any other text (`https://…`, `//host/…`, `data:…`) stays as it is.
 */
export function pageUrl(path: string): string {
	return /^\/(?!\/)/.test(path) ? PAGE_PREFIX + path : path;
}

/**
 * `pageUrl`'s inverse: the Pi's address of `path`, a path and its query on the page's origin; `undefined` for one
 * outside the page's prefix, which is another app's on the same origin.
 */
export function pageAddress(path: string): string | undefined {
	if (!path.startsWith(PAGE_PREFIX)) return undefined;
	const address = path.slice(PAGE_PREFIX.length);
	if (address === "" || address.startsWith("?")) return `/${address}`;
	return address.startsWith("/") ? address : undefined;
}
