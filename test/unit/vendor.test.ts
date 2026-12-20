import assert from "node:assert/strict";
import { test } from "node:test";
import { check } from "../../tools/update-tools.ts";

test("vendor/ matches vendor/versions.json", async () => {
	assert.deepEqual(await check(), []);
});
