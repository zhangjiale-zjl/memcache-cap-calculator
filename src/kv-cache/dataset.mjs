import {storedBlocks, storePlan} from "./retention.mjs";
import {stateDataset} from "./state.mjs";

export const maxPrefixPercent = 100;

// DFlash may allocate a different set of backing pages after a cache hit.
// Merge just the common portion of two sorted interval lists.
function draftCounts(group, reuse, prefix, requests, classes) {
  const {options}=group.draftSchedule;
  const second=storePlan({...options,schedule:reuse.second});
  const steady=storePlan({...options,schedule:reuse.steady});
  const limit=Math.floor(prefix/group.span);
  const seen=group.store.ranges;
  let overlap=0, i=0;
  for(const [first,end] of second.ranges){
    if(first>=limit) break;
    while(i<seen.length && seen[i][1]<=first) i++;
    for(let j=i;j<seen.length && seen[j][0]<end;j++){
      overlap+=Math.max(0,Math.min(limit,end,seen[j][1])-Math.max(first,seen[j][0]));
    }
  }
  const repeats=requests-classes, warm=repeats<classes?repeats:classes;
  const later=storedBlocks(steady,options.length)-storedBlocks(steady,prefix);
  return classes*BigInt(group.blocks)+warm*BigInt(storedBlocks(second,options.length)-overlap)
    +(repeats-warm)*BigInt(later);
}

// At group_size=1, the forward and alternating traversals visit the same
// number of distinct prefixes, including an incomplete first sweep.
export function datasetBlocksPerShard(groups, length, {requestCount, reuseInterval, prefixPercent, prefixTokens}) {
  const prefixLength = prefixTokens ?? Math.floor(length * prefixPercent / maxPrefixPercent);
  const requests = BigInt(requestCount);
  const classes = BigInt(Math.min(requestCount, reuseInterval));
  const repeated = requests - classes;
  const schedules = new Map();
  const result = [];
  let totalKeys = 0n;
  for (const group of groups) {
    const prefixBlocks = Math.floor(prefixLength / group.span);
    const plan=group.schedule??group.draftSchedule?.schedule;
    if(plan && !schedules.has(plan)){
      schedules.set(plan,stateDataset(plan,prefixLength,requests,classes));
    }
    const state=group.schedule && schedules.get(plan);
    const draft=group.draftSchedule && schedules.get(plan);
    const shared = state?.shared ?? (group.store ? storedBlocks(group.store, prefixLength) : Math.min(prefixBlocks, group.blocks));
    const blocks = draft?.second ? draftCounts(group,draft,prefixLength,requests,classes) :
      state?.count ?? requests * BigInt(group.blocks) - repeated * BigInt(shared);
    totalKeys += blocks * BigInt(group.variants.length);
    if (totalKeys > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    result.push(Number(blocks));
  }
  return result;
}
