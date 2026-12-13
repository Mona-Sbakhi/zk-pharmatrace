#!/usr/bin/env node
// Stall watchdog for proving harnesses.
//
// The o1js prover occasionally deadlocks: the main thread blocks in
// pthread_cond_wait on idle worker threads and the process stays at 0% CPU
// forever (observed 2026-12-13 in A/B/C session 1 after trial 118). A timer
// inside the harness cannot fire in that state, so this supervisor runs the
// harness as a child process group and kills it when it prints nothing for
// <stallSec> seconds. A stalled attempt is restarted with
// WATCHDOG_ATTEMPT=<n>; harnesses that support resuming use it to continue
// from their last logged trial. Normal exits (success or error) are passed
// through unchanged and never retried. Every attempt is logged to
// $WATCHDOG_LOG (JSON lines) so restarts can be reported.
//
// Usage: node scripts/watchdog.mjs <stallSec> <maxAttempts> -- <cmd> [args...]
// Env:   WATCHDOG_START_ATTEMPT (default 1), WATCHDOG_LOG (default none)

import { spawn } from 'child_process';
import fs from 'fs';

const [stallArg, maxArg, sep, cmd, ...args] = process.argv.slice(2);
if (sep !== '--' || !cmd) {
  console.error('usage: watchdog.mjs <stallSec> <maxAttempts> -- <cmd> [args...]');
  process.exit(2);
}
const stallMs = Number(stallArg) * 1000;
const maxAttempts = Number(maxArg);
const startAttempt = Number(process.env.WATCHDOG_START_ATTEMPT ?? 1);
const logFile = process.env.WATCHDOG_LOG;
const record = (o) => {
  const line = JSON.stringify({ at: new Date().toISOString(), cmd: [cmd, ...args].join(' ').slice(0, 300), ...o });
  console.log(`[watchdog] ${line}`);
  if (logFile) fs.appendFileSync(logFile, line + '\n');
};

for (let attempt = startAttempt; attempt < startAttempt + maxAttempts; attempt++) {
  const child = spawn(cmd, args, {
    detached: true, // own process group, so prover worker threads die with it
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, WATCHDOG_ATTEMPT: String(attempt) },
  });
  let last = Date.now();
  let stalled = false;
  child.stdout.on('data', (d) => { last = Date.now(); process.stdout.write(d); });
  child.stderr.on('data', (d) => { last = Date.now(); process.stderr.write(d); });
  const timer = setInterval(() => {
    if (!stalled && Date.now() - last > stallMs) {
      stalled = true;
      record({ event: 'stall', attempt, silentSec: Math.round((Date.now() - last) / 1000) });
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    }
  }, 5000);
  const code = await new Promise((resolve) => child.on('exit', (c, s) => resolve(c ?? (s ? 1 : 0))));
  clearInterval(timer);
  if (!stalled) {
    if (attempt > startAttempt) record({ event: 'completed-after-restart', attempt, code });
    process.exit(code);
  }
  record({ event: 'restart', nextAttempt: attempt + 1 });
}
record({ event: 'gave-up', maxAttempts });
process.exit(124);
