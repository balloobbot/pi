// Pi Roam below a path prefix (`src/api/v1/web/page-prefix.ts`, `HttpRequest.prefix`), as behind Home Assistant's
// ingress: a proxy takes the prefix off each request (`prefix-proxy.ts`) and a relay names it (`prefix-probe`). The
// page's head carries the prefix before its first script, and every address in it is below the prefix; without the
// relay the page has neither. In a browser that never signed in: the relay's sign-in route opens the route it was
// asked for, the page keeps its link, a link's plain click and Back move below the prefix, a deep link reloads, and
// a sign-out names where to leave to below it. Then what a plugin loads by itself: a document edited, an HTML widget
// run, a terminal typed in, a file sent and downloaded, a changed plugin's script and stylesheet applied in place. Each
// case ends with no request outside the prefix and no link on the page that leads there.
// Full page: the page's own start, its sign-in and its loads are what a prefix breaks.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	SIGN_IN_STORAGE,
	SIGN_OUT_PATH,
	type ThingId,
	until,
} from "@earendil-works/pi-roam/v1";
import { WidgetKind } from "@earendil-works/pi-roam/v1/html-widgets";
import { DocumentKind } from "@earendil-works/pi-roam/v1/markdown-documents";
import { BROWSER_SKIP, DESKTOP, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { type CodingWorld, codingWorld } from "./coding-world.ts";
import { homeFolder } from "./home-folder.ts";
import { pathTo } from "./page-tools.ts";
import { LEAVE } from "./plugins/prefix-probe/server.ts";
import { type PrefixProxy, prefixProxy } from "./prefix-proxy.ts";
import { pluginFile } from "./support.ts";
import { BY } from "./things/kind-server.ts";
import { eventually } from "./until.ts";

const PREFIX = "/api/hassio_ingress/aB3-_x9";
const PROBE = "test/plugins/prefix-probe";

/** A plugin whose page facet marks the document with `version` and brings a stylesheet of its own. */
const marking = (version: string) => `import { defineFacet } from "@earendil-works/pi-roam/v1";
import styles from "./web.module.css";
export default defineFacet(() => {
	document.documentElement.dataset.prefixLive = "${version} " + (styles.mark === undefined ? "" : "styled");
});
`;

describe("a page's document below a prefix", () => {
	it("carries the prefix before its first script, every address below it; neither without the relay", async () => {
		const server = await testServer(
			{ plugins: [new URL("./plugins/prefix-probe/", import.meta.url).pathname] },
			context,
		);
		const proxy = await prefixProxy(server.port, PREFIX);
		try {
			const below = await fetch(`${proxy.base}/w/any`);
			const html = await below.text();
			const meta = html.indexOf(`<meta name="pi-prefix" content="${PREFIX}">`);
			assert.ok(meta !== -1 && meta < html.indexOf("<script"), "the prefix before the first script");
			assert.ok(addresses(html).length > 5);
			assert.deepEqual(
				addresses(html).filter((address) => !address.startsWith(`${PREFIX}/`)),
				[],
			);
			assert.ok(!html.includes("manifest.webmanifest"), "not installable: the origin is another app's");
			for (const address of addresses(html)) {
				const { status } = await fetch(new URL(address, proxy.base));
				assert.equal(status, 200, address);
			}
			assert.match(
				below.headers.get("content-security-policy") ?? "",
				new RegExp(`script-src [^;]*${PREFIX}/_chord/`),
			);
			const direct = await (await fetch(`http://127.0.0.1:${server.port}/w/any`)).text();
			assert.ok(!direct.includes("pi-prefix"));
			assert.deepEqual(
				addresses(direct).filter((address) => address.startsWith(PREFIX)),
				[],
			);
		} finally {
			await proxy.close();
			await server.close(context);
		}
	});
});

describe("a page below a prefix, in a browser", { skip: BROWSER_SKIP }, () => {
	let w: CodingWorld;
	let proxy: PrefixProxy;

	beforeEach(async () => {
		w = await codingWorld(DESKTOP, "light", "owner", [PROBE]);
		proxy = await prefixProxy(w.page.server.port, PREFIX);
	});

	afterEach(async () => {
		await proxy?.close();
		await w?.close();
	});

	/** The address of `path` as the browser shows it. */
	const below = (path: string) => PREFIX + path;

	/** Waits until the browser is at the Pi's path `path`, below the prefix. */
	const at = (path: string) => w.page.browser.wait(`location.pathname === ${JSON.stringify(below(path))}`);

	/** Opens `path` by the relay's sign-in route, the browser's storage empty for the proxy's origin. */
	async function signedIn(path: string): Promise<void> {
		// Not `open`: the sign-in page goes on to `path` before its own load may end.
		await w.page.browser.call("Page.navigate", { url: `${proxy.base}${LEAVE}#route=${encodeURIComponent(path)}` });
		await at(path);
		await linked();
	}

	/** Waits until the page shows the Pi's data: its link is up. */
	const linked = () =>
		w.page.browser.wait(`document.querySelector("[data-coding-rail], [data-coding-area]") !== null`);

	/** Ends a case: nothing failed, nothing was asked for outside the prefix, and no link on the page leads there. */
	async function stayedBelow(): Promise<void> {
		const links = await w.page.browser.evaluate<string[]>(
			`[...document.querySelectorAll("a[href]")].map((link) => link.href).filter((href) => href.startsWith(location.origin))`,
		);
		assert.deepEqual(
			links.filter((href) => !href.startsWith(`${proxy.base}/`)),
			[],
			"every link is below the prefix",
		);
		// Chrome itself asks for the origin's icon where a page names none, as the sign-in page doesn't.
		assert.deepEqual(
			proxy.outside.filter((path) => path !== "/favicon.ico"),
			[],
		);
		assert.deepEqual(w.page.browser.errors, []);
		assert.deepEqual(w.page.server.errors, []);
	}

	it("signs in by the relay's route, moves between routes, reloads a deep link, signs out below the prefix", async () => {
		const { browser } = w.page;
		const project = pathTo([w.pi, w.p3]);
		const session = pathTo([w.pi, w.p3, w.deployFix]);
		await signedIn(project);
		assert.ok(
			proxy.passed.some(({ path, status }) => path === "/chord" && status === 101),
			"the page's link",
		);
		const loads = proxy.passed.filter(({ path }) => path.startsWith("/w/")).length;
		// A plain click on a link: followed in place by the router, no document loaded.
		await browser.click(`a[href*="${w.deployFix}"]`);
		await browser.wait(`document.querySelector("[data-coding-add]") !== null`);
		assert.match(await browser.evaluate<string>("location.pathname"), new RegExp(`^${PREFIX}/.*${w.deployFix}`));
		await browser.back();
		await at(project);
		assert.equal(proxy.passed.filter(({ path }) => path.startsWith("/w/")).length, loads);
		await browser.open(`${proxy.base}${session}`);
		await browser.wait(`document.querySelector("[data-coding-add]") !== null`);
		await browser.reload();
		await at(session);
		await browser.wait(`document.querySelector("[data-coding-add]") !== null`);
		await stayedBelow();
		// Signing out by the call the page makes, answered where to leave to (a page moves there itself).
		const token = await browser.evaluate<string>(`localStorage.getItem(${JSON.stringify(SIGN_IN_STORAGE)})`);
		const out = await fetch(`${proxy.base}${SIGN_OUT_PATH}`, {
			method: "POST",
			headers: { authorization: `Bearer ${token}` },
		});
		const { leave } = (await out.json()) as { readonly leave: string };
		assert.equal(leave, below(LEAVE));
		// The relay's sign-in page: with no route asked for it opens the Pi's home.
		await browser.call("Page.navigate", { url: new URL(leave, proxy.base).href });
		await at("/");
		await browser.wait(`document.querySelector('a[href*="modal=pi.chrome.me"]') !== null`);
		await stayedBelow();
	});

	it("edits a document", async () => {
		const { browser, server } = w.page;
		const plan = await made(DocumentKind.name, { markdown: "# Plan\n\nShip it.\n" });
		await signedIn(pathTo([w.pi, w.p3], `/t/${plan}`));
		await browser.click("[data-markdown-documents-edit]");
		const content = `document.querySelector("[data-text-editor]")?.shadowRoot?.querySelector(".cm-content")`;
		await browser.wait(`${content} != null`);
		await browser.evaluate(`${content}.focus()`);
		await browser.call("Input.insertText", { text: "Written below the prefix. " });
		await eventually(
			() =>
				server.host.root(async (ctx) => {
					const document = await ctx.get(DocumentKind.contract, { workspace: w.p3, thing: plan as never });
					return (await document.readText!({}, ctx)).markdown;
				}, context),
			(text) => text.includes("Written below the prefix."),
		);
		await browser.click("[data-markdown-documents-done]");
		await browser.wait(
			`document.querySelector("[data-markdown-documents-text]")?.textContent.includes("Written below the prefix.")`,
		);
		await stayedBelow();
	});

	it("runs an HTML widget in its frame", async () => {
		const html = `<!doctype html><html><body><p>Hi</p><script>pi.state.change((d) => { d.ran = true; });</script></body></html>`;
		const widget = await made(WidgetKind.name, { html });
		await signedIn(pathTo([w.pi, w.p3], `/t/${widget}`));
		await w.page.server.host.root(async (ctx) => {
			const ref = await ctx.get(WidgetKind.contract, { workspace: w.p3, thing: widget as never });
			await until(ref.widgetState!, ({ value }) => value.ran === true, within("the widget's script", ctx));
		}, context);
		const frame = await w.page.browser.evaluate<string>(
			`new URL(document.querySelector("iframe[data-html-widgets-frame]").src).pathname`,
		);
		assert.ok(frame.startsWith(`${PREFIX}/`), frame);
		await stayedBelow();
	});

	it("attaches a terminal, sends a file and downloads it", async () => {
		const { browser, server } = w.page;
		const folder = await homeFolder(server, "p3");
		const session = pathTo([w.pi, w.p3, w.deployFix]);
		await signedIn(`${session}/-/~side/pi.terminals.pane`);
		await browser.click("[data-terminals-new]");
		await browser.wait(`document.querySelector('[data-terminal-state="connected"] [data-terminal-input]') !== null`);
		await browser.evaluate(`document.querySelector("[data-terminal-input]").focus()`);
		await browser.call("Input.insertText", { text: "echo typed-$((40 + 2)) > typed.txt" });
		for (const type of ["keyDown", "keyUp"])
			await browser.call("Input.dispatchKeyEvent", {
				type,
				key: "Enter",
				code: "Enter",
				windowsVirtualKeyCode: 13,
				...(type === "keyDown" ? { text: "\r" } : {}),
			});
		await eventually(
			() => readFile(join(folder, "typed.txt"), "utf8").catch(() => ""),
			(text) => text === "typed-42\n",
		);

		await browser.open(`${proxy.base}${session}/-/~side/pi.files.pane`);
		await browser.wait(`document.querySelector("[data-files-upload-input]") !== null`);
		const sent = join(server.home, "sent.txt");
		await writeFile(sent, "sent below the prefix");
		const { result } = (await browser.call("Runtime.evaluate", {
			expression: `document.querySelector("[data-files-upload-input]")`,
		})) as { readonly result: { readonly objectId: string } };
		await browser.call("DOM.setFileInputFiles", { files: [sent], objectId: result.objectId });
		await eventually(
			() => readFile(join(folder, "sent.txt"), "utf8").catch(() => ""),
			(text) => text === "sent below the prefix",
		);
		await browser.click('[data-files-entry="sent.txt"]');
		await browser.wait(`document.querySelector('[data-files-file] [data-files-status="shown"]') !== null`);
		const before = proxy.passed.length;
		await browser.click("[data-files-download]");
		await eventually(
			() => proxy.passed.slice(before).filter(({ method, status }) => method === "GET" && status === 200).length,
			(downloads) => downloads > 0,
		);
		await stayedBelow();
	});

	it("applies a changed plugin's script and stylesheet in place", async () => {
		const { browser, server } = w.page;
		const script = await pluginFile(server.userRoot, "prefix-live", "web.tsx");
		const style = join(script, "..", "web.module.css");
		await writeFile(style, ".mark { color: rgb(255, 0, 0); }");
		await writeFile(script, marking("one"));
		await server.apply(context);
		await signedIn(pathTo([w.pi, w.p3]));
		await browser.wait(`document.documentElement.dataset.prefixLive === "one styled"`);
		await browser.evaluate("window.kept = true");
		await writeFile(style, ".mark { color: rgb(0, 0, 255); }");
		await writeFile(script, marking("two"));
		await server.apply(context);
		await browser.wait(`document.documentElement.dataset.prefixLive === "two styled"`);
		await browser.wait(
			`[...document.styleSheets].some((sheet) => sheet.href?.includes("/plugin/prefix-live.") && sheet.cssRules[0]?.cssText.includes("rgb(0, 0, 255)"))`,
		);
		assert.equal(await browser.evaluate("window.kept"), true, "the page never loaded again");
		await stayedBelow();
	});

	/** A thing of `kind` made in the project p3. */
	function made(kind: typeof DocumentKind.name | typeof WidgetKind.name, input: object): Promise<ThingId> {
		return w.store((store, ctx) => store.make({ kind, workspace: w.p3, name: "Plan", input, by: BY }, ctx));
	}
});

/** The `src`s and `href`s in `html`, in order. */
function addresses(html: string): readonly string[] {
	return [...html.matchAll(/ (?:src|href)="?([^">\s]+)/g)].map(([, address]) => address!);
}
