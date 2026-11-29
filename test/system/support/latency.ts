import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

export const DEFAULT_LATENCY_BUDGET_MS = 5_000;

export const DEFAULT_LATENCY_RESULTS_PATH = resolve(
  __dirname,
  '../../../test-results/latency-jira-sync.json',
);

export interface LatencyStats {
  count: number;
  min: number;
  median: number;
  avg: number;
  max: number;
}

export interface LatencyReport {
  generatedAt: string;
  labels: Record<string, LatencyStats>;
  /** Raw samples per label, so spec files of one run can add to each other's. */
  samples: Record<string, number[]>;
}

export interface LatencyRecorderOptions {
  resultsPath?: string;
  now?: () => number;
}

export function summarizeLatencies(samples: readonly number[]): LatencyStats {
  if (samples.length === 0) {
    throw new Error('Cannot summarize an empty latency sample set');
  }

  samples.forEach(assertValidSample);
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const total = sorted.reduce((sum, sample) => sum + sample, 0);

  return {
    count: sorted.length,
    min: sorted[0],
    median,
    avg: total / sorted.length,
    max: sorted[sorted.length - 1],
  };
}

export class LatencyRecorder {
  private readonly samples = new Map<string, number[]>();
  private readonly resultsPath: string;
  private readonly now: () => number;
  private baseline: Record<string, number[]> | undefined;

  constructor(options: LatencyRecorderOptions = {}) {
    this.resultsPath = options.resultsPath ?? DEFAULT_LATENCY_RESULTS_PATH;
    this.now = options.now ?? (() => performance.now());
  }

  record(label: string, ms: number): void {
    assertValidLabel(label);
    assertValidSample(ms);

    const samples = this.samples.get(label);
    if (samples === undefined) {
      this.samples.set(label, [ms]);
    } else {
      samples.push(ms);
    }

    this.flush();
  }

  async measure<T>(label: string, fn: () => Promise<T>): Promise<T> {
    assertValidLabel(label);

    const start = this.now();
    try {
      return await fn();
    } finally {
      this.record(label, this.now() - start);
    }
  }

  stats(label: string): LatencyStats | undefined {
    const samples = this.samples.get(label);
    return samples === undefined ? undefined : summarizeLatencies(samples);
  }

  report(): LatencyReport {
    const labels: Record<string, LatencyStats> = {};
    for (const [label, samples] of this.samples) {
      labels[label] = summarizeLatencies(samples);
    }
    return { generatedAt: new Date().toISOString(), labels, samples: this.samplesByLabel() };
  }

  assertWithinBudget(label: string, budgetMs: number = DEFAULT_LATENCY_BUDGET_MS): LatencyStats {
    if (!Number.isFinite(budgetMs) || budgetMs < 0) {
      throw new Error(`Invalid latency budget: ${budgetMs}`);
    }

    const stats = this.stats(label);
    if (stats === undefined) {
      throw new Error(`No latency samples recorded for "${label}"`);
    }

    if (stats.max > budgetMs) {
      throw new Error(
        `Latency budget exceeded for "${label}": max ${stats.max.toFixed(2)} ms > ${budgetMs} ms (count=${stats.count}, avg=${stats.avg.toFixed(2)} ms)`,
      );
    }

    return stats;
  }

  /**
   * Writes this recorder's samples on top of what earlier spec files of the same run wrote.
   * The file is removed once per run by the Jest global setup, so runs never mix.
   */
  flush(): void {
    mkdirSync(dirname(this.resultsPath), { recursive: true });
    this.baseline ??= this.readExisting();
    const all: Record<string, number[]> = {};
    for (const [label, samples] of Object.entries(this.baseline)) {
      all[label] = [...samples];
    }
    for (const [label, samples] of this.samples) {
      all[label] = [...(all[label] ?? []), ...samples];
    }
    const labels: Record<string, LatencyStats> = {};
    for (const [label, samples] of Object.entries(all)) {
      labels[label] = summarizeLatencies(samples);
    }
    const report: LatencyReport = { generatedAt: new Date().toISOString(), labels, samples: all };
    writeFileSync(
      this.resultsPath,
      `${JSON.stringify(report, null, 2)}
`,
      'utf8',
    );
  }

  reset(): void {
    this.samples.clear();
  }

  private samplesByLabel(): Record<string, number[]> {
    return Object.fromEntries([...this.samples].map(([label, samples]) => [label, [...samples]]));
  }

  private readExisting(): Record<string, number[]> {
    if (!existsSync(this.resultsPath)) {
      return {};
    }
    try {
      const parsed = JSON.parse(readFileSync(this.resultsPath, 'utf8')) as Partial<LatencyReport>;
      return parsed.samples ?? {};
    } catch {
      return {};
    }
  }
}

const defaultRecorder = new LatencyRecorder();

export function measure<T>(label: string, fn: () => Promise<T>): Promise<T> {
  return defaultRecorder.measure(label, fn);
}

export function record(label: string, ms: number): void {
  defaultRecorder.record(label, ms);
}

export function assertWithinBudget(
  label: string,
  budgetMs: number = DEFAULT_LATENCY_BUDGET_MS,
): LatencyStats {
  return defaultRecorder.assertWithinBudget(label, budgetMs);
}

function assertValidLabel(label: string): void {
  if (label.trim().length === 0) {
    throw new Error('Latency label must not be empty');
  }
}

function assertValidSample(ms: number): void {
  if (!Number.isFinite(ms) || ms < 0) {
    throw new Error(`Invalid latency sample: ${ms}`);
  }
}
