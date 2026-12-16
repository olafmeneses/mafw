import { cssOnly } from "../bg/code.js";

// Minimal line diff (LCS) for the approval view. Returns hunks of
// {kind: " " | "-" | "+" | "gap", text} with `context` unchanged lines around each change.
export function lineDiff(a, b, context = 2) {
  const A = String(a || "").replace(/\s+$/, "").split("\n");
  const B = String(b || "").replace(/\s+$/, "").split("\n");
  // Trim the common head and tail so the table stays small.
  let head = 0;
  while (head < A.length && head < B.length && A[head] === B[head]) head++;
  let tail = 0;
  while (tail < A.length - head && tail < B.length - head && A[A.length - 1 - tail] === B[B.length - 1 - tail]) tail++;
  const a2 = A.slice(head, A.length - tail), b2 = B.slice(head, B.length - tail);

  let mid;
  if (a2.length * b2.length > 250000) {
    mid = a2.map((t) => ({ kind: "-", text: t })).concat(b2.map((t) => ({ kind: "+", text: t })));
  } else {
    const n = a2.length, m = b2.length;
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      L[i][j] = a2[i] === b2[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
    mid = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (a2[i] === b2[j]) { mid.push({ kind: " ", text: a2[i] }); i++; j++; }
      else if (L[i + 1][j] >= L[i][j + 1]) mid.push({ kind: "-", text: a2[i++] });
      else mid.push({ kind: "+", text: b2[j++] });
    }
    while (i < n) mid.push({ kind: "-", text: a2[i++] });
    while (j < m) mid.push({ kind: "+", text: b2[j++] });
  }
  const all = A.slice(0, head).map((t) => ({ kind: " ", text: t }))
    .concat(mid, A.slice(A.length - tail).map((t) => ({ kind: " ", text: t })));

  // Keep `context` lines around changes, fold the rest.
  const keep = new Array(all.length).fill(false);
  all.forEach((l, k) => {
    if (l.kind === " ") return;
    for (let d = -context; d <= context; d++) if (all[k + d]) keep[k + d] = true;
  });
  const out = [];
  let folded = 0;
  all.forEach((l, k) => {
    if (keep[k]) {
      if (folded) out.push({ kind: "gap", text: String(folded) });
      folded = 0;
      out.push(l);
    } else folded++;
  });
  if (folded && out.length) out.push({ kind: "gap", text: String(folded) });
  return out;
}

// Summarize a one-for-one retargeting only if it accounts for both files in their entirety.
export function retarget(before, after) {
  if (!cssOnly(before.script) || !cssOnly(after.script)) return null;
  const selector = check => (check?.assert || []).flatMap(a =>
    Object.keys(a).filter(k => ["visible", "exists", "absent", "style", "hidden", "text"].includes(k)).map(k => a[k]));
  const old = selector(before.check), next = selector(after.check);
  for (const [i, from] of old.entries()) {
    const to = next[i];
    if (typeof from !== "string" || typeof to !== "string" || !from || !to || from === to) continue;
    if (!/^[.#a-zA-Z][\w.#-]*$/.test(from) || !/^[.#a-zA-Z][\w.#-]*$/.test(to)) continue;
    if (!before.script.includes(from) || before.script.split(from).join(to) !== after.script) continue;
    if (JSON.stringify(before.check).split(from).join(to) === JSON.stringify(after.check)) return {from, to};
  }
  return null;
}
