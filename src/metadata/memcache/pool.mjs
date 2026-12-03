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
    const multi=new Set(groups.map(g=>g.id)).size>1;
    return groups.map(g=>{
      const join=!!t.lw&&g.dcp>1&&g.heads===1;
      const value=join?align(g.bytes,2 ** 21)*g.dcp:g.bytes;
      const variants=[];
      for(let h=0;h<g.heads;h++)for(let d=0;d<(join?1:g.dcp);d++)variants.push(keyMetadata(modelName,t,g,h,d,multi));
      return {...g,net:g.bytes*(join?g.dcp:1),region:value,alloc:align(value),variants,count:g.blocks*variants.length};
    });
  }
  function scalePool(gs,budget){
    const base=gs.reduce((s,g)=>s+g.count*g.alloc,0);
    if(!base)return null;
    if(!Number.isSafeInteger(base))throw Error("组表总字节数超出安全整数范围，请缩小参考负载。");
    const big=BigInt(budget),ref=BigInt(base);
    const nums=gs.map(g=>Number(big*BigInt(g.count)/ref));
    let used=gs.reduce((s,g,i)=>s+nums[i]*g.alloc,0);
    const residual=gs.map((g,i)=>({i,rem:big*BigInt(g.count)%ref})).filter(x=>x.rem>0n).sort((a,b)=>a.rem===b.rem?a.i-b.i:a.rem>b.rem?-1:1);
    for(const {i} of residual){if(used+gs[i].alloc<=budget){used+=gs[i].alloc;nums[i]++;}}
    let meta=memCache.fixedMeta,local=memCache.fixedLocal;
    gs.forEach((g,i)=>{const n=g.variants.length;g.variants.forEach((v,j)=>{const copies=Math.floor(nums[i]/n)+Number(j<nums[i]%n);meta+=copies*v.meta;local+=copies*v.local;});});
    return {nums,used,meta,local,keys:nums.reduce((a,b)=>a+b,0)};
  }

  return {priceGroups, scalePool};
}
