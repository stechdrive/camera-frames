// PagedSplats transfers returned buffers to its decoder. A Blob read or a
// typed-array slice gives the worker ownership without detaching the project.
async function readRange(entry, signal, offset = 0, length) {
	signal.throwIfAborted();
	const end = length === undefined ? undefined : offset + length;
	if (entry?.blob instanceof Blob) {
		try {
			const buffer = await entry.blob.slice(offset, end).arrayBuffer();
			signal.throwIfAborted();
			return new Uint8Array(buffer);
		} catch (error) {
			signal.throwIfAborted();
			if (!entry.bytes && !entry.loadBytes) throw error;
		}
	}
	const bytes = entry?.bytes ?? (await entry?.loadBytes?.());
	signal.throwIfAborted();
	if (!bytes) throw new Error("Missing RAD bundle entry data.");
	const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
	return new Uint8Array(view.subarray(offset, end));
}

function normalizePath(name) {
	return name?.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

export function createRadBundleFetchSource({ root, chunks = [] }) {
	const byName = new Map();
	const byLeaf = new Map();
	const rootName = normalizePath(root.name ?? root.path ?? "");
	const rootDirectory = rootName.slice(0, rootName.lastIndexOf("/") + 1);
	for (const chunk of chunks) {
		const name = normalizePath(chunk.name ?? chunk.path);
		if (name) byName.set(name, chunk);
		if (chunk.path) byName.set(normalizePath(chunk.path), chunk);
		const leaf = name?.split("/").pop();
		if (leaf) byLeaf.set(leaf, byLeaf.has(leaf) ? null : chunk);
	}
	function getChunk(filename) {
		const name = normalizePath(filename);
		const entry =
			byName.get(rootDirectory + name) ?? byName.get(name) ?? byLeaf.get(name);
		if (!entry) throw new Error(`Missing RAD chunk: ${filename}`);
		return entry;
	}
	return {
		validateChunks(meta) {
			for (const chunk of meta.chunks) {
				if (chunk.filename) getChunk(chunk.filename);
			}
		},
		fetchRange: (signal, offset, length) =>
			readRange(root, signal, offset, length),
		async fetchChunkFile(signal, filename) {
			return readRange(getChunk(filename), signal);
		},
		fetchChunkById: (signal, index) => readRange(chunks[index], signal),
	};
}
