// Real-subprocess worker for the bound-dirs cross-process test, run under vite-node
// so it loads the source. It prints "ready", waits for one line on stdin (so every
// worker starts writing at once), then records each `.rine` link it is given, one
// write each. HOME comes from the environment the test passes.
//
//   vite-node bound-dir-writer-worker.ts <link>...
import { recordBoundDir } from "../../src/bound-dirs-write.js";

const links = process.argv.slice(2);

process.stdout.write("ready\n");
process.stdin.once("data", () => {
	for (const link of links) recordBoundDir(link);
	process.exit(0);
});
