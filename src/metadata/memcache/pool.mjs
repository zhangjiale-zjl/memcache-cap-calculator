import {byteCount} from "../abi.mjs";

// Price physical PoolKeys and distribute DRAM capacity in whole allocations.
export function createDramPoolBudget(memCache, align) {
  const enc = new TextEncoder();
  const hash = "0".repeat(64);

  function keyMetadata(modelName,t,g,head,dcp,multiple){
    const h=g.owner??head;
    const key=t.lw?modelName+(multiple?"@"+g.id:"")+(t.pp>1?"@pp"+g.stage:"")+"@"+hash+"@"+h:
      modelName+"@dcp:"+dcp+"@head_or_tp_rank:"+h+"@pp_rank:"+g.stage+"@group:"+g.id+"@cache_role:kv@cache_family:"+g.family+"@"+hash;
    const length=enc.encode(key).length;
    return {key,length,...memCache.perKey(length)};
  }
  function priceGroups(modelName,t,groups){
    // The connector marks mixed CP spans when the draft is not DCP-sharded.
    if (!t.lw && t.dcp>1 && groups.some(g=>g.draftTail)) modelName+="@cp-span-v2";
    const multi=new Set(groups.map(g=>g.id)).size>1;
    return groups.map(g=>{
      if (g.cacheable === false) return {...g,net:0,region:0,alloc:0,variants:[],count:0};
      const join=!!t.lw&&g.dcp>1&&g.heads===1;
      const value=join?align(g.bytes,2 ** 21)*g.dcp:g.bytes;
      const variants=[];
      for(let h=0;h<g.heads;h++)for(let d=0;d<(join?1:g.dcp);d++)variants.push(keyMetadata(modelName,t,g,h,d,multi));
      return {...g,net:g.bytes*(join?g.dcp:1),region:value,alloc:align(value),variants,count:g.blocks*variants.length};
    });
  }
  function scalePool(gs,budget,weights=gs.map(g=>g.count)){
    const ref=gs.reduce((s,g,i)=>s+BigInt(weights[i])*BigInt(g.alloc),0n);
    if(!ref)return {nums:gs.map(()=>0),used:0,meta:0,local:0,keys:0};
    const big=BigInt(budget);
    const nums=weights.map(n=>Number(big*BigInt(n)/ref));
    const allocations=gs.map(g=>BigInt(g.alloc));
    let used=allocations.reduce((s,alloc,i)=>s+BigInt(nums[i])*alloc,0n);
    const residual=weights.map((n,i)=>({i,rem:big*BigInt(n)%ref})).filter(x=>x.rem>0n).sort((a,b)=>a.rem===b.rem?a.i-b.i:a.rem>b.rem?-1:1);
    for (const {i} of residual) {
      if (used + allocations[i] <= big) {
        used += allocations[i];
        nums[i]++;
      }
    }
    let meta=BigInt(memCache.fixedMeta),local=BigInt(memCache.fixedLocal);
    gs.forEach((g,i) => {
      const n=g.variants.length;
      g.variants.forEach((v,j) => {
        const copies=BigInt(Math.floor(nums[i]/n)+Number(j<nums[i]%n));
        meta+=copies*BigInt(v.meta);
        local+=copies*BigInt(v.local);
      });
    });
    return {nums,used:byteCount(used),meta:byteCount(meta),local:byteCount(local),keys:nums.reduce((a,b)=>a+b,0)};
  }

  return {priceGroups, scalePool};
}
