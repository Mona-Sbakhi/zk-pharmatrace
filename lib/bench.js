import { createHash } from 'crypto';
// Shared benchmark protocol helpers for the revised measurement campaign.
//
// Every harness:
//   * uses a seeded PRNG (mulberry32) for record sampling and trial order;
//   * writes one JSON line per trial (order index, wall-clock start, config,
//     dataset, record index, phase timings, RSS) so that the exact executed
//     schedule can be audited and re-analysed;
//   * records the execution environment once per session.

import fs from 'fs';
import os from 'os';
import path from 'path';
import { execSync } from 'child_process';
import { createRequire } from 'module';

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffleInPlace(arr, rand) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// Sample k distinct indices from [0, n) without replacement.
export function sampleIndices(n, k, rand) {
  const idx = Array.from({ length: n }, (_, i) => i);
  shuffleInPlace(idx, rand);
  return idx.slice(0, Math.min(k, n));
}

function tryExec(cmd) {
  try {
    return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

export function captureEnvironment(extra = {}) {
  const require = createRequire(import.meta.url);
  let o1jsVersion = null;
  try {
    o1jsVersion = require('o1js/package.json').version;
  } catch {
    o1jsVersion = JSON.parse(fs.readFileSync('node_modules/o1js/package.json', 'utf8')).version;
  }
  return {
    captured_at: new Date().toISOString(),
    hostname_hash: createHash('sha256').update(os.hostname()).digest('hex').slice(0, 8), // one-way; identifies the machine without revealing its name
    platform: os.platform(),
    os_release: os.release(),
    os_product: tryExec('sw_vers -productVersion'),
    arch: os.arch(),
    cpu_model: os.cpus()[0]?.model,
    logical_cpus: os.cpus().length,
    available_parallelism: os.availableParallelism?.(),
    total_mem_gb: +(os.totalmem() / 2 ** 30).toFixed(1),
    hw_model: tryExec('sysctl -n hw.model'),
    perf_levels: tryExec('sysctl -n hw.perflevel0.logicalcpu hw.perflevel1.logicalcpu')?.split('\n'),
    power_source: tryExec('pmset -g batt | head -1'),
    thermal: tryExec('pmset -g therm'),
    node_version: process.version,
    o1js_version: o1jsVersion,
    uv_threadpool_size: process.env.UV_THREADPOOL_SIZE ?? null,
    ...extra,
  };
}

export class TrialLog {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
  }
  write(obj) {
    fs.appendFileSync(this.file, JSON.stringify(obj) + '\n');
  }
}

// Peak RSS sampler (the kernel maxRSS is process-lifetime, so we also sample).
export class RssSampler {
  constructor(intervalMs = 50) {
    this.peak = process.memoryUsage().rss;
    this.timer = setInterval(() => {
      const r = process.memoryUsage().rss;
      if (r > this.peak) this.peak = r;
    }, intervalMs);
    this.timer.unref();
  }
  reset() {
    this.peak = process.memoryUsage().rss;
  }
  peakMB() {
    return +(this.peak / 2 ** 20).toFixed(1);
  }
  stop() {
    clearInterval(this.timer);
  }
}

export function maxRssMB() {
  // process.resourceUsage().maxRSS is in kilobytes on all platforms per Node docs
  return +(process.resourceUsage().maxRSS / 1024).toFixed(1);
}

export function nominalDomainLog2(rows) {
  return Math.ceil(Math.log2(rows));
}

export function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
}

export function ms(t0, t1) {
  return +(t1 - t0).toFixed(1);
}
