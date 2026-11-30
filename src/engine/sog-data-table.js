import {
	Column,
	getSHBands,
	MemoryReadFileSystem,
	processDataTable,
	readPly,
	readSpz,
} from "@playcanvas/splat-transform";
import { normalizeBinaryPly } from "./ply-byte-order.js";

// Spark displays SPZ in its native RUB coordinates. PlayCanvas decodes SPZ
// to RDF. Undo that basis change for positions, rotations and real SH before
// writing the SOG that Spark will display in the same asset transform.
function restoreSparkSpzCoordinates(table) {
	const names = ["y", "z", "rot_2", "rot_3"];
	const coefficients = (getSHBands(table) + 1) ** 2 - 1;
	for (let channel = 0; channel < 3; channel++) {
		for (const index of [0, 1, 3, 6, 8, 10, 11, 13]) {
			if (index < coefficients)
				names.push(`f_rest_${channel * coefficients + index}`);
		}
	}
	for (const name of names) {
		const values = table.getColumnByName(name).data;
		for (let i = 0; i < values.length; i++) values[i] = -values[i];
	}
}

const channelDivisors = {
	int8: 127,
	uint8: 255,
	int16: 32767,
	uint16: 65535,
	int32: 2147483647,
	uint32: 4294967295,
};

function completePointCloudColumns(table) {
	for (const [names, defaults] of [
		[
			["scale_0", "scale_1", "scale_2"],
			[Math.log(0.001), Math.log(0.001), Math.log(0.001)],
		],
		[
			["rot_0", "rot_1", "rot_2", "rot_3"],
			[1, 0, 0, 0],
		],
	]) {
		if (names.every((name) => table.hasColumn(name))) continue;
		for (const [i, name] of names.entries()) {
			table.removeColumn(name);
			table.addColumn(
				new Column(name, new Float32Array(table.numRows).fill(defaults[i])),
			);
		}
	}
	for (const [i, channel] of ["red", "green", "blue", "alpha"].entries()) {
		const name = i === 3 ? "opacity" : `f_dc_${i}`;
		if (table.hasColumn(name)) continue;
		const source = table.getColumnByName(channel);
		const divisor = channelDivisors[source?.dataType] ?? 1;
		const values = new Float32Array(table.numRows);
		for (let row = 0; row < values.length; row++) {
			const value = source ? source.data[row] / divisor : 1;
			values[row] =
				i === 3
					? Math.log(value / (1 - value))
					: (value - 0.5) / 0.28209479177387814;
		}
		table.addColumn(new Column(name, values));
	}
}

// Decode and limit SH bands in the compression worker so full-resolution
// floating-point columns never have to cross the main-thread boundary.
export async function readSogDataTable(fileName, inputBytes, maxShBands = 2) {
	const extension = fileName.split(".").pop().toLowerCase();
	if (extension !== "ply" && extension !== "spz") {
		throw new Error(`Unsupported SOG compression input: ${fileName}`);
	}
	const fs = new MemoryReadFileSystem();
	fs.set(
		fileName,
		extension === "ply" ? normalizeBinaryPly(inputBytes) : inputBytes,
	);
	const source = await fs.createSource(fileName);
	try {
		const table = await (extension === "ply"
			? readPly(source)
			: readSpz(source));
		const bands = Number.isFinite(maxShBands)
			? Math.max(0, Math.min(3, Math.trunc(maxShBands)))
			: 2;
		const filtered = await processDataTable(table, [
			{ kind: "filterBands", value: bands },
		]);
		if (extension === "spz") restoreSparkSpzCoordinates(filtered);
		else completePointCloudColumns(filtered);
		return filtered;
	} finally {
		source.close();
	}
}
