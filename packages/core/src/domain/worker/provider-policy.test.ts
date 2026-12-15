import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_PROVIDER_POLICY,
  isProviderPolicy,
  modelNameSuffix,
  modelProviderId,
  modelSatisfiesProviderPolicy,
  parseProviderPolicy,
  selectPolicyCompliantModel,
} from "./provider-policy.js";

describe("provider policy", () => {
  it("defaults to opencode-go-only and parses the three settings values", () => {
    expect(DEFAULT_PROVIDER_POLICY).toBe("opencode-go-only");
    expect(parseProviderPolicy(undefined)).toBe("opencode-go-only");
    expect(parseProviderPolicy("opencode-go-only")).toBe("opencode-go-only");
    expect(parseProviderPolicy("zen-api-only")).toBe("zen-api-only");
    expect(parseProviderPolicy("both")).toBe("both");
    expect(isProviderPolicy("both")).toBe(true);
    expect(isProviderPolicy("nope")).toBe(false);
  });

  it("fails explicitly on invalid values instead of falling back", () => {
    expect(() => parseProviderPolicy("subscription")).toThrow(/invalid provider policy/);
    expect(() => parseProviderPolicy(null)).toThrow(/invalid provider policy/);
    expect(() => parseProviderPolicy(42)).toThrow(/opencode-go-only, zen-api-only, both/);
  });

  it("classifies generically by the provider segment of the model id", () => {
    expect(modelProviderId("opencode-go/shared-model")).toBe("opencode-go");
    expect(modelProviderId("some-provider/shared-model")).toBe("some-provider");
    expect(modelProviderId("no-slash")).toBeUndefined();
    expect(modelProviderId("/model")).toBeUndefined();
    expect(modelProviderId("provider/")).toBeUndefined();
    expect(modelProviderId(undefined)).toBeUndefined();
    expect(modelNameSuffix("opencode-go/shared-model")).toBe("shared-model");
    expect(modelNameSuffix("no-slash")).toBeUndefined();
  });

  it("applies each bucket without naming any model", () => {
    expect(modelSatisfiesProviderPolicy("opencode-go/m", "opencode-go-only")).toBe(true);
    expect(modelSatisfiesProviderPolicy("opencode/m", "opencode-go-only")).toBe(false);
    expect(modelSatisfiesProviderPolicy("direct-api/m", "opencode-go-only")).toBe(false);

    expect(modelSatisfiesProviderPolicy("opencode-go/m", "zen-api-only")).toBe(false);
    expect(modelSatisfiesProviderPolicy("opencode/m", "zen-api-only")).toBe(true);
    expect(modelSatisfiesProviderPolicy("direct-api/m", "zen-api-only")).toBe(true);

    expect(modelSatisfiesProviderPolicy("opencode-go/m", "both")).toBe(true);
    expect(modelSatisfiesProviderPolicy("unqualified", "both")).toBe(true);
    expect(modelSatisfiesProviderPolicy("unqualified", "opencode-go-only")).toBe(false);
    expect(modelSatisfiesProviderPolicy(undefined, "zen-api-only")).toBe(false);
  });

  it("selects a same-suffix compliant fallback before the first compliant model", () => {
    const advertised = ["opencode/shared", "opencode-go/other", "opencode-go/shared"];
    expect(selectPolicyCompliantModel("opencode/shared", advertised, "opencode-go-only")).toBe(
      "opencode-go/shared",
    );
    expect(selectPolicyCompliantModel("opencode/missing", advertised, "opencode-go-only")).toBe(
      "opencode-go/other",
    );
    expect(selectPolicyCompliantModel("opencode-go/shared", advertised, "zen-api-only")).toBe(
      "opencode/shared",
    );
    expect(selectPolicyCompliantModel(undefined, advertised, "opencode-go-only")).toBe(
      "opencode-go/other",
    );
    expect(selectPolicyCompliantModel("opencode/shared", advertised, "both")).toBe(
      "opencode/shared",
    );
    expect(
      selectPolicyCompliantModel("opencode/shared", ["opencode/shared"], "opencode-go-only"),
    ).toBe(undefined);
  });
});
