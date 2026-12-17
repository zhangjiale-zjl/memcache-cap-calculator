import catalog from "../src/kv-cache/models.json" with {type:"json"};
import {align, effectiveBlock, indexFormats, layouts, makeGroups, addExternalDraft} from "../src/kv-cache/layout.mjs";
import {createBudgetAbi, compileOwnership} from "../src/metadata/abi.mjs";
import {versions} from "../src/metadata/index.mjs";
import {createMemcacheBudget} from "../src/metadata/memcache/budget.mjs";
import {createDramPoolBudget} from "../src/metadata/memcache/pool.mjs";
import {datasetBlocksPerShard} from "../src/kv-cache/dataset.mjs";

export const K=1024, MiB=K*K, fp32=4, bf16=2, tp8=8, step=8*K, prompt=32*K;
export const glm="GLM-5.3-Flash", kimi="Kimi-K3", k31="Kimi-K3.1-Pro", qsa="Qwen3.8-Flash-Next";
export const hybrids=catalog.filter(p=>p.kernel!=null);
export const pools=versions.map(v=>{
  const abi=createBudgetAbi(v.memcacheProfile);
  return createDramPoolBudget(createMemcacheBudget(compileOwnership(v.metaServiceLayout,abi),
    compileOwnership(v.localServiceLayout,abi)),align);
});

export function layout(name,opts={},pool=pools[0]){
  const p=hybrids.find(p=>p.name===name);
  const profile=opts.preset===undefined?{}:p.poolProfiles[opts.preset];
  const k=opts.tokens??profile.tokens??0;
  const draft=k?{...p.speculative,tokens:k}:null;
  const t={tp:tp8,pp:1,pcp:1,dcp:1,lw:0,kvpp:0,dtype:"bf16",ssm:fp32,T:prompt,block:128,
    ...profile,maxNumBatchedTokens:profile.budget??step,retentionInterval:profile.retention,
    ...opts,draft,k,method:draft?.method??"none"};
  t.idx??=indexFormats(p,t.dtype)[0];
  const requested=t.block;
  t.block=effectiveBlock(p,t,requested);
  const raw=makeGroups(p,t);
  addExternalDraft(p,t,raw);
  const groups=pool.priceGroups(layouts[p.name]?.model??name,t,raw);
  const states=groups.filter(g=>g.state);
  const plan=states[0].schedule;
  function totals(data){
    const blocks=data?datasetBlocksPerShard(groups,t.T,data):groups.map(g=>g.blocks);
    const keys=blocks.map((b,i)=>b*groups[i].variants.length);
    const sum=field=>keys.reduce((n,count,i)=>n+BigInt(count)*BigInt(groups[i][field]),0n);
    return {keys,count:keys.reduce((s,x)=>s+x,0),net:sum("net"),alloc:sum("alloc")};
  }
  return {p,t,requested,groups,states,plan,totals};
}
export const twoRequests={requestCount:2,reuseInterval:1,prefixPercent:50};
export const example={T:25602,tokens:3,retentionInterval:null};
