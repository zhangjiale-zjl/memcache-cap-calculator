import {stateSchedule} from "./state.mjs";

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
  if (plan.partialHash && plan.partialHash + plan.lookahead <= prefixTokens) count++;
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
  cacheable = true, draftTail = 0, prefillStep, layerwise = false, hashBlock, schedule}) {
  if (interval !== null && (!Number.isSafeInteger(interval) || interval < 0 || interval % alignment)) {
    throw Error("保留间隔须为联合对齐粒度 " + alignment + " token 的正整数倍。");
  }
  const aligned = Math.floor(Math.max(0, length - lookahead) / alignment) * alignment;
  const limit = cacheable ? Math.floor(aligned / span) : 0;
  const plan = {span, alignment, interval, lookahead, limit, period:0, width:0, ranges:[]};
  if (!cacheable) return plan;
  // KVPoolScheduler publishes non-Mamba pages up to the reusable hash
  // boundary. A clipped hash and a full hash can address the same page.
  const boundary = hashBlock ? Math.floor(Math.max(0,length-Math.max(1,lookahead)) / hashBlock) * hashBlock : 0;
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
  if (schedule && draftTail && !layerwise) {
    // The draft uses real scheduled forwards, including a short final step.
    // Select live pages first, then intersect them with connector masks.
    const bulkLimit=plan.limit;
    plan.limit=Math.max(bulkLimit,boundary/span);
    const spans=[];
    for(const {first,step,count} of schedule.runs){
      const last=first+(count-1)*step;
      if(step<=draftTail) spans.push([first,last]);
      else for(let end=first;end<=last;end+=step)spans.push([end,end]);
    }
    const masks=interval===null?[[0,bulkLimit]]:[length-1,length].map(end=>[
      Math.floor((end+1-(window-1))/span),Math.min(bulkLimit,Math.floor(end/alignment)*alignment/span)]);
    if(boundary>tailStart)masks.push([tailStart/span,boundary/span]);
    masks.sort((a,b)=>a[0]-b[0]);
    for(const [first,last] of spans){
      const left=Math.floor(Math.max(schedule.config.start??0,first-draftTail)/span),right=Math.ceil(last/span);
      for(const [a,b] of masks)includeRange(plan,Math.max(a,left),Math.min(b,right));
    }
    return plan;
  }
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
  const states = groups.filter(g=>g.state && g.cacheable!==false);
  const state = states[0];
  if (!state && !groups.some(g => g.window)) return groups;
  const alignment = groups.reduce((a, g) => g.cacheable === false ? a : commonAlignment(a, g.span), 1);
  const interval = t.retentionInterval === undefined ? 0 : t.retentionInterval;
  const lookahead = t.draft?.method === "mtp" ? 1 : 0;
  const nativeDraft = groups.find(g=>g.draftTail);
  const grid = state && Math.min(...states.map(g=>g.span),nativeDraft?.span??state.span);
  const unit = t.prefixMatchUnit ?? grid;
  if (state && nativeDraft && unit!==nativeDraft.span)
    throw Error("DSpark 滑窗要求哈希粒度等于草稿块跨度。");
  if (states.some(g=>unit%g.state.compression)) throw Error("哈希粒度须与索引压缩比例对齐。");
  // Share computation only across stages with the same state spec. In
  // particular a private short-conv bank has its own PUT and dedup plan.
  const plans=new Map();
  for(const g of states){
    const key=g.state.type+":"+g.span;
    if(!plans.has(key)){
      plans.set(key,stateSchedule({length:t.T,block:g.span,grid,alignment,
        budget:t.maxNumBatchedTokens,interval,lookahead,prefillLookahead:t.draft?1:0,
        hashBlock:unit,partial:g.span>unit || t.dcp>1,layerwise:Boolean(t.lw),
        sharedCheckpoint:t.sharedCheckpoint,resume:t.resume,start:t.hitTokens,junction:t.junction}));
    }
    g.schedule=plans.get(key);
    g.blocks=g.schedule.stored.length;
  }
  const schedule=state?.schedule;
  const hashBlock=schedule?.config.partial && !t.lw ? unit : 0;
  const defaultStep = nativeDraft?.prefillBudget;
  const prefillStep = t.prefillStep ?? (defaultStep && Math.max(alignment, Math.floor(defaultStep / alignment) * alignment));
  for (const g of groups) {
    if (g.schedule) continue;
    const options={length:t.T, span:g.span, window:g.window, alignment, interval,
      lookahead, cacheable:g.cacheable, draftTail:g.draftTail, prefillStep, layerwise:t.lw, hashBlock};
    g.store = storePlan({...options,schedule});
    if(schedule && g.draftTail && !t.lw && t.resume) g.draftSchedule={options,schedule};
    g.blocks = storedBlocks(g.store, t.T);
  }
  return groups;
}
