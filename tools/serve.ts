// A small static server for the built site: node tools/serve.ts [port] [dir]

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const types: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript",
	".mjs": "text/javascript",
	".css": "text/css",
	".wasm": "application/wasm",
	".svg": "image/svg+xml",
	".png": "image/png",
	".json": "application/json",
	".webmanifest": "application/manifest+json",
	".zip": "application/zip",
	".map": "application/json",
	".dic": "text/plain; charset=utf-8",
	".txt": "text/plain; charset=utf-8",
};

/** Serves `dir` on 127.0.0.1:`port`; resolves once listening. */
export function serve(dir: string, port: number) {
	const base = resolve(dir);
	const server = createServer(async (request, response) => {
		const path = decodeURIComponent(
			new URL(request.url ?? "/", "http://x").pathname,
		);
		const file = normalize(
			join(base, path.endsWith("/") ? `${path}index.html` : path),
		);
		if (!file.startsWith(base)) {
			response.writeHead(403).end();
			return;
		}
		try {
			const body = await readFile(file);
			response.writeHead(200, {
				"Content-Type": types[extname(file)] ?? "application/octet-stream",
				"Cache-Control": "no-store",
			});
			response.end(body);
		} catch {
			response.writeHead(404).end("not found");
		}
	});
	return new Promise<typeof server>((ok, fail) => {
		server.once("error", fail); // such as: the port is taken
		server.listen(port, "127.0.0.1", () => ok(server));
	});
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const port = Number(process.argv[2] ?? 8810);
	await serve(process.argv[3] ?? join(root, "dist"), port);
	console.log(`http://127.0.0.1:${port}/`);
}
