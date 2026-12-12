// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
// Type declarations for scripts/bench-stats.mjs (plain .mjs tooling; this
// exists so tests importing it typecheck under `tsc --noEmit`).

export declare const CONTENTION_RATIO_THRESHOLD: number;

export interface SampleSummary {
  n: number;
  p50: number;
  p95: number;
  min: number | null;
  max: number | null;
  samples: number[];
}

export declare function percentile(sorted: number[], p: number): number;
export declare function median(values: number[]): number;
export declare function summarize(samples: number[]): SampleSummary;

export interface CalibrationBurst {
  wallMs: number;
  cpuMs: number;
  ratio: number;
}

export declare function calibrationBurst(iterations?: number): CalibrationBurst;
export declare function measureCalibration(bursts?: number): {
  ratio: number;
  bursts: CalibrationBurst[];
};

export interface SyncRoundsResult {
  p50: number;
  p95: number;
  min: number | null;
  max: number | null;
  samples: number[];
  cpuP50: number;
  cpuSamples: number[];
  roundWallP50s: number[];
  roundCpuP50s: number[];
  contentionRatio: number;
}

export declare function measureSyncRounds(
  fn: () => void,
  options?: { rounds?: number; perRound?: number; warmup?: number }
): SyncRoundsResult;

export interface SyncBenchmarkVerdict {
  pass: boolean;
  judgedMs: number;
  capMs: number;
  basis: string;
  contentionConfirmed: boolean;
  wallP50: number;
  cpuP50: number;
  contentionRatio: number;
  calibrationRatio: number;
}

export declare function judgeSyncBenchmark(input: {
  wallP50: number;
  cpuP50: number;
  contentionRatio: number;
  calibrationRatio: number;
  capMs: number;
}): SyncBenchmarkVerdict;

export interface RoundsVerdict {
  pass: boolean;
  judgedP50: number | null;
  capMs: number;
  basis: string;
  rounds: SampleSummary[];
  samples: number[];
}

export declare function judgeRounds(roundSamples: number[][], capMs: number): RoundsVerdict;

export declare const MIN_CALIBRATION_SCALE: number;

export interface ScaledLatencyVerdict {
  pass: boolean;
  judgedMs: number | null;
  capMs: number;
  basis: string;
  contentionConfirmed: boolean;
  wallJudgedP50: number | null;
  calibrationRatio: number;
  scale: number;
}

export declare function judgeScaledLatency(input: {
  wallJudgedP50: number | null;
  calibrationRatio: number;
  capMs: number;
}): ScaledLatencyVerdict;
