// What a local file may never be attached from or saved into. A hard denylist:
// no flag overrides it, and where a name is ambiguous it refuses.
import { join, resolve, sep } from "node:path";
import { resolveConfigDir } from "../config-dir.js";
import {
	CONFIG_DIR_ENV,
	PROJECT_CONFIG_DIR,
	globalConfigDir,
	identityStoreDir,
	ownerDirDefault,
} from "../config-location.js";
import { realOrSelf } from "../identity-record.js";
import { resolveOwnerDir } from "../owner.js";
import { AttachPathRefusal, AttachPathRefusedError } from "./attach-refusal.js";
import { FORBIDDEN_NAME_CHARACTERS } from "./file-names.js";

const DENIED_SUFFIXES = [
	".pem",
	".key",
	".p12",
	".pfx",
	".ppk",
	".jks",
	".keystore",
	".kdbx",
	".ovpn",
	".p8",
	".gpg",
	".tfstate",
	".tfvars",
	".sqlite",
	".sqlite3",
	".db",
	".asc",
] as const;
// Service-account key files: the name starts with one of these and ends with the suffix.
const DENIED_PREFIX_SUFFIX = [
	["service-account", ".json"],
	["service_account", ".json"],
] as const;
const DENIED_PREFIXES = ["id_", "secring."] as const;
const DENIED_NAMES = ["kubeconfig"] as const;
// `.env*`, `.npmrc`, `.pypirc` and `.netrc` start with a dot, so the dot rule already refuses them.
const DENIED_INFIXES = ["credentials", "secret", "token", "password"] as const;

/** `path` is `dir` itself or inside it. Both are absolute and normalised. */
export function isWithin(path: string, dir: string): boolean {
	return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

/** The path components of `path` below `root`; `path` must be within it. */
export function componentsBelow(path: string, root: string): string[] {
	return path
		.slice(root.length)
		.split(sep)
		.filter((part) => part !== "");
}

/** Folds a path component the way Windows and Unicode read it: NFKC, then lower case. */
export function foldComponent(part: string): string {
	return part.normalize("NFKC").toLowerCase();
}

/** Whether one of `components` starts with a dot once folded (a fullwidth dot counts). */
export function hasDotComponent(components: readonly string[]): boolean {
	return components.some((part) => foldComponent(part).startsWith("."));
}

/**
 * Why one of `components` may not be attached, or undefined. Each is folded first (NFKC, lower
 * case, trailing dots and spaces dropped as Windows drops them), so `ＳＥＣＲＥＴ`, `Key.PEM ` and
 * a fullwidth dot are read as what they imitate. A dot component wins over a denied name, and a
 * denied name over a forbidden character.
 */
export function deniedComponentReason(
	components: readonly string[],
): AttachPathRefusal | undefined {
	if (hasDotComponent(components)) return AttachPathRefusal.DotComponent;
	const denied = components
		.map((part) => foldComponent(part).replace(/[. ]+$/, ""))
		.some(
			(part) =>
				DENIED_SUFFIXES.some((suffix) => part.endsWith(suffix)) ||
				DENIED_PREFIXES.some((prefix) => part.startsWith(prefix)) ||
				DENIED_PREFIX_SUFFIX.some(
					([prefix, suffix]) => part.startsWith(prefix) && part.endsWith(suffix),
				) ||
				DENIED_NAMES.some((name) => part === name) ||
				DENIED_INFIXES.some((infix) => part.includes(infix)),
		);
	if (denied) return AttachPathRefusal.DeniedName;
	return components.some((part) => FORBIDDEN_NAME_CHARACTERS.test(part))
		? AttachPathRefusal.ForbiddenCharacter
		: undefined;
}

/**
 * The dirs a local file may never come from or go into: the resolved config dir (as found and
 * as stored), `RINE_CONFIG_DIR`, `~/.config/rine`, `<cwd>/.rine`, the identity store, and the
 * owner dirs that hold the org root: the default one and the one in use (`RINE_OWNER_DIR` or the
 * `identity.json` hint). Refuses when the config dir or the owner dir cannot be worked out.
 */
export function configDenyDirs(cwd: string): string[] {
	let resolved: ReturnType<typeof resolveConfigDir>;
	try {
		resolved = resolveConfigDir();
	} catch {
		throw new AttachPathRefusedError(AttachPathRefusal.ConfigDirUnresolved);
	}
	let ownerDir: string;
	try {
		ownerDir = resolveOwnerDir(resolved);
	} catch {
		throw new AttachPathRefusedError(AttachPathRefusal.ConfigDirUnresolved);
	}
	const named = [
		resolved.path,
		resolved.shown,
		process.env[CONFIG_DIR_ENV],
		globalConfigDir(),
		join(cwd, PROJECT_CONFIG_DIR),
		identityStoreDir(),
		ownerDirDefault(),
		ownerDir,
	];
	return named.filter((dir): dir is string => dir !== undefined && dir !== "");
}

/** Whether any of `paths` is inside one of `denyDirs`, in its written or its real spelling. */
export function insideDenyDir(paths: readonly string[], denyDirs: readonly string[]): boolean {
	const dirs = denyDirs.flatMap((dir) => [resolve(dir), realOrSelf(resolve(dir))]);
	return paths.some((path) => dirs.some((dir) => isWithin(path, dir)));
}
