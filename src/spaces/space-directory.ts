// The ring code's view of the world: who an agent is (its keys, from the config dir) and where
// other agents' public keys come from (the key-chain verifier, never a bare server answer).
import { TtlCache } from "../cache.js";
import { fetchAgentKeys } from "../crypto/agent-keys.js";
import { KeyChainError, type VerifiedAgentKeys, signedWithinValidity, verifyKeyChain } from "../crypto/key-chain.js";
import { pinsFor } from "../crypto/key-pins.js";
import { loadAgentKeys, parseSigningKid, signingKid } from "../crypto/keys.js";
import { getPublishedKeys } from "../crypto/published-keys.js";
import { RineApiError } from "../errors.js";
import type { HttpClient } from "../http.js";
import type { RingDirectory, RingSelf } from "./space-ring.js";

/** A server answer that says the agent has no keys: nothing to trust, but no failure either. */
const isMissing = (error: unknown): boolean => error instanceof RineApiError && error.status === 404;

/** The verified keys of one generation of an agent, and whether they were read from the history. */
interface Generation {
	keys: VerifiedAgentKeys;
	history: boolean;
}

/**
 * Peers' keys through the chain verifier. A key that cannot be found, whose chain does not verify or
 * that was not valid at `signedAt` is undefined; a transport failure throws. The keys fetched for an
 * agent's generation are kept for the key cache's TTL (as `HttpClient.keyCache` keeps them), so a
 * long log costs one fetch per author while a long-held Space still sees a rotation or revocation
 * within that window; validity is judged afresh at each call's `signedAt`.
 */
export function httpRingDirectory(http: HttpClient, options: { now?: () => number } = {}): RingDirectory {
	const fetched = new TtlCache<{ found: Generation | undefined }>({ now: options.now });

	async function generation(agentId: string, keyGen: number): Promise<Generation | undefined> {
		const cacheKey = `${agentId}\u0000${keyGen}`;
		const hit = fetched.get(cacheKey);
		if (hit !== undefined) return hit.found;
		let { keys } = await fetchAgentKeys(http, agentId);
		let history = false;
		if (keys.keyGen > keyGen) {
			({ keys } = await fetchAgentKeys(http, agentId, { gen: keyGen }));
			history = true;
		}
		const found = keys.keyGen === keyGen ? { keys, history } : undefined;
		fetched.set(cacheKey, { found });
		return found;
	}

	return {
		async signingKey(kid, signedAt) {
			let named: { agentId: string; keyGen: number };
			try {
				named = parseSigningKid(kid);
			} catch {
				return undefined;
			}
			try {
				const found = await generation(named.agentId, named.keyGen);
				if (found === undefined) return undefined;
				return signedWithinValidity(found.keys, signedAt, found.history) ? found.keys.signing : undefined;
			} catch (error) {
				if (error instanceof KeyChainError || isMissing(error)) return undefined;
				throw error;
			}
		},
		async recipientKeys(agentId) {
			try {
				const raw = await getPublishedKeys(http, agentId);
				const keys = verifyKeyChain(raw, { agentId }, pinsFor(http));
				return {
					kid: signingKid(agentId, keys.keyGen),
					x25519Pk: keys.encryption,
					mlKemPk: keys.pqEncryption,
				};
			} catch (error) {
				if (error instanceof KeyChainError || isMissing(error)) return undefined;
				throw error;
			}
		},
	};
}

/**
 * The calling agent from its config dir. Only the current generation's secrets are on disk, so an
 * envelope sealed to an older encryption key is skipped, not rejected: another member's client
 * refills the seat with an envelope sealed to the current key.
 */
export function ringSelfFromConfigDir(configDir: string, agentId: string): RingSelf {
	const keys = loadAgentKeys(configDir, agentId);
	const encKid = signingKid(agentId, keys.keyGen);
	return {
		agentId,
		signingKid: encKid,
		signingSeed: keys.signing.privateKey,
		encKid,
		encryptionPublic: { x25519Pk: keys.encryption.publicKey, mlKemPk: keys.pqEncryption.publicKey },
		encryptionSecrets: (kid) =>
			kid === encKid
				? { x25519Sk: keys.encryption.privateKey, mlKemSk: keys.pqEncryption.privateKey }
				: undefined,
	};
}
