import { describe, expect, it } from "vitest";
import { SaveRefusal } from "../src/files/save-refusal.js";
import { SaveDirChooser, saveDirRefusal, writtenSpelling } from "../src/files/save-dir.js";

// A home with none of the dirs below it, so the dot rule never answers before the list does.
const HOME = "/nonexistent-home";
const ROOT = "/work/project";

const refusal = (dir: string, chosenBy: SaveDirChooser) =>
	saveDirRefusal(dir, { chosenBy, roots: [ROOT], explicitRoots: [ROOT], home: HOME }, writtenSpelling);

describe("folders a service manager or a shell starts from", () => {
	const dirs = [
		`${ROOT}/.config/systemd/user`,
		`${ROOT}/.local/share/systemd/user`,
		`${ROOT}/.zshrc.d`,
		`${ROOT}/.config/fish/conf.d`,
	];

	it.each(dirs)("test_saveDirRefusal_when_agent_names_%s_then_refused", (dir) => {
		expect(refusal(dir, SaveDirChooser.Agent)).toBe(SaveRefusal.DirAutoload);
	});

	it.each(dirs)("test_saveDirRefusal_when_user_names_%s_then_allowed", (dir) => {
		expect(refusal(dir, SaveDirChooser.User)).toBeUndefined();
	});

	it("test_saveDirRefusal_when_no_chooser_is_given_then_treated_as_the_agent", () => {
		expect(saveDirRefusal(`${ROOT}/.zshrc.d`, { roots: [ROOT], explicitRoots: [ROOT], home: HOME }, writtenSpelling)).toBe(
			SaveRefusal.DirAutoload,
		);
	});

	it("test_saveDirRefusal_when_agent_names_an_ordinary_folder_in_a_root_then_allowed", () => {
		expect(refusal(`${ROOT}/received`, SaveDirChooser.Agent)).toBeUndefined();
	});

	it("test_saveDirRefusal_when_either_names_the_shared_autoload_list_then_refused", () => {
		expect(refusal(`${ROOT}/.claude/commands`, SaveDirChooser.User)).toBe(SaveRefusal.DirAutoload);
		expect(refusal(`${ROOT}/.claude/commands`, SaveDirChooser.Agent)).toBe(SaveRefusal.DirAutoload);
	});
});
