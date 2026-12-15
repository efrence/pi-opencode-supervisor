import { describe, expect, it } from "vite-plus/test";
import { providerPolicyFromSettings } from "./environment.js";

describe("opencodeSupervisor.providerPolicy Pi setting", () => {
  it("defaults to opencode-go-only when the setting is absent", () => {
    expect(providerPolicyFromSettings({})).toBe("opencode-go-only");
    expect(providerPolicyFromSettings(undefined)).toBe("opencode-go-only");
    expect(providerPolicyFromSettings({ opencodeSupervisor: {} })).toBe("opencode-go-only");
  });

  it("accepts the three documented values", () => {
    expect(
      providerPolicyFromSettings({ opencodeSupervisor: { providerPolicy: "opencode-go-only" } }),
    ).toBe("opencode-go-only");
    expect(
      providerPolicyFromSettings({ opencodeSupervisor: { providerPolicy: "zen-api-only" } }),
    ).toBe("zen-api-only");
    expect(providerPolicyFromSettings({ opencodeSupervisor: { providerPolicy: "both" } })).toBe(
      "both",
    );
  });

  it("fails explicitly on invalid values", () => {
    expect(() =>
      providerPolicyFromSettings({ opencodeSupervisor: { providerPolicy: "go" } }),
    ).toThrow(/opencodeSupervisor\.providerPolicy/);
  });
});
