import {
	PIXELFORMAT_BGRA8,
	Texture,
	WebgpuGraphicsDevice,
	splatTransform,
	webpWasmUrl,
} from "./sog-compress-runtime.js";
import { readSogDataTable } from "./sog-data-table.js";

let cachedGpuDevice = null;
let cachedBackbuffer = null;

async function createGpuDevice() {
	if (cachedGpuDevice) {
		return cachedGpuDevice;
	}
	if (!globalThis.navigator?.gpu) {
		throw new Error("WebGPU is not available in this worker.");
	}

	splatTransform.WebPCodec.wasmUrl ??= webpWasmUrl;
	const canvas = new OffscreenCanvas(1024, 512);
	const graphicsDevice = new WebgpuGraphicsDevice(canvas, {
		antialias: false,
		depth: false,
		stencil: false,
		powerPreference: "high-performance",
	});
	await graphicsDevice.createDevice();

	cachedBackbuffer = new Texture(graphicsDevice, {
		width: 1024,
		height: 512,
		name: "CameraFramesSogWorkerBackbuffer",
		mipmaps: false,
		format: PIXELFORMAT_BGRA8,
	});
	graphicsDevice.externalBackbuffer = cachedBackbuffer;
	cachedGpuDevice = graphicsDevice;
	return graphicsDevice;
}

async function writeSogBundle({
	outputFileName,
	filteredDataTable,
	sogIterations,
	createDevice,
}) {
	const outputFileSystem = new splatTransform.MemoryFileSystem();
	splatTransform.WebPCodec.wasmUrl ??= webpWasmUrl;
	await splatTransform.writeSog(
		{
			filename: outputFileName,
			dataTable: filteredDataTable,
			bundle: true,
			iterations: sogIterations,
			createDevice,
		},
		outputFileSystem,
	);
	return outputFileSystem.results.get(outputFileName) ?? null;
}

function createProgressRenderer(token) {
	let lastName = "";
	let lastPercent = -1;
	return {
		handle(event) {
			if (
				event.kind === "message" &&
				(event.level === "warn" || event.level === "error")
			) {
				console[event.level](event.text);
				return;
			}
			if (event.kind !== "scopeStart" && !event.kind.startsWith("bar")) return;
			const percent =
				event.total > 0 && Number.isFinite(event.current)
					? Math.round((100 * event.current) / event.total)
					: 0;
			if (event.name === lastName && percent === lastPercent) return;
			lastName = event.name;
			lastPercent = percent;
			postWorkerProgress(token, event.name, percent);
		},
	};
}

function postWorkerProgress(token, text, progress = 0) {
	globalThis.postMessage({
		type: "progress",
		token,
		text,
		progress,
	});
}

async function compressToSog({
	token,
	outputFileName,
	inputBytes,
	inputFileName,
	sogMaxShBands,
	sogIterations,
}) {
	if (!globalThis.navigator?.gpu) {
		throw new Error(
			"SOG compression requires WebGPU in this browser. Save again with SOG compression disabled.",
		);
	}

	splatTransform.logger.setRenderer(createProgressRenderer(token));
	postWorkerProgress(token, "Reading splat source…", 0);
	const filteredDataTable = await readSogDataTable(
		inputFileName,
		inputBytes,
		sogMaxShBands,
	);
	postWorkerProgress(token, "WebGPU detected. Preparing GPU compression…", 0);
	const outputBytes = await writeSogBundle({
		outputFileName,
		filteredDataTable,
		sogIterations,
		createDevice: createGpuDevice,
	});

	if (!outputBytes) {
		throw new Error(`Failed to write "${outputFileName}" as SOG.`);
	}

	globalThis.postMessage({ type: "done", token, data: outputBytes }, [
		outputBytes.buffer,
	]);
}

globalThis.addEventListener("message", async (event) => {
	const message = event.data;
	if (message?.type !== "compress") {
		return;
	}

	try {
		await compressToSog({
			token: message.token,
			outputFileName: String(message.outputFileName ?? "output.sog"),
			inputBytes: message.inputBytes,
			inputFileName: message.inputFileName,
			sogMaxShBands: message.sogMaxShBands,
			sogIterations: Number(message.sogIterations ?? 10),
		});
	} catch (error) {
		globalThis.postMessage({
			type: "error",
			token: message?.token ?? 0,
			error: String(
				error?.stack ?? error?.message ?? error ?? "Worker failed.",
			),
		});
	}
});

globalThis.postMessage({ type: "ready" });
