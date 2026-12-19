import { defineConfig } from "tsdown";
import pkg from "./package.json" with { type: "json" };

const PLUGIN_NAME = "LLMAutoTranslate";

const META_BANNER = [
  "/**",
  ` * @name ${PLUGIN_NAME}`,
  " * @author Indexyz",
  " * @description Automatically translate Discord messages using LLMs (OpenAI Chat, OpenAI Responses, Anthropic) with multi-provider, custom prompts, batching, and local caching.",
  ` * @version ${pkg.version}`,
  " * @source https://github.com/Indexyz/BetterDiscordPlugins",
  " */",
].join("\n");

export default defineConfig({
  entry: {
    [PLUGIN_NAME]: "src/index.ts",
  },
  outDir: "dist",
  clean: true,
  format: "cjs",
  target: "es2022",
  dts: false,
  minify: false,
  inputOptions: {
    platform: "browser",
  },
  outputOptions: {
    entryFileNames: "[name].plugin.js",
    exports: "default",
    banner: META_BANNER,
  },
});
