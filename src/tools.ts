// The page's side of the worker: call a tool function by name, with
// progress and cancelling. Calls that need the page itself (the bookmarklet,
// receiving captures, printing) load the bundle here instead.

import type { Progress, ToolError } from "./types.ts";

type Pending = {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	onProgress?: Progress;
	onReport?: (lines: string[]) => void;
};

let worker: Worker | undefined;
let next = 1;
const pending = new Map<number, Pending>();

function start(): Worker {
	if (worker) {
		return worker;
	}
	worker = new Worker(new URL("./worker.js", import.meta.url), {
		type: "module",
	});
	worker.addEventListener("message", (event: MessageEvent) => {
		const { id, result, error, progress, report } = event.data as {
			id: number;
			result?: unknown;
			error?: ToolError;
			progress?: [number, number, string?];
			report?: string[];
		};
		const call = pending.get(id);
		if (!call) {
			return;
		}
		if (progress) {
			call.onProgress?.(...progress);
			return;
		}
		if (report) {
			call.onReport?.(report);
			return;
		}
		pending.delete(id);
		if (error) {
			call.reject(toolError(error));
		} else {
			call.resolve(result);
		}
	});
	worker.addEventListener("error", (event) => {
		event.preventDefault();
		const message =
			"A tool failed to load. Reload the page; if it keeps happening, this browser may be too old.";
		for (const call of pending.values()) {
			call.reject(toolError({ message, code: "load" }));
		}
		pending.clear();
		worker = undefined;
	});
	return worker;
}

export class ToolFailure extends Error {
	code?: string;
	constructor(error: ToolError) {
		super(error.message);
		this.code = error.code;
	}
}
const toolError = (error: ToolError) => new ToolFailure(error);

export type CallOptions = {
	onProgress?: Progress;
	onReport?: (lines: string[]) => void;
	signal?: AbortSignal;
	/** index of the options argument that gets onProgress and signal */
	long?: number;
};

/** Runs `tool.fn(...args)` in the worker. */
export function call<T>(
	tool: "bitextual" | "dala" | "books",
	fn: string,
	args: unknown[],
	options: CallOptions = {},
): Promise<T> {
	const w = start();
	const id = next++;
	return new Promise<T>((resolve, reject) => {
		if (options.signal?.aborted) {
			reject(toolError({ message: "Stopped.", code: "cancelled" }));
			return;
		}
		pending.set(id, {
			resolve: resolve as (value: unknown) => void,
			reject,
			onProgress: options.onProgress,
			onReport: options.onReport,
		});
		options.signal?.addEventListener(
			"abort",
			() => {
				w.postMessage({ cancel: id });
				// don't wait for the tool to notice
				if (pending.delete(id)) {
					reject(toolError({ message: "Stopped.", code: "cancelled" }));
				}
			},
			{ once: true },
		);
		w.postMessage({ id, tool, fn, args, long: options.long });
	});
}

// biome-ignore lint/suspicious/noExplicitAny: an untyped bundle
const here = new Map<string, Promise<Record<string, any>>>();
/** The bundle loaded on the page, for calls that need a window. */
export function onPage(tool: "bitextual" | "dala") {
	let module = here.get(tool);
	if (!module) {
		module = import(
			new URL(`./vendor/${tool}/${tool}.js`, import.meta.url).href
		);
		here.set(tool, module);
	}
	return module;
}
