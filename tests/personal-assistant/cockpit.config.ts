import base from "./playwright.config";
import { resolve } from "node:path";

export default {
  ...base,
  testMatch: "cockpit.spec.ts",
  outputDir: resolve(__dirname, "artifacts/cockpit"),
};
