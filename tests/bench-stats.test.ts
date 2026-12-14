// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Item 10: load-robust benchmark judging. The caps never move; these tests
// pin that (a) quiet runs judge the wall clock, (b) proven external CPU
// contention judges CPU time against the same cap, and (c) a genuinely
// slower code path still fails — including under contention.
import { describe, expect, it } from "vitest";
import {
  judgeRounds,
  judgeScaledLatency,
  judgeSyncBenchmark,
  measureCalibration,
  measureSyncRounds,
  summarize,
} from "../scripts/bench-stats.mjs";

describe("judgeSyncBenchmark", () => {
  it("quiet run: wall-clock p50 judged against the unchanged cap", () => {
    const v = judgeSyncBenchmark({ wallP50: 270, cpuP50: 120, contentionRatio: 0.99, calibrationRatio: 1.0, capMs: 200 });
    expect(v.basis).toBe("wall-clock");
    expect(v.judgedMs).toBe(270);
    expect(v.pass).toBe(false);
  });

  it("waiting code cannot exploit the CPU clock: calibration stays ~1 on a quiet machine", () => {
    // Wall inflated by internal waiting, CPU low, but the independent
    // calibration burst got its full CPU share -> wall clock judged.
    const v = judgeSyncBenchmark({ wallP50: 400, cpuP50: 30, contentionRatio: 0.08, calibrationRatio: 0.98, capMs: 200 });
    expect(v.contentionConfirmed).toBe(false);
    expect(v.pass).toBe(false);
  });

  it("proven contention: same work judged on CPU time against the same cap", () => {
    const v = judgeSyncBenchmark({ wallP50: 270, cpuP50: 120, contentionRatio: 0.5, calibrationRatio: 0.5, capMs: 200 });
    expect(v.basis).toContain("cpu-time");
    expect(v.judgedMs).toBe(120);
    expect(v.pass).toBe(true);
  });

  it("proven contention: genuinely slower work still fails on CPU time", () => {
    const v = judgeSyncBenchmark({ wallP50: 510, cpuP50: 252, contentionRatio: 0.49, calibrationRatio: 0.5, capMs: 200 });
    expect(v.judgedMs).toBe(252);
    expect(v.pass).toBe(false);
  });
});

describe("measureSyncRounds + slowed fixture", () => {
  // Fixed CPU work (not a wall-clock busy wait, which would burn extra CPU
  // under load and confound the fixture).
  const work = (iterations: number) => () => {
    let x = 0;
    for (let i = 0; i < iterations; i++) x = (x * 31 + i) % 1_000_000_007;
    if (x === -1) console.log(x);
  };

  it("records wall and CPU samples across rounds", () => {
    const r = measureSyncRounds(work(4_000_000), { rounds: 2, perRound: 3 });
    expect(r.samples).toHaveLength(6);
    expect(r.cpuSamples).toHaveLength(6);
    expect(r.roundWallP50s).toHaveLength(2);
    expect(r.p50).toBeGreaterThan(0);
    expect(r.cpuP50).toBeGreaterThan(0);
  });

  it("deliberately slowed fixture still fails the cap it would pass at normal speed", () => {
    const calibration = measureCalibration();
    const normal = measureSyncRounds(work(600_000), { rounds: 2, perRound: 3 });
    // Cap set from the normal fixture's own CPU cost with headroom, so the
    // test is machine-independent; the slowed fixture does 4x the work.
    const capMs = Math.max(normal.cpuP50 * 2, normal.p50 * 2);
    const slowed = measureSyncRounds(work(2_400_000), { rounds: 2, perRound: 3 });
    const verdict = judgeSyncBenchmark({
      wallP50: slowed.p50,
      cpuP50: slowed.cpuP50,
      contentionRatio: slowed.contentionRatio,
      calibrationRatio: calibration.ratio,
      capMs,
    });
    expect(slowed.cpuP50).toBeGreaterThan(capMs);
    expect(verdict.pass).toBe(false);
  });
});

describe("judgeRounds (browser paste latency)", () => {
  it("judges best round p50 and retains every sample", () => {
    const v = judgeRounds([[130, 140, 125, 150, 135], [90, 95, 88, 92, 99]], 100);
    expect(v.judgedP50).toBe(92);
    expect(v.pass).toBe(true);
    expect(v.samples).toHaveLength(10);
  });

  it("genuinely slower dialog misses in both rounds and fails", () => {
    const v = judgeRounds([[130, 140, 125, 150, 135], [120, 118, 125, 130, 122]], 100);
    expect(v.pass).toBe(false);
  });

  it("summarize keeps historical fields", () => {
    const s = summarize([30, 10, 20]);
    expect(s).toMatchObject({ n: 3, p50: 20, min: 10, max: 30 });
  });
});

describe("judgeScaledLatency (browser paste under contention)", () => {
  it("quiet machine: no scaling, wall p50 judged as-is", () => {
    const v = judgeScaledLatency({ wallJudgedP50: 112, calibrationRatio: 1.0, capMs: 100 });
    expect(v.judgedMs).toBe(112);
    expect(v.pass).toBe(false);
  });

  it("proven contention: wall scaled by calibration ratio against same cap", () => {
    const v = judgeScaledLatency({ wallJudgedP50: 112, calibrationRatio: 0.45, capMs: 100 });
    expect(v.judgedMs).toBeCloseTo(50.4, 1);
    expect(v.pass).toBe(true);
  });

  it("genuinely slower dialog still fails under contention", () => {
    const v = judgeScaledLatency({ wallJudgedP50: 300, calibrationRatio: 0.45, capMs: 100 });
    expect(v.pass).toBe(false);
  });

  it("scaling is floored at 1/3 on a melting machine", () => {
    const v = judgeScaledLatency({ wallJudgedP50: 112, calibrationRatio: 0.05, capMs: 100 });
    expect(v.scale).toBeCloseTo(1 / 3, 3);
    expect(v.judgedMs).toBeCloseTo(37.3, 1);
    const worse = judgeScaledLatency({ wallJudgedP50: 400, calibrationRatio: 0.05, capMs: 100 });
    expect(worse.pass).toBe(false);
  });
});
