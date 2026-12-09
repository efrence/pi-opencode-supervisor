import { redactJsonValue } from "../../shared/json.js";

export function redactPayload(value: unknown): unknown {
  return redactJsonValue(value);
}
