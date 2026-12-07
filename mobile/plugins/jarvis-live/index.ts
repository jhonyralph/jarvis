import { registerPlugin } from "@capacitor/core";
import type { JarvisLivePlugin } from "./definitions";

export const JarvisLive = registerPlugin<JarvisLivePlugin>("JarvisLive", {
  web: () => import("./web").then((module) => new module.JarvisLiveWeb()),
});

export * from "./definitions";
