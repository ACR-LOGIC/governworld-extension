// Copyright (c) 2026 Andres Chavez Ramirez. All rights reserved.
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/**/*.e2e.spec.ts", "node_modules", "dist"],
    // Per-file environment, not a global `environment` setting.
    //
    // Most of this suite is deliberately Node: the service worker, validators
    // and message contract have no business touching a DOM, and `tests/paste-guard`
    // builds its own element mocks that jsdom's read-only `parentNode` rejects.
    // The files that do need a DOM opt in per file with a
    // `// @vitest-environment` directive, which is why the environment is
    // configured here per test rather than switched on for everything.
    //
    // `happy-dom` boots far faster than jsdom and is what the other DOM suites
    // here already use; jsdom is used only where a test needs jsdom's specific
    // behaviour (see tests/page-inventory.test.ts for why).
    pool: "forks",
    // Two workers, measured 2026-12-11 on a 1.5-shared-CPU VM (which reports
    // 4 CPUs, so parallelism detection cannot see the real budget): with 4
    // workers the suite took 118.8s and the CPU-heaviest test (10,000-node
    // windowed scan) took 26.9s of its 45s timeout under contention, after
    // timing out at 52.8s before the duplicate-geometry fix; with 2 workers
    // the suite took 117.7s (no slower — the extra workers only timesliced
    // the same CPU) and that test took 12.7s. Oversubscription also starves
    // wall-clock budgets inside the product (e.g. the 50ms pattern-test
    // budget) and jsdom worker boot, which previously risked Vitest's 60s
    // "Timeout waiting for worker to respond". Fewer, fatter time slices
    // keep per-test wall time close to isolated time on loaded machines.
    maxWorkers: 2,
    forks: {
      maxForks: 2,
    },
    testTimeout: 20000,
  },
});
