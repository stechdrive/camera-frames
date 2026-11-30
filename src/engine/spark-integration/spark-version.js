import packageJson from "../../../package.json" with { type: "json" };

export const SPARK_VERSION = packageJson.dependencies["@sparkjsdev/spark"];
