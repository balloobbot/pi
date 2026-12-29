// A test relay whose proxy serves the page below a path and takes the path off each request, as Home Assistant's
// ingress does: a forwarded request carrying `x-prefix-probe: <SECRET>` is admitted from the origin its
// `x-prefix-probe-origin` names, below the prefix its `x-ingress-path` names, and stands for the machine's owner. Its
// sign-in route is at `LEAVE`, where a page signed out through it leaves to. `test/prefix-proxy.ts` is the proxy.

import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { Http } from "@earendil-works/pi-roam/v1/server";
import { RelayedIdentities } from "@earendil-works/pi-roam/v1/server/sign-in";
import { prefixProbePlugin } from "./plugin.ts";

/** The header and value a relayed request carries. */
export const RELAY_HEADER = "x-prefix-probe";
export const SECRET = "prefix-probe-secret";

/** The headers naming the origin and the prefix the browser sees. */
export const ORIGIN_HEADER = "x-prefix-probe-origin";
export const PREFIX_HEADER = "x-ingress-path";

/** The relay's name, its sign-in route's, and where a page signed out leaves to: the route, which signs in again. */
const RELAY = prefixProbePlugin.id("relay");
const ROUTE = "prefix-probe";
export const LEAVE = `/_pi-roam/sign-in/${ROUTE}/`;

export default defineFacet((host) => {
	contribute(host, RELAY, (self) => {
		self.contribute(Http, {
			relays: [
				{
					name: RELAY,
					verify: (request) => {
						const origin = request.headers.get(ORIGIN_HEADER);
						if (request.headers.get(RELAY_HEADER) !== SECRET || origin === null) return undefined;
						const prefix = request.headers.get(PREFIX_HEADER);
						return { origin, ...(prefix === null ? {} : { prefix }) };
					},
				},
			],
		});
		self.contribute(RelayedIdentities, {
			relay: RELAY,
			route: ROUTE,
			leave: LEAVE,
			joined: async () => {},
			identityOf: () => ({ kind: "owner", provider: prefixProbePlugin.id("owner"), subject: "owner" }),
		});
	});
});
