import { RuntimeRegistry } from "../../domain/runtime/types.js";
import { OpenCodeRuntime } from "./opencode-runtime.js";

export * from "./opencode-runtime.js";

export function createDefaultRuntimeRegistry(): RuntimeRegistry {
  return new RuntimeRegistry([new OpenCodeRuntime()], "opencode");
}
