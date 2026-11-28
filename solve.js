// Fast drop-in for makefun-diff 1.0.0.
//
// Technology: the Myers search runs as WebAssembly (diff.wasm, compiled
// from diff.rs in this repo — same greedy search, same tie-break), so the
// hot loop is native code; the JS around it only interns lines to integer
// ids once and renders the patch. If the wasm cannot load, or a case is
// outside its scratch range, the pure-JS Myers below (same algorithm,
// Int32Array V-arrays, backtrack through the stored Vs) answers instead.
// Either path returns byte-identical output to makefun-diff 1.0.0.
//
// The rule, exactly as the reference states it: lines split after every
// '\n' only; common prefix kept, then common suffix; between them Myers's
// greedy search keeping on each diagonal the furthest-reaching path, and
// when a deletion and an insertion reach the same point, the deletion's;
// never past either text's end, no edge diagonal pruned, every run of equal
// lines followed as far as it goes; first path to reach both ends wins.
// Patch: header line, hunks with up to 3 kept lines of context, runs at
// most 6 kept lines apart sharing a hunk, deletions before insertions in
// each run, '%' after a line whose text ends with no newline.

import { readFileSync } from 'node:fs';

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

// ---------------------------------------------------------------- wasm ----

/** The compiled Myers core, or null when it cannot be loaded. */
let wasm = null;
try {
  const bytes = readFileSync(new URL('./diff.wasm', import.meta.url));
  const mod = new WebAssembly.Module(bytes);
  wasm = new WebAssembly.Instance(mod, {}).exports;
} catch {
  wasm = null;
}

/**
 * Ops for the middle (ids a[0..n], b[0..m]) from wasm: one i32 per script
 * line, 0 keep / 1 delete / 2 insert. Returns null when wasm is unavailable
 * or refuses the case, so the caller falls back to the JS search.
 */
function wasmOps(aIds, bIds, n, m) {
  if (wasm === null || n + m > 90000) return null;
  const mem = () => new Int32Array(wasm.memory.buffer);
  const base = wasm.buf_ptr() / 4;
  const view = mem();
  view.set(aIds, base);
  view.set(bIds, base + n);
  const count = wasm.diff(n, m);
  if (count < 0) return null;
  return Array.from(mem().subarray(base + n + m, base + n + m + count));
}

// ------------------------------------------------------------- JS Myers ----

/**
 * Edit runs of a (ids) into b (ids), as [kind, count] pairs, following the
 * reference's greedy search exactly. Fallback when wasm is unavailable.
 */
function jsEditRuns(a, b, n, m) {
  const Vs = [];
  let x = 0;
  let y = 0;
  while (x < n && y < m && a[x] === b[y]) { x++; y++; }
  let V = new Int32Array(1);
  V[0] = x;
  Vs.push(V);
  if (x >= n && y >= m) return [];
  let D = -1;
  let kFinal = 0;
  outer: for (let d = 1; d <= n + m; d++) {
    const prev = Vs[d - 1];
    V = new Int32Array(2 * d + 1);
    V.fill(-1);
    for (let k = -d; k <= d; k += 2) {
      const rem = k + d - 2 >= 0 && k + d - 2 < prev.length ? prev[k + d - 2] : -1;
      const add = k + d >= 0 && k + d < prev.length ? prev[k + d] : -1;
      const canRemove = rem !== -1 && rem < n;
      const canAdd = add !== -1 && add - k - 1 < m;
      if (!canRemove && !canAdd) continue;
      const byDeletion = canRemove ? rem + 1 : -2;
      const byInsertion = canAdd ? add : -2;
      let xx;
      if (byDeletion >= byInsertion) xx = rem + 1; else xx = add;
      let yy = xx - k;
      while (xx < n && yy < m && a[xx] === b[yy]) { xx++; yy++; }
      V[k + d] = xx;
      if (xx >= n && yy >= m) { D = d; kFinal = k; Vs.push(V); break outer; }
    }
    Vs.push(V);
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');
  const ops = [];
  let k = kFinal;
  x = Vs[D][kFinal + D];
  for (let d = D; d > 0; d--) {
    const prev = Vs[d - 1];
    const rem = k + d - 2 >= 0 && k + d - 2 < prev.length ? prev[k + d - 2] : -1;
    const add = k + d >= 0 && k + d < prev.length ? prev[k + d] : -1;
    const canRemove = rem !== -1 && rem < n;
    const canAdd = add !== -1 && add - k - 1 < m;
    const byDeletion = canRemove ? rem + 1 : -2;
    const byInsertion = canAdd ? add : -2;
    if (byDeletion >= byInsertion) {
      const x0 = rem + 1;
      for (let i = x - x0; i > 0; i--) ops.push(KEEP);
      ops.push(DELETE);
      k = k - 1;
      x = rem;
    } else {
      const x0 = add;
      for (let i = x - x0; i > 0; i--) ops.push(KEEP);
      ops.push(INSERT);
      k = k + 1;
      x = add;
    }
  }
  for (let i = x; i > 0; i--) ops.push(KEEP);
  const runs = [];
  for (let i = ops.length - 1; i >= 0; i--) {
    const kind = ops[i];
    const last = runs.length - 1;
    if (last >= 0 && runs[last][0] === kind) runs[last][1]++;
    else runs.push([kind, 1]);
  }
  return runs;
}

// --------------------------------------------------------------- tokenize ----

/**
 * A text's lines as split parts (no '\n' joined back on), interned to ids.
 * Non-last lines are keyed by their content; a bare last line (no '\n')
 * is keyed with a leading '\n', which no split part can contain, so it
 * never collides with a line that does end in '\n'.
 */
function tokenize(text, map) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const ids = new Int32Array(text.length + 1);
  let count = 0;
  for (let i = 0; i < last; i++) {
    const line = parts[i];
    let id = map.get(line);
    if (id === undefined) { id = map.size; map.set(line, id); }
    ids[count++] = id;
  }
  let bare = false;
  if (parts[last] !== '') {
    bare = true;
    const key = '\n' + parts[last];
    let id = map.get(key);
    if (id === undefined) { id = map.size; map.set(key, id); }
    ids[count++] = id;
  }
  return { parts, ids: ids.subarray(0, count), bare, n: count };
}

/** Coalesce one-per-line ops into [kind, count] runs. */
function runsFromOps(ops) {
  const runs = [];
  for (const kind of ops) {
    const last = runs.length - 1;
    if (last >= 0 && runs[last][0] === kind) runs[last][1]++;
    else runs.push([kind, 1]);
  }
  return runs;
}

/** A line as the patch writes it: op, the line, a newline, '%' when bare. */
function written(op, part, bare) {
  return bare ? op + part + '\n%\n' : op + part + '\n';
}

export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const map = new Map();
  const A = tokenize(input.old, map);
  const B = tokenize(input.new, map);
  const a = A.parts;
  const b = B.parts;
  const n = A.n;
  const m = B.n;
  const aN = A.ids;
  const bN = B.ids;
  let prefix = 0;
  while (prefix < n && prefix < m && aN[prefix] === bN[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aN[n - 1 - suffix] === bN[m - 1 - suffix]) suffix++;
  const midN = n - prefix - suffix;
  const midM = m - prefix - suffix;
  const runs = [];
  if (prefix > 0) runs.push([KEEP, prefix]);
  const midA = aN.subarray(prefix, n - suffix);
  const midB = bN.subarray(prefix, m - suffix);
  const ops = wasmOps(midA, midB, midN, midM);
  if (ops !== null) runs.push(...runsFromOps(ops));
  else runs.push(...jsEditRuns(midA, midB, midN, midM));
  if (suffix > 0) runs.push([KEEP, suffix]);

  // Change runs, hunks and rendering: identical to the reference.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r[0] === KEEP) { o += r[1]; p += r[1]; continue; }
    let c = changes.length ? changes[changes.length - 1] : undefined;
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r[0] === DELETE) { c.dels += r[1]; o += r[1]; deleted += r[1]; }
    else { c.ins += r[1]; p += r[1]; inserted += r[1]; }
  }
  const hunks = [];
  for (const c of changes) {
    const h = hunks.length ? hunks[hunks.length - 1] : undefined;
    const prev = h ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', a[at], A.bare && at === n - 1));
      for (let i = 0; i < c.dels; i++) out.push(written('-', a[c.o + i], A.bare && c.o + i === n - 1));
      for (let i = 0; i < c.ins; i++) out.push(written('+', b[c.p + i], B.bare && c.p + i === m - 1));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', a[at], A.bare && at === n - 1));
  }
  return out.join('');
}
