import "./sog-compress.worker-shims.js";
import { WebPCodec } from "@playcanvas/splat-transform";
import webpWasmUrl from "@playcanvas/splat-transform/lib/webp.wasm?url";
import { decodeSogV3 } from "./sog-v3-decoder.js";

self.onmessage = async ({ data }) => {
	try {
		WebPCodec.wasmUrl = webpWasmUrl;
		const result = await decodeSogV3(data, await WebPCodec.create());
		self.postMessage({ result }, [
			result.packedArray.buffer,
			...Object.values(result.extra).map((array) => array.buffer),
		]);
	} catch (error) {
		self.postMessage({ error: String(error?.message ?? error) });
	}
};
