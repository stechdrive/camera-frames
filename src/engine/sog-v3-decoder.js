import { utils } from "./spark-integration/spark-symbols.js";

const SH_C0 = 0.28209479177387814;

function positionLookup(min, max) {
	return Float32Array.from({ length: 65536 }, (_, i) => {
		const log = min + (max - min) * (i / 65535);
		return Math.sign(log) * Math.expm1(Math.abs(log));
	});
}

function checkCodebook(codebook) {
	if (codebook?.length !== 256 || !codebook.every(Number.isFinite)) {
		throw new Error("Invalid SOG v3 codebook.");
	}
	return codebook;
}

async function packGeometry(meta, readImage, splatEncoding) {
	const count = meta.count;
	const { rgba: lo } = await readImage(meta.means.files[0], count);
	const { rgba: hi } = await readImage(meta.means.files[1], count);
	const { rgba: rotations } = await readImage(meta.quats.files[0], count);
	const { rgba: scales } = await readImage(meta.scales.files[0], count);
	const { rgba: colors } = await readImage(meta.sh0.files[0], count);
	const [xs, ys, zs] = meta.means.mins.map((min, axis) =>
		positionLookup(min, meta.means.maxs[axis]),
	);
	const scale = checkCodebook(meta.scales.codebook).map(Math.exp);
	const rgb = checkCodebook(meta.sh0.codebook).map((dc) => 0.5 + SH_C0 * dc);
	const capacity = utils.getTextureSize(count).maxSplats;
	const packed = new Uint32Array(capacity * 4);
	for (let i = 0; i < count; i++) {
		const p = 4 * i;
		// SOG v3 stores the quaternion exponential map in RGB. Alpha is unused.
		const x = (rotations[p] - 128) / 127;
		const y = (rotations[p + 1] - 128) / 127;
		const z = (rotations[p + 2] - 128) / 127;
		const radius = Math.sqrt(x * x + y * y + z * z);
		const angle = (Math.PI / 2) * radius;
		const k = radius > 0 ? Math.sin(angle) / radius : 0;
		utils.setPackedSplat(
			packed,
			i,
			xs[lo[p] | (hi[p] << 8)],
			ys[lo[p + 1] | (hi[p + 1] << 8)],
			zs[lo[p + 2] | (hi[p + 2] << 8)],
			scale[scales[p]],
			scale[scales[p + 1]],
			scale[scales[p + 2]],
			x * k,
			y * k,
			z * k,
			Math.cos(angle),
			(colors[p + 3] / 204) ** 2,
			rgb[colors[p]],
			rgb[colors[p + 1]],
			rgb[colors[p + 2]],
			splatEncoding,
		);
	}
	return packed;
}

const shBands = [
	{ key: "sh1", coefficients: 3, words: 2, encode: utils.encodeSh1Rgb },
	{ key: "sh2", coefficients: 5, words: 4, encode: utils.encodeSh2Rgb },
	{ key: "sh3", coefficients: 7, words: 4, encode: utils.encodeSh3Rgb },
];

async function packSphericalHarmonics(
	meta,
	readImage,
	capacity,
	splatEncoding,
) {
	const sh = meta.shN;
	if (!sh) return {};
	const stride = (sh.bands + 1) ** 2 - 1;
	if (
		!Number.isInteger(sh.bands) ||
		sh.bands < 1 ||
		sh.bands > 4 ||
		!Number.isSafeInteger(sh.count) ||
		sh.count < 1 ||
		sh.count > 2 ** 24
	) {
		throw new Error("Invalid SOG v3 SH palette.");
	}
	const centroids = await readImage(sh.files[0], sh.count * stride);
	if (centroids.width !== 64 * stride)
		throw new Error("Invalid SOG v3 SH palette width.");
	const { rgba: labels } = await readImage(sh.files[1], meta.count);
	const codebook = sh.codebook;
	const extra = {};
	let firstCoefficient = 0;
	// Encode each palette entry once. Spark renders bands 1–3; a fourth
	// source band still contributes to the stride between entries.
	for (const { key, coefficients, words, encode } of shBands.slice(
		0,
		sh.bands,
	)) {
		const values = new Float32Array(coefficients * 3);
		const palette = new Uint32Array(sh.count * words);
		for (let entry = 0; entry < sh.count; entry++) {
			let p = (entry * stride + firstCoefficient) * 4;
			for (let j = 0; j < values.length; j += 3, p += 4) {
				values[j] = codebook[centroids.rgba[p]];
				values[j + 1] = codebook[centroids.rgba[p + 1]];
				values[j + 2] = codebook[centroids.rgba[p + 2]];
			}
			encode(palette, entry, values, splatEncoding);
		}
		const dest = new Uint32Array(capacity * words);
		for (let i = 0; i < meta.count; i++) {
			const p = i * 4;
			const label = labels[p] | (labels[p + 1] << 8) | (labels[p + 2] << 16);
			if (label >= sh.count)
				throw new Error("SOG v3 SH label exceeds palette size.");
			for (let w = 0; w < words; w++)
				dest[i * words + w] = palette[label * words + w];
		}
		extra[key] = dest;
		firstCoefficient += coefficients;
	}
	return extra;
}

export async function decodeSogV3({ meta, textures }, codec) {
	if (
		!Number.isSafeInteger(meta.count) ||
		meta.count < 0 ||
		![meta.means?.mins, meta.means?.maxs].every(
			(bounds) => bounds?.length === 3 && bounds.every(Number.isFinite),
		)
	)
		throw new Error("Invalid SOG v3 geometry metadata.");
	const readImage = async (name, minPixels) => {
		const texture = textures.get(name);
		if (!texture) throw new Error(`Missing SOG v3 texture: ${name}`);
		const bytes = await texture.arrayBuffer();
		const image = codec.decodeRGBA(new Uint8Array(bytes));
		if (image.width * image.height < minPixels)
			throw new Error(`SOG v3 texture too small: ${name}`);
		return image;
	};
	const splatEncoding = { lodOpacity: meta.opacity?.max > 1 };
	if (meta.shN) {
		const limit = Math.max(
			1,
			...checkCodebook(meta.shN.codebook).map(Math.abs),
		);
		Object.assign(splatEncoding, {
			sh1Max: limit,
			sh2Max: limit,
			sh3Max: limit,
		});
	}
	const packedArray = await packGeometry(meta, readImage, splatEncoding);
	const extra = await packSphericalHarmonics(
		meta,
		readImage,
		packedArray.length / 4,
		splatEncoding,
	);
	return { packedArray, extra, numSplats: meta.count, splatEncoding };
}
