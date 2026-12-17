'use strict';
// In-game AI: the trained policy (models/superchanta-ai.bin) plays the NPC seats.
// Disabled with SUPERCHANTA_AI=0, or when the model file is missing; callers fall back to the rule-based NPC.

const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const { encodeObs, legalMap } = require('./encode');

const MODEL_PATH = process.env.SUPERCHANTA_AI_MODEL || path.join(__dirname, '..', '..', 'models', 'superchanta-ai.bin');
const TIMEOUT_MS = Number(process.env.SUPERCHANTA_AI_TIMEOUT_MS ?? 10000);

let worker = null;
let nextId = 1;
const pending = new Map();
let failed = false;

function enabled() {
  return !failed && process.env.SUPERCHANTA_AI !== '0' && fs.existsSync(MODEL_PATH);
}

function failAll(err) {
  for (const p of pending.values()) { clearTimeout(p.timer); p.reject(err); }
  pending.clear();
}

function getWorker() {
  if (worker) return worker;
  worker = new Worker(path.join(__dirname, 'worker.js'), { workerData: { modelPath: MODEL_PATH } });
  worker.unref();
  worker.on('message', msg => {
    if (msg.type === 'ready') { console.log(`[ai] model loaded: ${msg.name || path.basename(MODEL_PATH)}`); return; }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.error) p.reject(new Error(msg.error));
    else p.resolve(msg.action);
  });
  worker.on('error', e => {
    console.error('[ai] worker error, falling back to the rule-based NPC:', e.message);
    failed = true;
    failAll(e);
  });
  worker.on('exit', code => {
    worker = null;
    failAll(new Error(`ai worker exited (${code})`));
  });
  return worker;
}

// Resolves to a wire action for seat i, or null when the seat has no decision.
// Rejects on failure; the caller should use the rule-based NPC instead.
async function decide(game, i) {
  const view = game.getView(i);
  const map = legalMap(view);
  if (!map) return null;
  if (map.size === 1) return map.values().next().value;
  const obs = encodeObs(view);
  const legal = Int16Array.from(map.keys());
  const w = getWorker();
  const id = nextId++;
  const index = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('ai timeout')); }, TIMEOUT_MS);
    pending.set(id, { resolve, reject, timer });
    w.postMessage({ id, obs, legal });
  });
  const act = map.get(index);
  if (!act) throw new Error(`ai chose illegal action ${index}`);
  return act;
}

// Load the model in the background so the first NPC move is not delayed.
function warmup() {
  if (enabled()) getWorker();
}

module.exports = { enabled, decide, warmup, MODEL_PATH };
