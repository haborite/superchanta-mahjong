'use strict';
// Pure-JS forward pass of the policy network trained in rl/ (rl/model.py: Net).
// Weights come from rl/export_js.py: [u32 header length][JSON header][float16 tensors].

const fs = require('fs');
const { N_PLANES, N_KINDS, N_SCALARS, N_ACTIONS, FEATURE_SCALE } = require('./encode');

function halfToFloat(src) {
  const out = new Float32Array(src.length);
  const exp = new Float32Array(32);
  for (let e = 0; e < 32; e++) exp[e] = Math.pow(2, e - 15);
  for (let i = 0; i < src.length; i++) {
    const h = src[i];
    const s = h & 0x8000 ? -1 : 1;
    const e = (h >> 10) & 0x1f;
    const m = h & 0x3ff;
    if (e === 0) out[i] = s * m * Math.pow(2, -24);
    else if (e === 31) out[i] = m ? NaN : s * Infinity;
    else out[i] = s * exp[e] * (1 + m / 1024);
  }
  return out;
}

function loadWeights(path) {
  const buf = fs.readFileSync(path);
  const hlen = buf.readUInt32LE(0);
  const header = JSON.parse(buf.toString('utf8', 4, 4 + hlen));
  const base = 4 + hlen;
  const nHalf = (buf.length - base) / 2;
  const half = new Uint16Array(nHalf);
  for (let i = 0; i < nHalf; i++) half[i] = buf.readUInt16LE(base + i * 2);
  const all = halfToFloat(half);
  const w = {};
  for (const t of header.tensors) {
    const size = t.shape.reduce((a, b) => a * b, 1);
    w[t.name] = all.subarray(t.offset, t.offset + size);
  }
  return { header, w };
}

// y[o][p] = b[o] + sum_c sum_k W[o][c][k] * x[c][p + k - 1]  (padding 1, length L)
function conv1d(x, cin, W, b, cout, L, y) {
  for (let o = 0; o < cout; o++) {
    const yo = o * L;
    const bo = b[o];
    for (let p = 0; p < L; p++) y[yo + p] = bo;
    for (let c = 0; c < cin; c++) {
      const wi = (o * cin + c) * 3;
      const w0 = W[wi], w1 = W[wi + 1], w2 = W[wi + 2];
      const xc = c * L;
      y[yo] += w1 * x[xc] + w2 * x[xc + 1];
      for (let p = 1; p < L - 1; p++) y[yo + p] += w0 * x[xc + p - 1] + w1 * x[xc + p] + w2 * x[xc + p + 1];
      y[yo + L - 1] += w0 * x[xc + L - 2] + w1 * x[xc + L - 1];
    }
  }
}

// y = W x + b, W is [out][in]
function linear(x, nin, W, b, nout, y) {
  for (let o = 0; o < nout; o++) {
    let s = b[o];
    const wo = o * nin;
    for (let i = 0; i < nin; i++) s += W[wo + i] * x[i];
    y[o] = s;
  }
}

function relu(a) {
  for (let i = 0; i < a.length; i++) if (a[i] < 0) a[i] = 0;
}

class PolicyNet {
  constructor(path) {
    const { header, w } = loadWeights(path);
    this.name = header.name;
    this.cfg = header.config;
    this.w = w;
    const ch = this.cfg.channels, L = N_KINDS;
    this.nBlocks = this.cfg.blocks;
    this.hidden = this.cfg.hidden;
    this.scale = Float32Array.from(FEATURE_SCALE, v => 1 / v);
    this.inp = new Float32Array((N_PLANES + 8) * L);
    this.h = new Float32Array(ch * L);
    this.t = new Float32Array(ch * L);
    this.u = new Float32Array(ch * L);
    this.s = new Float32Array(256);
    this.z0 = new Float32Array(ch * L + 256);
    this.z1 = new Float32Array(this.hidden);
    this.z2 = new Float32Array(this.hidden);
    this.logits = new Float32Array(N_ACTIONS);
  }

  // obs: Int16Array(OBS_DIM). Returns { logits: Float32Array(N_ACTIONS), value }.
  forward(obs) {
    const { w, scale } = this;
    const ch = this.cfg.channels, L = N_KINDS, nIn = N_PLANES + 8;
    const inp = this.inp;
    for (let i = 0; i < N_PLANES * L; i++) inp[i] = obs[i] * scale[i];
    inp.set(w.kind_emb, N_PLANES * L);
    let h = this.h, t = this.t, u = this.u;
    conv1d(inp, nIn, w['stem.weight'], w['stem.bias'], ch, L, h);
    relu(h);
    for (let k = 0; k < this.nBlocks; k++) {
      conv1d(h, ch, w[`blocks.${k}.c1.weight`], w[`blocks.${k}.c1.bias`], ch, L, t);
      relu(t);
      conv1d(t, ch, w[`blocks.${k}.c2.weight`], w[`blocks.${k}.c2.bias`], ch, L, u);
      for (let i = 0; i < u.length; i++) { const v = u[i] + h[i]; u[i] = v > 0 ? v : 0; }
      const tmp = h; h = u; u = tmp;
    }
    this.h = h; this.u = u;
    const off = N_PLANES * L;
    const sc = new Float32Array(N_SCALARS);
    for (let i = 0; i < N_SCALARS; i++) sc[i] = obs[off + i] * scale[off + i];
    linear(sc, N_SCALARS, w['scalar.0.weight'], w['scalar.0.bias'], 256, this.s);
    relu(this.s);
    this.z0.set(h, 0);
    this.z0.set(this.s, ch * L);
    linear(this.z0, ch * L + 256, w['trunk.0.weight'], w['trunk.0.bias'], this.hidden, this.z1);
    relu(this.z1);
    linear(this.z1, this.hidden, w['trunk.2.weight'], w['trunk.2.bias'], this.hidden, this.z2);
    relu(this.z2);
    linear(this.z2, this.hidden, w['pi.weight'], w['pi.bias'], N_ACTIONS, this.logits);
    const v = new Float32Array(1);
    linear(this.z2, this.hidden, w['v.weight'], w['v.bias'], 1, v);
    return { logits: this.logits, value: v[0] };
  }

  // Greedy legal action index; mask: Uint8Array(N_ACTIONS) or iterable of legal indices.
  best(obs, legal) {
    const { logits } = this.forward(obs);
    let bi = -1, bv = -Infinity;
    for (const a of legal) if (logits[a] > bv) { bv = logits[a]; bi = a; }
    return bi;
  }
}

module.exports = { PolicyNet, loadWeights };
