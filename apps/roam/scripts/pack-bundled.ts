// One tarball of Pi Roam that carries every package it needs in its own `node_modules`, as bundled dependencies:
// `npm install -g <tarball>` installs a build whose workspace packages (Chord, pi-env with its daemons, ...) npm's
// registry does not have, at the versions of the repository's lock, and asks the registry for nothing. Made from the
// install of a local release (release-local.ts), which is JavaScript but for esbuild: its binary is fetched from the
// registry for each system of `SYSTEMS`. Bundling the workspace packages alone is not enough: npm 11 then leaves the
// registry packages Pi Roam itself depends on (react, esbuild) as empty folders. Run from the repository root:
//   npm run release:roam:local -- --out /tmp/pi-roam-release --skip-test
//   node apps/roam/scripts/pack-bundled.ts --release /tmp/pi-roam-release --out /tmp/pi-roam.tgz

import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

/** The systems the tarball runs on, as esbuild names their packages. */
const SYSTEMS = ["linux-x64", "linux-arm64"];

const { values } = parseArgs({ options: { release: { type: "string" }, out: { type: "string" } } });
if (values.release === undefined || values.out === undefined) {
	console.log("Usage: node apps/roam/scripts/pack-bundled.ts --release <release folder> --out <tarball>");
	process.exit(2);
}
const installed = join(resolve(values.release), "install", "node_modules");
const out = resolve(values.out);
const work = await mkdtemp(join(tmpdir(), "pi-roam-bundled-"));
try {
	const folder = join(work, "package");
	const modules = join(folder, "node_modules");
	await cp(join(installed, "@earendil-works", "pi-roam"), folder, { recursive: true });
	// npm's own files stay out: the commands' links, the hidden lock.
	await cp(installed, modules, {
		recursive: true,
		filter: (path) => ![".bin", ".package-lock.json"].some((name) => path === join(installed, name)),
	});
	await rm(join(modules, "@earendil-works", "pi-roam"), { recursive: true });
	await rm(join(modules, "@esbuild"), { recursive: true });
	const esbuild = JSON.parse(await readFile(join(modules, "esbuild", "package.json"), "utf8")) as { version: string };
	for (const system of SYSTEMS) {
		const target = join(modules, "@esbuild", system);
		await mkdir(target, { recursive: true });
		const spec = `@esbuild/${system}@${esbuild.version}`;
		const packed = execFileSync("npm", ["pack", spec, "--silent", "--pack-destination", work], { encoding: "utf8" });
		execFileSync("tar", ["-xzf", join(work, packed.trim()), "--strip-components=1", "-C", target]);
	}
	const manifest = JSON.parse(await readFile(join(folder, "package.json"), "utf8")) as {
		readonly dependencies: Readonly<Record<string, string>>;
	};
	const bundled = { ...manifest, bundleDependencies: Object.keys(manifest.dependencies) };
	await writeFile(join(folder, "package.json"), `${JSON.stringify(bundled, null, "\t")}\n`);
	const tarball = join(work, "pi-roam.tgz");
	execFileSync("tar", ["-czf", tarball, "--owner=0", "--group=0", "--numeric-owner", "-C", work, "package"]);
	await rm(out, { force: true });
	await rename(tarball, out).catch(() => cp(tarball, out));
	console.log(out);
} finally {
	await rm(work, { recursive: true, force: true });
}
