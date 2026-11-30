import { ZipReader } from "../project-archive.js";

export async function readSogV3Source(source) {
	// Spark also recognizes splats by their signature when a ZIP extension is used.
	const blob = source instanceof Blob ? source : new Blob([source]);
	const header = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
	if (
		header[0] !== 0x50 ||
		header[1] !== 0x4b ||
		header[2] !== 3 ||
		header[3] !== 4
	)
		return null;
	const reader = await ZipReader.from(blob);
	try {
		const paths = reader.listFilenames();
		const manifest = paths.includes("meta.json")
			? "meta.json"
			: paths.find((path) => path.endsWith("/meta.json"));
		if (!manifest) return null;
		const meta = JSON.parse(await reader.text(manifest));
		if (meta.version == null || meta.version === 1 || meta.version === 2)
			return null;
		if (meta.version !== 3)
			throw new Error(`Unsupported SOG version: ${meta.version}`);
		const base = manifest.slice(0, manifest.lastIndexOf("/") + 1);
		const textures = new Map();
		for (const group of [
			meta.means,
			meta.quats,
			meta.scales,
			meta.sh0,
			meta.shN,
		]) {
			for (const name of group?.files ?? []) {
				textures.set(name, await reader.blob(base + name));
			}
		}
		return { meta, textures };
	} finally {
		await reader.close();
	}
}

export async function loadSogV3(source) {
	const input = await readSogV3Source(source);
	if (!input) return null;
	const worker = new Worker(new URL("./sog-v3.worker.js", import.meta.url), {
		type: "module",
	});
	try {
		return await new Promise((resolve, reject) => {
			worker.onmessage = ({ data }) => {
				if (data.error) reject(new Error(data.error));
				else resolve(data.result);
			};
			worker.onerror = (event) =>
				reject(new Error(event.message || "SOG v3 worker failed to load."));
			worker.postMessage(input);
		});
	} finally {
		worker.terminate();
	}
}
