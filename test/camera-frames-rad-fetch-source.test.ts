import assert from "node:assert/strict";
import { createRadBundleFetchSource } from "../src/project/file/rad-fetch-source.js";

const signal = new AbortController().signal;
const retained = new Uint8Array([4, 5, 6, 7]);
const source = createRadBundleFetchSource({
	root: { path: "a/root.rad", blob: new Blob([retained]) },
	chunks: [
		{ path: "other/part.radc", bytes: new Uint8Array([1]) },
		{ path: "a/part.radc", bytes: retained },
		{ path: "a/sub/unique.radc", loadBytes: async () => retained.subarray(2) },
	],
});
assert.deepEqual([...(await source.fetchRange(signal, 2, 8))], [6, 7]);
assert.deepEqual([...(await source.fetchRange(signal, 0, 0))], []);
const chunk = await source.fetchChunkFile(signal, "./part.radc");
assert.deepEqual([...chunk], [...retained]);
structuredClone(chunk.buffer, { transfer: [chunk.buffer] });
assert.deepEqual([...retained], [4, 5, 6, 7]);
assert.deepEqual(
	[...(await source.fetchChunkFile(signal, "sub\\unique.radc"))],
	[6, 7],
);
assert.deepEqual(
	[...(await source.fetchChunkFile(signal, "unique.radc"))],
	[6, 7],
);
assert.deepEqual([...(await source.fetchChunkById(signal, 0))], [1]);
assert.throws(
	() => source.validateChunks({ chunks: [{ filename: "absent.radc" }] }),
	/absent\.radc/,
);
await assert.rejects(source.fetchRange(AbortSignal.abort(), 0, 1), {
	name: "AbortError",
});

const controller = new AbortController();
const interrupted = createRadBundleFetchSource({
	root: {
		loadBytes: async () => {
			controller.abort();
			return retained;
		},
	},
});
await assert.rejects(interrupted.fetchRange(controller.signal, 0, 1), {
	name: "AbortError",
});

class BrokenBlob extends Blob {
	slice() {
		return this;
	}
	async arrayBuffer(): Promise<ArrayBuffer> {
		throw new Error("unreadable file");
	}
}
const fallback = createRadBundleFetchSource({
	root: { blob: new BrokenBlob(), loadBytes: async () => retained },
});
assert.deepEqual([...(await fallback.fetchRange(signal, 1, 2))], [5, 6]);
