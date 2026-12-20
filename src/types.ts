// What the shell expects of the two tool bundles (docs/contract.md). Only
// the parts the shell uses are typed; the bundles may offer more.

export type Progress = (done: number, total: number, message?: string) => void;
export type Long = { onProgress?: Progress; signal?: AbortSignal };

export type Chapter = { number: number; title: string; paragraphs: number };
export type BookInfo = {
	title: string;
	author?: string;
	language?: string;
	chapters: Chapter[];
	kind: "plain" | "footnote" | "inline" | "reader-html";
	translationLanguage?: string;
	machine?: boolean;
	cover?: Uint8Array | string;
	pairs?: number;
};
export type Estimate = {
	paragraphs: number;
	requests: number;
	minutes: number;
	dollars?: number;
};
export type BookMeta = {
	language?: string;
	translationLanguage?: string;
	author?: string;
	kind?: string;
	source?: string;
	chapters?: number;
	[key: string]: unknown;
};
export type BookEntry = {
	id: string;
	title: string;
	meta?: BookMeta;
	added?: number;
	cover?: string | Uint8Array | Blob;
	position?: number;
	hasOriginal?: boolean;
};
export type StoredBook = BookEntry & {
	master: Uint8Array;
	original?: Uint8Array;
};

export type Capture = {
	url: string;
	title?: string;
	site?: string;
	comments?: number;
	/** how it came: "bookmarklet" or "extension" (newer dala) */
	via?: string;
	[key: string]: unknown;
};
export type Omitted = { url: string; what: string; why: string };

/** An error as it crosses from the worker: a message for people, a code for the shell. */
export type ToolError = { message: string; code?: string };
