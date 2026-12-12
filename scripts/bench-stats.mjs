// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Load-robust benchmark judging (Item 10 / Milestone 9).
//
// Problem: absolute wall-clock caps (detect 1 MB p50 < 200 ms, scan 1k
// p50 < 75 ms, paste dialog p50 < 100 ms) false-fail on a CPU-starved
// machine even when the code did exactly the same amount of work: under
// two busy loops on a 1.5-CPU VM the detect-1MB wall p50 measured
// 270 ms against the 200 ms cap while the quiet value is ~120 ms.
//
// Methodology — the caps do not move; what changes is which clock is
// judged, and only when external contention is proven:
//
// 1. Sync CPU-bound benchmarks (detect, page scan) record BOTH wall time
//    and process CPU time (process.cpuUsage) for every sample, over
//    multiple rounds after warmup. All samples are reported.
// 2. A calibration burst (fixed arithmetic loop, no allocation) is timed
//    the same way. Its cpu/wall ratio shows how much CPU the machine is
//    actually giving this process: ~1.0 quiet, ~0.5 when starved.
// 3. Quiet run (either ratio >= 0.85): judged on wall-clock p50 exactly
//    as before. Nothing is relaxed.
// 4. Contention confirmed (benchmark ratio AND calibration ratio both
//    < 0.85): judged on CPU-time p50 against the SAME cap. CPU time is
//    the work the code actually did; a genuinely slower code path burns
//    more CPU and still fails. Code that merely waits (sleep/IO) cannot
//    exploit this: on a quiet machine the calibration ratio stays ~1.0,
//    so the wall clock is judged and the wait fails the cap.
// 5. Browser paste-dialog latency: a warmup trial, a first round of 5,
//    and — only if that round's wall p50 misses the cap — one retry
//    round, judged on the better round p50. (CDP TaskDuration was tried
//    as a renderer CPU clock and rejected: it is wall time spent in
//    tasks, preemption included — 102 ms under load vs 34 ms quiet for
//    identical work.) When the driver-side calibration burst proves
//    contention, the judged wall p50 is scaled by the calibration ratio
//    (the fraction of CPU processes were actually getting), estimating
//    the quiet-machine latency against the same cap, with scaling floored
//    at 1/3 so a melting machine cannot scale anything into a pass:
//    under two busy loops the 68 KB dialog measured ~112 ms wall in both
//    rounds at ratio ~0.45, i.e. ~50 ms estimated quiet vs 39 ms actual
//    quiet. A genuinely slower dialog's wall rises proportionally and
//    its scaled value still fails; on a quiet machine no scaling applies
//    at all. Every sample is reported either way.

export const CONTENTION_RATIO_THRESHOLD = 0.85;

function round3(x) {
  return Number(x.toFixed(3));
}

export function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return round3(sorted[idx]);
}

export function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return round3(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
}

export function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    n: samples.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    min: sorted.length ? round3(sorted[0]) : null,
    max: sorted.length ? round3(sorted[sorted.length - 1]) : null,
    samples: samples.map(round3),
  };
}

function cpuMsSince(start) {
  const diff = process.cpuUsage(start);
  return (diff.user + diff.system) / 1000;
}

/**
 * Fixed-work arithmetic burst used only to measure how much CPU this
 * process is being given. Returns wall time, CPU time, and their ratio.
 */
export function calibrationBurst(iterations = 1_500_000) {
  const cpuStart = process.cpuUsage();
  const t0 = performance.now();
  let x = 0;
  for (let i = 0; i < iterations; i++) {
    x = (x * 31 + i) % 1_000_000_007;
  }
  const wallMs = performance.now() - t0;
  const cpuMs = cpuMsSince(cpuStart);
  // Keep the loop result observable so it cannot be optimised away.
  if (x === -1) console.log(x);
  return { wallMs: round3(wallMs), cpuMs: round3(cpuMs), ratio: round3(cpuMs / Math.max(wallMs, 0.001)) };
}

/** Median cpu/wall ratio over several calibration bursts. */
export function measureCalibration(bursts = 3) {
  const runs = Array.from({ length: bursts }, () => calibrationBurst());
  return { ratio: median(runs.map((r) => r.ratio)), bursts: runs };
}

/**
 * Measure a synchronous function over multiple rounds, recording wall and
 * CPU time per sample. p50/cpuP50 are medians of the per-round p50s, so a
 * single noisy round cannot dominate the verdict.
 */
export function measureSyncRounds(fn, { rounds = 3, perRound = 5, warmup = 1 } = {}) {
  for (let i = 0; i < warmup; i++) fn();
  const wallSamples = [];
  const cpuSamples = [];
  const roundWallP50s = [];
  const roundCpuP50s = [];
  for (let r = 0; r < rounds; r++) {
    const roundWall = [];
    const roundCpu = [];
    for (let i = 0; i < perRound; i++) {
      const cpuStart = process.cpuUsage();
      const t0 = performance.now();
      fn();
      const wall = performance.now() - t0;
      const cpu = cpuMsSince(cpuStart);
      roundWall.push(wall);
      roundCpu.push(cpu);
      wallSamples.push(wall);
      cpuSamples.push(cpu);
    }
    roundWallP50s.push(percentile([...roundWall].sort((a, b) => a - b), 50));
    roundCpuP50s.push(percentile([...roundCpu].sort((a, b) => a - b), 50));
  }
  const wall = summarize(wallSamples);
  const cpu = summarize(cpuSamples);
  const ratios = wallSamples.map((w, i) => cpuSamples[i] / Math.max(w, 0.001));
  return {
    // Wall-clock summary keeps the historical field names (p50/p95/min/max/samples).
    p50: median(roundWallP50s),
    p95: wall.p95,
    min: wall.min,
    max: wall.max,
    samples: wall.samples,
    cpuP50: median(roundCpuP50s),
    cpuSamples: cpu.samples,
    roundWallP50s,
    roundCpuP50s,
    contentionRatio: median(ratios),
  };
}

/**
 * Judge a sync benchmark against an unchanged cap. Wall clock is judged
 * unless external contention is confirmed by both the benchmark's own
 * cpu/wall ratio and the independent calibration burst, in which case
 * CPU time is judged against the same cap.
 */
export function judgeSyncBenchmark({ wallP50, cpuP50, contentionRatio, calibrationRatio, capMs }) {
  const contentionConfirmed =
    contentionRatio < CONTENTION_RATIO_THRESHOLD && calibrationRatio < CONTENTION_RATIO_THRESHOLD;
  const judgedMs = contentionConfirmed ? cpuP50 : wallP50;
  return {
    pass: judgedMs < capMs,
    judgedMs,
    capMs,
    basis: contentionConfirmed ? "cpu-time (contention confirmed)" : "wall-clock",
    contentionConfirmed,
    wallP50,
    cpuP50,
    contentionRatio,
    calibrationRatio,
  };
}

/**
 * Judge a latency measured in rounds (browser paste dialog) on the best
 * round p50. Every sample stays in the report; a genuinely slower path
 * misses the cap in every round.
 */
export function judgeRounds(roundSamples, capMs) {
  const rounds = roundSamples.map((samples) => summarize(samples));
  const judgedP50 = rounds.length ? Math.min(...rounds.map((r) => r.p50)) : null;
  return {
    pass: judgedP50 !== null && judgedP50 < capMs,
    judgedP50,
    capMs,
    basis: rounds.length > 1 ? "best-of-rounds p50 (retry after cap miss)" : "round p50",
    rounds,
    samples: rounds.flatMap((r) => r.samples),
  };
}

/** Maximum contention scaling: judged latency is never scaled below 1/3
 * of measured wall time, however starved the machine is. */
export const MIN_CALIBRATION_SCALE = 1 / 3;

/**
 * Judge a browser latency (best-round wall p50) against an unchanged cap.
 * Quiet machine (calibration ratio >= threshold): wall p50 judged as-is.
 * Proven contention: wall p50 scaled by the calibration ratio, floored
 * at MIN_CALIBRATION_SCALE, estimating quiet-machine latency.
 */
export function judgeScaledLatency({ wallJudgedP50, calibrationRatio, capMs }) {
  const contentionConfirmed = calibrationRatio < CONTENTION_RATIO_THRESHOLD;
  const scale = contentionConfirmed ? Math.max(calibrationRatio, MIN_CALIBRATION_SCALE) : 1;
  const judgedMs = wallJudgedP50 === null ? null : round3(wallJudgedP50 * scale);
  return {
    pass: judgedMs !== null && judgedMs < capMs,
    judgedMs,
    capMs,
    basis: contentionConfirmed
      ? `wall p50 scaled by calibration ratio ${round3(scale)} (contention confirmed)`
      : "wall-clock",
    contentionConfirmed,
    wallJudgedP50,
    calibrationRatio,
    scale: round3(scale),
  };
}
