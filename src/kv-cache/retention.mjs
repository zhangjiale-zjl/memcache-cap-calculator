// Block ranges are zero-based and half-open. A periodic tail plus the union
// of the two prompt tails describes the whole PUT set, even for long prompts.
function commonAlignment(a, b) {
  let x = a, y = b;
  while (y) [x, y] = [y, x % y];
  const result = a / x * b;
  if (!Number.isSafeInteger(result)) throw Error("联合传输对齐粒度超出精确计算范围。");
  return result;
}

function includeRange(plan, first, end) {
  first = Math.max(0, first);
  end = Math.min(plan.limit, end);
  if (first >= end) return;
  while (plan.ranges.length && first <= plan.ranges.at(-1)[1]) {
    const last = plan.ranges.pop();
    first = Math.min(first, last[0]);
    end = Math.max(end, last[1]);
  }
  plan.ranges.push([first, end]);
}

function periodicCount({period, width}, n) {
  if (!period) return 0;
  return Math.floor(n / period) * width + Math.max(0, n % period - (period - width));
}

export function storedBlocks(plan, prefixTokens) {
  const n = Math.min(plan.limit, Math.floor(Math.max(0, prefixTokens - plan.lookahead) / plan.span));
  let count = periodicCount(plan, n);
  for (const [start, end] of plan.ranges) {
    if (start >= n) break;
    const stop = Math.min(n, end);
    count += stop - start - (periodicCount(plan, stop) - periodicCount(plan, start));
  }
  if (plan.partialHash && plan.partialHash <= prefixTokens) count++;
  return count;
}

// DFlash allocates null IDs before the backed tail of *each* scheduled
// prefill. Full steps end on transfer boundaries. The last step may be short.
function backedDraftBlocks(plan, length, step, tail) {
  const {span, alignment} = plan;
  if (!Number.isSafeInteger(step) || step < alignment || step % alignment) {
    throw Error("Prefill 分块须为联合对齐粒度 " + alignment + " token 的正整数倍。");
  }
  plan.step = step;
  plan.period = step / span;
  plan.width = Math.min(plan.period, Math.ceil(tail / span));
  if (length % step) includeRange(plan, Math.floor((length - tail) / span), plan.limit);
}

export function storePlan({length, span, window = 0, alignment, interval = 0, lookahead = 0,
  cacheable = true, draftTail = 0, prefillStep, layerwise = false, hashBlock}) {
  if (interval !== null && (!Number.isSafeInteger(interval) || interval < 0 || interval % alignment)) {
    throw Error("保留间隔须为联合对齐粒度 " + alignment + " token 的正整数倍。");
  }
  const aligned = Math.floor(Math.max(0, length - lookahead) / alignment) * alignment;
  const limit = cacheable ? Math.floor(aligned / span) : 0;
  const plan = {span, alignment, interval, lookahead, limit, period:0, width:0, ranges:[]};
  if (!cacheable) return plan;
  // KVPoolScheduler publishes non-Mamba pages up to the reusable hash
  // boundary. A clipped hash and a full hash can address the same page.
  const boundary = hashBlock ? Math.floor(Math.max(0,length-1) / hashBlock) * hashBlock : 0;
  const tailStart = Math.floor(boundary / alignment) * alignment;
  if (!window) {
    includeRange(plan, 0, limit);
    if (boundary > tailStart) {
      plan.limit = Math.max(limit, Math.floor(boundary / span));
      includeRange(plan, limit, plan.limit);
      if (boundary % span) plan.partialHash = boundary;
    }
    return plan;
  }
  const need = Math.ceil((window - 1) / span);
  if (draftTail && interval === null) {
    // GVA allocates by candidate hash. The bulk path also filters null pages.
    if (layerwise) includeRange(plan, 0, limit);
    else backedDraftBlocks(plan, length, prefillStep, draftTail);
  }
  if (!draftTail && interval !== 0) {
    plan.period = (interval ?? alignment) / span;
    plan.width = Math.min(plan.period, need);
  }
  if (interval !== null) {
    for (const boundary of [Math.max(0, length - Math.max(1, lookahead)), length]) {
      const end = Math.floor(boundary / alignment) * (alignment / span);
      // DFlash reads only the suffix of the prompt, not a window shifted
      // backwards to the aligned hit. Its sparse mask has no periodic term.
      const first = draftTail ? Math.floor((boundary + 1 - (window - 1)) / span) : end - need;
      includeRange(plan, first, end);
    }
  }
  if (draftTail && boundary > tailStart) {
    plan.limit = Math.max(limit, boundary / span);
    const first = Math.max(tailStart / span, Math.floor((length - draftTail) / span));
    includeRange(plan, first, boundary / span);
  }
  return plan;
}

export function applyStorePolicy(groups, t) {
  if (!groups.some(g => g.window)) return groups;
  const alignment = groups.reduce((a, g) => g.cacheable === false ? a : commonAlignment(a, g.span), 1);
  const interval = t.retentionInterval === undefined ? 0 : t.retentionInterval;
  if (interval > 0 && groups.some(g => g.checkpointed)) {
    throw Error("含循环状态的缓存布局仅支持保留间隔 0 或 None。");
  }
  const lookahead = t.draft?.method === "mtp" ? 1 : 0;
  const nativeDraft = groups.find(g=>g.draftTail);
  const partial = nativeDraft && !t.lw && groups.some(g=>g.checkpointed && (g.span>nativeDraft.span || t.dcp>1));
  const hashBlock = partial ? nativeDraft.span : 0;
  const defaultStep = nativeDraft?.prefillBudget;
  const prefillStep = t.prefillStep ?? (defaultStep && Math.max(alignment, Math.floor(defaultStep / alignment) * alignment));
  for (const g of groups) {
    if (g.checkpointed) continue;
    g.store = storePlan({length:t.T, span:g.span, window:g.window, alignment, interval,
      lookahead, cacheable:g.cacheable, draftTail:g.draftTail, prefillStep, layerwise:t.lw, hashBlock});
    g.blocks = storedBlocks(g.store, t.T);
  }
  return groups;
}
