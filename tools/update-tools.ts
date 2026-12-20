// Vendors each tool's browser bundle into vendor/<tool>/ and records what was
// copied in vendor/versions.json (repo, commit, SHA-256 of every file), so
// the site only changes when this repo does.
//
//   node tools/update-tools.ts                  download both from the tools' sites (tools.json
//                                               "pages"), refusing unless they serve the pinned "commit"
//   node tools/update-tools.ts dala --commit bfd90e3
//                                               one tool, at a new pin (then update tools.json)
//   node tools/update-tools.ts --from local     copy from local builds (tools.json "local")
//   node tools/update-tools.ts --from stubs     the stand-ins in test/stubs (for working offline)
//   node tools/update-tools.ts --check          verify vendor/ against versions.json

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const vendor = join(root, "vendor");
const versionsFile = join(vendor, "versions.json");

type Tool = {
	repo: string;
	entry: string;
	local: string;
	pages: string;
	/** the commit to vendor from the site (it must be the one the site serves) */
	commit?: string;
	/** the files to take from the site, when it publishes no manifest.json */
	files?: string[];
	/** known SHA-256s (from the tool's own release notes), checked on download */
	sha256?: Record<string, string>;
};
type Pinned = {
	repo: string;
	commit: string;
	version?: string;
	source: string;
	updated: string;
	files: Record<string, string>;
};
type Versions = { tools: Record<string, Pinned> };

const tools = JSON.parse(
	await readFile(join(root, "tools.json"), "utf8"),
) as Record<string, Tool>;
const sha256 = (bytes: Uint8Array) =>
	createHash("sha256").update(bytes).digest("hex");

async function walk(dir: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) {
			out.push(...(await walk(path)));
		} else if (entry.isFile()) {
			out.push(path);
		}
	}
	return out;
}

async function readVersions(): Promise<Versions> {
	try {
		return JSON.parse(await readFile(versionsFile, "utf8")) as Versions;
	} catch {
		return { tools: {} };
	}
}

/** Checks every vendored file against versions.json; returns the problems. */
export async function check(): Promise<string[]> {
	const versions = await readVersions();
	const problems: string[] = [];
	for (const name of Object.keys(tools)) {
		const pinned = versions.tools[name];
		if (!pinned) {
			problems.push(`${name}: not vendored (run npm run update-tools)`);
			continue;
		}
		const dir = join(vendor, name);
		const present = new Set(
			(await walk(dir).catch(() => [])).map((f) =>
				relative(dir, f).split(sep).join("/"),
			),
		);
		for (const [file, hash] of Object.entries(pinned.files)) {
			present.delete(file);
			try {
				if (sha256(await readFile(join(dir, file))) !== hash) {
					problems.push(`${name}/${file}: changed since it was vendored`);
				}
			} catch {
				problems.push(`${name}/${file}: missing`);
			}
		}
		for (const extra of present) {
			problems.push(`${name}/${extra}: not listed in versions.json`);
		}
		if (!pinned.files[tools[name]?.entry ?? ""]) {
			problems.push(`${name}: the entry file is missing`);
		}
	}
	return problems;
}

function gitCommit(dir: string): string {
	try {
		const commit = execFileSync("git", ["-C", dir, "rev-parse", "HEAD"], {
			encoding: "utf8",
		}).trim();
		const dirty = execFileSync(
			"git",
			["-C", dir, "status", "--porcelain", "--untracked-files=no"],
			{ encoding: "utf8" },
		).trim();
		return dirty ? `${commit}+local-changes` : commit;
	} catch {
		return "unknown";
	}
}

async function fromDir(dir: string): Promise<Map<string, Uint8Array>> {
	const files = new Map<string, Uint8Array>();
	for (const path of await walk(dir)) {
		const name = relative(dir, path).split(sep).join("/");
		if (name.endsWith(".map")) {
			continue; // source maps stay with the tool's own site
		}
		files.set(name, new Uint8Array(await readFile(path)));
	}
	return files;
}

async function fromPages(
	name: string,
	tool: Tool,
	wanted?: string,
): Promise<{ files: Map<string, Uint8Array>; commit: string; version?: string }> {
	const base = tool.pages.endsWith("/") ? tool.pages : `${tool.pages}/`;
	const commit = wanted ?? tool.commit;
	// a manifest.json if the site has one, else the file list in tools.json
	let list = tool.files ?? [tool.entry];
	let expected: Record<string, string> = { ...tool.sha256 };
	let served: string | undefined;
	const response = await fetch(new URL("manifest.json", base));
	if (response.ok) {
		const manifest = (await response.json()) as { commit: string; files: string[] | Record<string, string> };
		served = manifest.commit;
		if (Array.isArray(manifest.files)) {
			list = manifest.files;
		} else {
			list = Object.keys(manifest.files);
			expected = { ...manifest.files, ...expected };
		}
	}
	const files = new Map<string, Uint8Array>();
	for (const file of list) {
		if (file.includes("..") || file.startsWith("/")) {
			throw new Error(`${name}: refusing the file name ${file}`);
		}
		const got = await fetch(new URL(file, base));
		if (!got.ok) {
			throw new Error(`${name}: ${file}: HTTP ${got.status}`);
		}
		const bytes = new Uint8Array(await got.arrayBuffer());
		if (expected[file] && expected[file] !== sha256(bytes)) {
			throw new Error(`${name}: ${file} doesn't match its published SHA-256`);
		}
		files.set(file, bytes);
	}
	// the bundle names the commit it was built from (its `version` export)
	const entry = new TextDecoder().decode(files.get(tool.entry));
	served ??= /["'`]([0-9a-f]{40})["'`]/.exec(entry)?.[1];
	if (commit && !(served ?? "").startsWith(commit) && !entry.includes(commit)) {
		throw new Error(
			`${name}: the site serves ${served ?? "an unknown commit"}, not ${commit}; wait for its deployment or pin the served commit`,
		);
	}
	return { files, commit: commit && entry.includes(commit) ? commit : (served ?? "unknown") };
}

async function main() {
	const args = process.argv.slice(2);
	if (args.includes("--check")) {
		const problems = await check();
		for (const problem of problems) {
			console.error(problem);
		}
		process.exit(problems.length ? 1 : 0);
	}
	const fromIndex = args.indexOf("--from");
	const from = fromIndex >= 0 ? args[fromIndex + 1] : "pages";
	const commitIndex = args.indexOf("--commit");
	const commit = commitIndex >= 0 ? args[commitIndex + 1] : undefined;
	const named = args.filter(
		(arg, i) =>
			!arg.startsWith("--") &&
			args[i - 1] !== "--from" &&
			args[i - 1] !== "--commit",
	);
	const chosen = named.length ? named : Object.keys(tools);
	const versions = await readVersions();
	for (const name of chosen) {
		const tool = tools[name];
		if (!tool) {
			throw new Error(`unknown tool ${name}; tools.json has ${Object.keys(tools).join(", ")}`);
		}
		let files: Map<string, Uint8Array>;
		let pinnedCommit: string;
		let source: string;
		let version: string | undefined;
		if (from === "local") {
			const dir = resolve(root, tool.local);
			if (!(await stat(join(dir, tool.entry)).catch(() => undefined))) {
				throw new Error(`${name}: ${join(dir, tool.entry)} isn't built yet`);
			}
			files = await fromDir(dir);
			pinnedCommit = gitCommit(dir);
			source = `local build (${tool.local})`;
		} else if (from === "pages") {
			({ files, commit: pinnedCommit, version } = await fromPages(name, tool, commit));
			source = tool.pages;
		} else if (from === "stubs") {
			files = await fromDir(join(root, "test/stubs", name));
			pinnedCommit = "stub";
			source = "test/stubs";
		} else {
			throw new Error(`--from ${from}? Use local, pages or stubs.`);
		}
		if (!files.has(tool.entry)) {
			throw new Error(`${name}: no ${tool.entry} in what was fetched`);
		}
		const dir = join(vendor, name);
		await rm(dir, { recursive: true, force: true });
		const hashes: Record<string, string> = {};
		for (const [file, bytes] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
			await mkdir(dirname(join(dir, file)), { recursive: true });
			await writeFile(join(dir, file), bytes);
			hashes[file] = sha256(bytes);
		}
		versions.tools[name] = {
			repo: tool.repo,
			commit: pinnedCommit,
			version,
			source,
			updated: new Date().toISOString(),
			files: hashes,
		};
		const size = [...files.values()].reduce((n, b) => n + b.length, 0);
		console.log(`${name}: ${files.size} files, ${(size / 1024).toFixed(0)} KB, commit ${pinnedCommit}`);
	}
	await mkdir(vendor, { recursive: true });
	await writeFile(versionsFile, `${JSON.stringify(versions, null, "\t")}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	await main();
}
