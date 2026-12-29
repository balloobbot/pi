// A reverse proxy that serves a test server below a path and takes the path off each request, WebSockets too, as Home
// Assistant's ingress does (`test/plugins/prefix-probe` is its relay). It answers a request outside the path 404 and
// keeps it (`outside`): a page that forgot the prefix somewhere asks for one.

import { createServer, type IncomingMessage, request, type ServerResponse } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { ORIGIN_HEADER, PREFIX_HEADER, RELAY_HEADER, SECRET } from "./plugins/prefix-probe/server.ts";

/** One request the proxy passed on: its method and path without the prefix, and the server's status. */
export type Passed = { readonly method: string; readonly path: string; readonly status: number };

/** A running proxy. */
export type PrefixProxy = {
	/** Its origin and the prefix: `http://127.0.0.1:<port>/<prefix>`. */
	readonly base: string;
	/** The requests passed on, in the order they were answered. */
	readonly passed: readonly Passed[];
	/** The paths asked for outside the prefix, in order. */
	readonly outside: readonly string[];
	close(): Promise<void>;
};

/** Serves the server at `port` below `prefix`. */
export async function prefixProxy(port: number, prefix: string): Promise<PrefixProxy> {
	const passed: Passed[] = [];
	const outside: string[] = [];
	const sockets = new Set<Socket>();
	let origin = "";

	/** The request to the server for `message`, or `undefined` outside the prefix. */
	const passOn = (message: IncomingMessage) => {
		const url = message.url ?? "/";
		if (!url.startsWith(`${prefix}/`)) {
			outside.push(url);
			return undefined;
		}
		const path = url.slice(prefix.length);
		const sent = request({
			host: "127.0.0.1",
			port,
			method: message.method,
			path,
			headers: {
				...message.headers,
				// A relay's requests name the server as its listener knows itself (Chord's admission).
				host: `127.0.0.1:${port}`,
				"x-forwarded-for": "203.0.113.9",
				[RELAY_HEADER]: SECRET,
				[ORIGIN_HEADER]: origin,
				[PREFIX_HEADER]: prefix,
			},
		});
		const note = (status: number | undefined) =>
			passed.push({ method: message.method ?? "", path, status: status ?? 0 });
		return { sent, note };
	};

	const server = createServer((message: IncomingMessage, answer: ServerResponse) => {
		const on = passOn(message);
		if (on === undefined) {
			answer.writeHead(404).end();
			return;
		}
		on.sent.on("response", (response) => {
			on.note(response.statusCode);
			answer.writeHead(response.statusCode ?? 502, response.headers);
			response.pipe(answer);
		});
		on.sent.on("error", () => answer.destroy());
		answer.on("close", () => on.sent.destroy());
		message.pipe(on.sent);
	});
	server.on("upgrade", (message: IncomingMessage, socket: Socket, head: Buffer) => {
		const on = passOn(message);
		if (on === undefined) {
			socket.destroy();
			return;
		}
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
		socket.on("error", () => on.sent.destroy());
		on.sent.on("error", () => socket.destroy());
		on.sent.on("response", (response) => {
			on.note(response.statusCode);
			socket.destroy();
		});
		on.sent.on("upgrade", (response, upstream, first) => {
			on.note(response.statusCode);
			const headers = Object.entries(response.headers).map(([name, value]) => `${name}: ${String(value)}\r\n`);
			socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headers.join("")}\r\n`);
			if (first.length > 0) socket.write(first);
			if (head.length > 0) upstream.write(head);
			upstream.on("error", () => socket.destroy());
			upstream.on("close", () => socket.destroy());
			socket.on("close", () => upstream.destroy());
			socket.pipe(upstream).pipe(socket);
		});
		on.sent.end();
	});

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	return {
		base: origin + prefix,
		passed,
		outside,
		close: async () => {
			for (const socket of sockets) socket.destroy();
			const closed = new Promise<void>((resolve) => server.close(() => resolve()));
			server.closeAllConnections();
			await closed;
		},
	};
}
