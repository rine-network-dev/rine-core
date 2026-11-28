// The production wiring of `runRelay`'s seams, owned once so the CLI's `rine relay`
// and the SDK's `funnel.serve` cannot drift apart. Each function is read off the
// object the caller passes (the `@rine-network/core` namespace), not imported
// here: a host or a test that replaces one of them on that object controls what
// the relay reaches.

import type { sleepWithSignal } from "../timing.js";
import type { buildIssueCertDeps } from "./acme.js";
import type { renewalDueWithJitter } from "./backoff.js";
import type { loadMeta } from "./cert-cache.js";
import type { ensureCert } from "./cert.js";
import type { RelaySeams } from "./relay-run-types.js";
import type { startTlsListener } from "./tls-listener.js";
import type { connectTunnel } from "./tunnel.js";

/** The functions of `@rine-network/core` the relay's seams are made of. */
export interface RelaySeamSource {
	connectTunnel: typeof connectTunnel;
	startTlsListener: typeof startTlsListener;
	buildIssueCertDeps: typeof buildIssueCertDeps;
	ensureCert: typeof ensureCert;
	loadMeta: typeof loadMeta;
	renewalDueWithJitter: typeof renewalDueWithJitter;
	sleepWithSignal: typeof sleepWithSignal;
}

/** `resolve4` is the caller's (`node:dns/promises`), so core stays free of a static `dns` import here. */
export function relaySeams(
	core: RelaySeamSource,
	resolve4: RelaySeams["resolve4"],
): RelaySeams {
	return {
		connectTunnel: core.connectTunnel,
		startTlsListener: core.startTlsListener,
		cert: {
			buildIssueCertDeps: core.buildIssueCertDeps,
			ensureCert: core.ensureCert,
			loadMeta: core.loadMeta,
			renewalDueWithJitter: core.renewalDueWithJitter,
		},
		resolve4,
		sleep: core.sleepWithSignal,
	};
}
