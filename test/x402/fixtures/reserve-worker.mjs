// Real-subprocess worker for the reserveSpend cross-process contention test. Imports
// the BUILT package so it exercises the exact code a consumer runs, and so the OS
// file-lock is genuinely cross-process. The test builds it into a private directory
// named by SPEND_WORKER_BUILD (never dist/, which other ci.sh lanes read meanwhile).
// Args are passed as an argv array (no shell), so no quoting/escaping is involved.
//
//   SPEND_WORKER_BUILD=<dir> node reserve-worker.mjs <configDir> <agentId> <policyJson> <reqJson> [messageId] [nowSeconds]
//
// Prints "OK <canonicalValue>" and exits 0 on a reservation, "ERR <code>" and exits 3
// on a typed X402Error refusal, or the stack on stderr and exits 1 otherwise.

import { join } from "node:path";
import { pathToFileURL } from "node:url";

const build = process.env.SPEND_WORKER_BUILD;
if (!build) throw new Error("SPEND_WORKER_BUILD is not set (the test sets it)");
const { X402Error, reserveSpend } = await import(
	pathToFileURL(join(build, "index.js")).href
);

const [configDir, agentId, policyJson, reqJson, messageId, nowSeconds] =
	process.argv.slice(2);

const opts = {};
if (messageId) opts.messageId = messageId;
if (nowSeconds) opts.nowSeconds = Number(nowSeconds);

try {
	const value = await reserveSpend(
		configDir,
		agentId,
		JSON.parse(policyJson),
		JSON.parse(reqJson),
		opts,
	);
	process.stdout.write(`OK ${value.toString()}`);
} catch (err) {
	if (err instanceof X402Error) {
		process.stdout.write(`ERR ${err.code}`);
		process.exit(3);
	}
	process.stderr.write(String((err && err.stack) || err));
	process.exit(1);
}
