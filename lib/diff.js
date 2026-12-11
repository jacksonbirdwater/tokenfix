'use strict';
// Minimal unified diff (line based, 3 lines of context). No dependencies.

function lcsOps(a, b) {
  // Trim common prefix/suffix first; the middle is usually small.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const ops = [];
  for (let i = 0; i < start; i++) ops.push([' ', a[i]]);
  const ma = a.slice(start, endA);
  const mb = b.slice(start, endB);
  if (ma.length * mb.length > 4e6) {
    for (const l of ma) ops.push(['-', l]);
    for (const l of mb) ops.push(['+', l]);
  } else {
    const n = ma.length;
    const m = mb.length;
    const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        dp[i][j] = ma[i] === mb[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (ma[i] === mb[j]) {
        ops.push([' ', ma[i]]);
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push(['-', ma[i++]]);
      else ops.push(['+', mb[j++]]);
    }
    while (i < n) ops.push(['-', ma[i++]]);
    while (j < m) ops.push(['+', mb[j++]]);
  }
  for (let i = endA; i < a.length; i++) ops.push([' ', a[i]]);
  return ops;
}

function unifiedDiff(before, after, label, context = 3) {
  const split = (t) => {
    const l = t.split('\n');
    if (l.length && l[l.length - 1] === '') l.pop();
    return l;
  };
  const a = before == null ? [] : split(before);
  const b = split(after);
  const ops = lcsOps(a, b);
  const out = [`--- ${before == null ? '/dev/null' : 'a/' + label}`, `+++ b/${label}`];
  const changed = ops.map((o, i) => (o[0] !== ' ' ? i : -1)).filter((i) => i >= 0);
  if (!changed.length) return '';
  let k = 0;
  while (k < changed.length) {
    let lo = Math.max(0, changed[k] - context);
    let hi = Math.min(ops.length - 1, changed[k] + context);
    while (k + 1 < changed.length && changed[k + 1] - context <= hi + 1) {
      k++;
      hi = Math.min(ops.length - 1, changed[k] + context);
    }
    let aLine = 1;
    let bLine = 1;
    for (let i = 0; i < lo; i++) {
      if (ops[i][0] !== '+') aLine++;
      if (ops[i][0] !== '-') bLine++;
    }
    const seg = ops.slice(lo, hi + 1);
    const aCount = seg.filter((o) => o[0] !== '+').length;
    const bCount = seg.filter((o) => o[0] !== '-').length;
    out.push(`@@ -${aCount ? aLine : aLine - 1},${aCount} +${bCount ? bLine : bLine - 1},${bCount} @@`);
    for (const [op, line] of seg) out.push(op + line);
    k++;
  }
  return out.join('\n');
}

module.exports = { unifiedDiff };
