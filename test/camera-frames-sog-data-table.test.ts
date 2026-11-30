import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
import { normalizeBinaryPly } from "../src/engine/ply-byte-order.js";
import { readSogDataTable } from "../src/engine/sog-data-table.js";

// A native SPZ v2 point with asymmetric position, rotation and SH. Check
// against the file's numeric values independently of the encoder/decoder pair.
const spzHeader = Buffer.alloc(16);
spzHeader.write("NGSP");
spzHeader.writeUInt32LE(2, 4);
spzHeader.writeUInt32LE(1, 8);
spzHeader[12] = 3;
const sh = Array.from({ length: 45 }, (_, i) => 144 + i);
const spz = gzipSync(
	Buffer.concat([
		spzHeader,
		Buffer.from([
			1,
			0,
			0,
			2,
			0,
			0,
			3,
			0,
			0,
			192,
			140,
			149,
			158,
			112,
			120,
			128,
			144,
			152,
			168,
			...sh,
		]),
	]),
);
for (const bands of [0, 1, 2, 3]) {
	const table = await readSogDataTable("native.spz", spz, bands);
	const row = table.getRow(0);
	assert.deepEqual([row.x, row.y, row.z], [1, 2, 3]);
	for (const [i, byte] of [144, 152, 168].entries()) {
		assert.ok(Math.abs(row[`rot_${i + 1}`] - (byte / 127.5 - 1)) < 0.0001);
	}
	const coefficients = (bands + 1) ** 2 - 1;
	for (let channel = 0; channel < 3; channel++) {
		for (let i = 0; i < coefficients; i++) {
			assert.equal(
				row[`f_rest_${channel * coefficients + i}`],
				(sh[i * 3 + channel] - 128) / 128,
			);
		}
	}
	assert.equal(table.hasColumn(`f_rest_${3 * coefficients}`), false);
}

for (const little of [false, true]) {
	const order = little ? "little" : "big";
	const header = [
		"ply",
		`format binary_${order}_endian 1.0`,
		"element face 1",
		"property list uchar int vertex_indices",
		"element vertex 1",
		...["x", "y", "z"].map((name) => `property float ${name}`),
		"property ushort red",
		"property uchar alpha",
		"end_header",
		"",
	];
	const body = Buffer.alloc(1 + 4 + 12 + 2 + 1);
	body[0] = 1;
	const view = new DataView(body.buffer, body.byteOffset, body.length);
	for (const [i, value] of [-7, 2, 13].entries())
		view.setFloat32(5 + i * 4, value, little);
	view.setUint16(17, 32768, little);
	body[19] = 64;
	const original = Buffer.concat([Buffer.from(header.join("\n")), body]);
	const snapshot = Buffer.from(original);
	const normalized = normalizeBinaryPly(original);
	assert.deepEqual(original, snapshot);
	assert.equal(normalizeBinaryPly(normalized), normalized);
	const row = (await readSogDataTable("points.ply", original)).getRow(0);
	assert.deepEqual([row.x, row.y, row.z], [-7, 2, 13]);
	assert.equal(row.rot_0, 1);
	assert.ok(Math.abs(Math.exp(row.scale_1) - 0.001) < 1e-7);
	assert.ok(
		Math.abs(row.f_dc_0 * 0.28209479177387814 + 0.5 - 32768 / 65535) < 1e-6,
	);
	assert.ok(Math.abs(1 / (1 + Math.exp(-row.opacity)) - 64 / 255) < 1e-6);
}
