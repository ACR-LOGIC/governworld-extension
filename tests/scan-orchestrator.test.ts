import { describe, expect, it } from "vitest";
import type { Finding } from "../src/shared/types.js";
import { mergeFindings, stableFindingKey } from "../src/shared/scanOrchestrator.js";

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "initial",
    category: "possible_name",
    confidence: 0.8,
    source: "local-rules",
    preview: "C*** T*****",
    nodeId: "node-1",
    startOffset: 0,
    endOffset: 12,
    rects: [{ x: 1, y: 2, width: 30, height: 10 }],
    selected: false,
    provenance: {
      targetId: "page-1",
      pageId: "page-1",
      detectorId: "names",
      detectorVersion: "1",
    },
    ...overrides,
  };
}

describe("unified scan finding merge", () => {
  it("deduplicates identical detector spans without exposing matched values", () => {
    const base = finding();
    const duplicate = finding({ id: "second", preview: "C*** T*****", selected: true });
    expect(stableFindingKey(base)).toBe(stableFindingKey(duplicate));
    expect(mergeFindings([base], [duplicate])).toHaveLength(1);
  });

  it("preserves decisions and manual redactions during additive rescans", () => {
    const base = finding({ selected: false, userDecision: "deselect", manualRedaction: true });
    const addition = finding({ id: "new", selected: true, userDecision: "keep", manualRedaction: false });
    const [merged] = mergeFindings([base], [addition], { scanId: "scan-2" });
    expect(merged.id).toBe("initial");
    expect(merged.selected).toBe(false);
    expect(merged.userDecision).toBe("deselect");
    expect(merged.manualRedaction).toBe(true);
    expect(merged.provenance?.scanId).toBe("scan-2");
  });

  it("adds distinct spans and marks them as additive", () => {
    const added = finding({ id: "new", startOffset: 20, endOffset: 28 });
    const result = mergeFindings([finding()], [added], { scanId: "scan-2" });
    expect(result).toHaveLength(2);
    expect(result[1].additive).toBe(true);
    expect(result[1].provenance?.scanId).toBe("scan-2");
  });
});
