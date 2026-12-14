// A save directory that runs through a symlink is judged where it really lands, before anything is created there.
import * as fs from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SaveDirChooser, SaveRefusal, SaveRefusedError, saveAttachmentFile } from "../src/files/index.js";
import { plannedPath } from "../src/files/save-real-target.js";
import { scratchDir } from "./files-local-support.js";

const slot = { messageShort: "abcdef12", index: 0 };
let tmp: string;

beforeEach(() => {
	tmp = scratchDir();
});
afterEach(() => {
	fs.rmSync(tmp, { recursive: true, force: true });
});

function agentPolicy(root: string) {
	return { denyDirs: [], dirPolicy: { chosenBy: SaveDirChooser.Agent, roots: [root], explicitRoots: [root] } };
}

describe("saving through a symlinked directory", () => {
	it("refuses a link out of the root without creating anything at its target", async () => {
		const root = join(tmp, "work");
		const outside = join(tmp, "outside");
		fs.mkdirSync(root);
		fs.mkdirSync(outside);
		fs.symlinkSync(outside, join(root, "link"));
		const error = await saveAttachmentFile(join(root, "link", "new", "deep"), slot, "a.txt", Buffer.from("x"), agentPolicy(root)).catch(
			(e: unknown) => e,
		);
		expect(error).toBeInstanceOf(SaveRefusedError);
		expect((error as SaveRefusedError).reason).toBe(SaveRefusal.DirOutsideRoots);
		expect(fs.readdirSync(outside)).toEqual([]);
	});

	it("refuses a link into a dot folder without creating anything at its target", async () => {
		const user = { denyDirs: [], dirPolicy: { chosenBy: SaveDirChooser.User, home: tmp } };
		fs.mkdirSync(join(tmp, ".hidden"));
		fs.symlinkSync(join(tmp, ".hidden"), join(tmp, "plain"));
		const error = await saveAttachmentFile(join(tmp, "plain", "sub"), slot, "a.txt", Buffer.from("x"), user).catch((e: unknown) => e);
		expect((error as SaveRefusedError).reason).toBe(SaveRefusal.DirDotComponent);
		expect(fs.readdirSync(join(tmp, ".hidden"))).toEqual([]);
	});

	it("refuses a dangling link, whose target mkdir -p would create", async () => {
		const root = join(tmp, "work");
		fs.mkdirSync(root);
		fs.symlinkSync(join(tmp, "not-yet"), join(root, "dangling"));
		const error = await saveAttachmentFile(join(root, "dangling", "sub"), slot, "a.txt", Buffer.from("x"), agentPolicy(root)).catch(
			(e: unknown) => e,
		);
		expect((error as SaveRefusedError).reason).toBe(SaveRefusal.DirNotDirectory);
		expect(fs.existsSync(join(tmp, "not-yet"))).toBe(false);
	});

	it("still saves into a new folder under a link that stays inside the root", async () => {
		const root = join(tmp, "work");
		fs.mkdirSync(join(root, "real"), { recursive: true });
		fs.symlinkSync(join(root, "real"), join(root, "alias"));
		const saved = await saveAttachmentFile(join(root, "alias", "fresh"), slot, "a.txt", Buffer.from("x"), agentPolicy(root));
		expect(saved.path).toBe(join(root, "real", "fresh", "abcdef12-0-a.txt"));
		expect(saved.created).toBe(true);
	});
});

describe("plannedPath", () => {
	it("resolves the existing part and keeps the rest as written", () => {
		fs.mkdirSync(join(tmp, "real"));
		fs.symlinkSync(join(tmp, "real"), join(tmp, "alias"));
		expect(plannedPath(join(tmp, "alias", "a", "b"))).toBe(join(tmp, "real", "a", "b"));
	});
});
