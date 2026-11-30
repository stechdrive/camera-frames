const scalarWidths = {
	char: 1,
	uchar: 1,
	int8: 1,
	uint8: 1,
	short: 2,
	ushort: 2,
	int16: 2,
	uint16: 2,
	int: 4,
	uint: 4,
	int32: 4,
	uint32: 4,
	float: 4,
	float32: 4,
	double: 8,
	float64: 8,
};
const listCounts = {
	char: "getInt8",
	int8: "getInt8",
	uchar: "getUint8",
	uint8: "getUint8",
	short: "getInt16",
	int16: "getInt16",
	ushort: "getUint16",
	uint16: "getUint16",
	int: "getInt32",
	int32: "getInt32",
	uint: "getUint32",
	uint32: "getUint32",
};

// Both current readers expect little-endian scalar splat properties. Older
// projects can also contain big-endian PLY or unrelated list data (e.g. faces).
export function normalizeBinaryPly(input) {
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	if (bytes[0] !== 0x70 || bytes[1] !== 0x6c || bytes[2] !== 0x79)
		throw new Error("Invalid PLY signature.");
	const decoder = new TextDecoder();
	const lines = [];
	let offset = 0;
	while (offset < bytes.length) {
		const end = bytes.indexOf(10, offset);
		if (end < 0) throw new Error("Missing PLY header terminator.");
		const line = decoder.decode(bytes.subarray(offset, end));
		lines.push(line);
		offset = end + 1;
		if (line.trim() === "end_header") break;
	}
	if (lines.at(-1)?.trim() !== "end_header")
		throw new Error("Missing PLY header terminator.");
	const header = lines.join("\n");
	const little = /^format\s+binary_little_endian\s/m.test(header);
	if (!little && !/^format\s+binary_big_endian\s/m.test(header))
		throw new Error("Expected a binary PLY.");
	if (little && !header.includes("\r") && !/^property\s+list\s/m.test(header))
		return bytes;

	const elements = [];
	const outputLines = ["ply", "format binary_little_endian 1.0"];
	let element;
	for (const line of lines) {
		const [keyword, type, next, itemType] = line.trim().split(/\s+/);
		if (keyword === "element") {
			const count = Number(next);
			if (!Number.isSafeInteger(count) || count < 0)
				throw new Error("Invalid PLY element count.");
			element = {
				count,
				keep: ["vertex", "chunk", "sh"].includes(type),
				properties: [],
			};
			elements.push(element);
			if (element.keep) outputLines.push(line.trim());
		} else if (keyword === "property") {
			const list = type === "list";
			const size = scalarWidths[list ? itemType : type];
			if (
				!element ||
				!Number.isInteger(size) ||
				(list && !Object.hasOwn(listCounts, next))
			)
				throw new Error("Invalid PLY property.");
			element.properties.push({ size, countType: list ? next : null });
			if (element.keep && !list) outputLines.push(line.trim());
		} else if (keyword === "comment") {
			outputLines.push(line.trim());
		}
	}
	const prefix = new TextEncoder().encode(
		`${outputLines.join("\n")}\nend_header\n`,
	);
	const output = new Uint8Array(prefix.length + bytes.length - offset);
	output.set(prefix);
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let dest = prefix.length;
	for (const { count, keep, properties } of elements) {
		if (!properties.length) continue;
		for (let row = 0; row < count; row++) {
			for (const { size, countType } of properties) {
				if (countType) {
					const length = view[listCounts[countType]](offset, little);
					if (length < 0) throw new Error("Invalid PLY list length.");
					offset += scalarWidths[countType] + length * size;
				} else {
					if (keep) {
						for (let i = 0; i < size; i++) {
							output[dest++] = bytes[offset + (little ? i : size - 1 - i)];
						}
					}
					offset += size;
				}
				if (offset > bytes.length) throw new Error("Truncated PLY element.");
			}
		}
	}
	return output.subarray(0, dest);
}
