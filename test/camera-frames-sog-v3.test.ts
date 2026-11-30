import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { WebPCodec } from "@playcanvas/splat-transform";
import { decodeSogV3 } from "../src/engine/sog-v3-decoder.js";
import { readSogV3Source } from "../src/engine/sog-v3.js";
import { PackedSplats } from "../src/engine/spark-integration/spark-symbols.js";
import { buildZipArchiveBytes } from "../src/project-archive.js";

WebPCodec.wasmUrl = fileURLToPath(
	import.meta.resolve("@playcanvas/splat-transform/lib/webp.wasm"),
);
const codec = await WebPCodec.create();
const jsonBytes = (value) => new TextEncoder().encode(JSON.stringify(value));
const codebook = (fn) => Array.from({ length: 256 }, (_, i) => fn(i));
const image = (pixels) =>
	codec.encodeLosslessRGBA(Uint8Array.from(pixels), pixels.length / 4, 1);
const close = (value, expected, epsilon = 0.005) =>
	assert.ok(
		Math.abs(value - expected) < epsilon,
		`${value} differs from ${expected}`,
	);
const meta = {
	version: 3,
	count: 3,
	means: {
		mins: [0, 0, 0],
		maxs: [Math.log(2), Math.log(3), Math.log(4)],
		files: ["lo", "hi"],
	},
	quats: { files: ["q"] },
	scales: { files: ["s"], codebook: codebook((i) => Math.log(1 / (i + 1))) },
	sh0: {
		files: ["c"],
		codebook: codebook((i) => (i / 255 - 0.5) / 0.28209479177387814),
	},
	opacity: { max: 1.5625 },
};
const position = image([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
const entries = {
	"nested/meta.json": jsonBytes(meta),
	"nested/lo": position,
	"nested/hi": position,
	"nested/q": image([
		128, 128, 128, 255, 255, 128, 128, 255, 128, 128, 192, 255,
	]),
	"nested/s": image([0, 4, 9, 255, 0, 4, 9, 255, 0, 4, 9, 255]),
	"nested/c": image([51, 102, 204, 102, 204, 51, 102, 204, 102, 204, 51, 255]),
};
const source = await readSogV3Source(
	await buildZipArchiveBytes(entries, { level: 0 }),
);
const splats = new PackedSplats(await decodeSogV3(source, codec));
assert.equal(splats.numSplats, 3);
assert.equal(splats.getNumSh(), 0);
for (let i = 0; i < 3; i++) {
	const { center, quaternion, opacity, scales, color } = splats.getSplat(i);
	assert.deepEqual(
		center.toArray(),
		[
			[1, 0, 0],
			[0, 2, 0],
			[0, 0, 3],
		][i],
	);
	const halfAngle = (Math.PI * 32) / 127;
	const expected = [
		[0, 0, 0, 1],
		[1, 0, 0, 0],
		[0, 0, Math.sin(halfAngle), Math.cos(halfAngle)],
	][i];
	close(
		Math.abs(
			quaternion.toArray().reduce((sum, q, j) => sum + q * expected[j], 0),
		),
		1,
		0.0001,
	);
	close(opacity, [0.25, 1, 1.5625][i]);
	for (const [j, value] of [1, 0.2, 0.1].entries())
		close(scales.toArray()[j], value, value * 0.05);
	close(color.r, [0.2, 0.8, 0.4][i]);
}

// A palette index above 65535 uses label B. Band 4 changes the source stride,
// including the start of the following entry, even when rendering bands 1–3.
const label = 65537;
const stride = 24;
const width = 64 * stride;
const height = Math.ceil((label + 1) / 64);
const centroids = new Uint8Array(width * height * 4);
for (let i = 3; i < centroids.length; i += 4) centroids[i] = 255;
for (const c of [0, 3, 8]) centroids[(label * stride + c) * 4] = 255;
const shN = {
	files: ["palette", "labels"],
	count: label + 1,
	bands: 4,
	codebook: codebook((i) => i / 255),
};
const shTextures = new Map(source.textures);
shTextures.set(
	"palette",
	new Blob([codec.encodeLosslessRGBA(centroids, width, height)]),
);
shTextures.set(
	"labels",
	new Blob([image([1, 0, 1, 255, 0, 0, 0, 255, 1, 0, 1, 255])]),
);
const withSh = await decodeSogV3(
	{ meta: { ...meta, shN }, textures: shTextures },
	codec,
);
assert.equal(withSh.extra.sh1[0], 63);
assert.equal(withSh.extra.sh2[0], 127);
assert.equal(withSh.extra.sh3[0], 31);
for (const [key, words] of [
	["sh1", 2],
	["sh2", 4],
	["sh3", 4],
] as const) {
	assert.equal(withSh.extra[key][words], 0);
	assert.equal(withSh.extra[key][2 * words], withSh.extra[key][0]);
}

for (const version of [undefined, 1, 2]) {
	const legacy = await buildZipArchiveBytes({
		"meta.json": jsonBytes({ version }),
	});
	assert.equal(await readSogV3Source(legacy), null);
}
assert.equal(await readSogV3Source(new TextEncoder().encode("ply\n")), null);
await assert.rejects(
	readSogV3Source(
		await buildZipArchiveBytes({ "meta.json": jsonBytes({ version: 4 }) }),
	),
	/Unsupported SOG version: 4/,
);
await assert.rejects(
	decodeSogV3({ ...source, meta: { ...meta, count: 4 } }, codec),
	/texture too small/,
);
