import test from "node:test";
import assert from "node:assert/strict";
import {K,MiB,glm,kimi,k31,qsa,example,layout,hybrids,pools,twoRequests} from "./state-helpers.mjs";
import {stateDataset, stateSchedule} from "../src/kv-cache/state.mjs";
import {datasetBlocksPerShard} from "../src/kv-cache/dataset.mjs";

const pct=100, quarter=25, requests=4;
const counter={...twoRequests,prefixPercent:quarter};
const intervals=[1,3,requests,requests+1];

// Small request oracle. Enumerate each physical variant and its exact digest
// boundary. No proportional sharing or production prefix-count helper.
function endpoints(g) {
  if(g.schedule)return g.schedule.stored;
  const {limit,period,width,ranges,span,partialHash}=g.store;
  const positions=[];
  for(let i=0;i<limit;i++){
    if((period && (i%period)>=period-width) || ranges.some(([l,r])=>i>=l&&i<r))positions.push((i+1)*span);
  }
  if(partialHash)positions.push(partialHash);
  return positions;
}

function enumerate(groups,meta) {
  const all=new Set();
  const counts=groups.map(()=>0);
  for(const [i,g] of groups.entries()){
    const ahead=(g.schedule??g.store).lookahead;
    const ends=endpoints(g);
    for(let r=0;r<meta.requestCount;r++){
      const id=r%meta.reuseInterval;
      for(const end of ends){
        const suffix=end+ahead>meta.prefixTokens?"req"+r:"prefix"+id;
        for(const variant of g.variants){
          const key=variant.key+"|"+suffix+"|"+end;
          if(!all.has(key))counts[i]++;
          all.add(key);
        }
      }
    }
  }
  return counts;
}

test("GLM 共享前缀 6400 token 的哈希前瞻与状态独立去重",()=>{
  const {totals,plan}=layout(glm,example);
  assert.deepEqual(plan.stored,[7680,15360,23040,25600]);
  assert.equal(totals().count,136);
  const result=totals(counter);
  assert.deepEqual(result.keys,[71,64,64,64]);
  assert.equal(result.count,263);
  assert.equal(result.alloc,BigInt(1730.28125*MiB));
  const off=layout(glm,{...example,tokens:0});
  assert.deepEqual(off.totals(counter).keys,[70,64,64,64]);
  for(const [prefix,shared] of [[6400,0],[7680,0],[7681,1],[10000,1],[17000,2]]){
    assert.equal(stateDataset(plan,prefix,2n,1n).shared,shared);
  }
});

test("每类模型按分组、分片和实际哈希位置逐 Key 枚举",()=>{
  for(const p of hybrids){
    const config={...example,tokens:p.speculative.tokens,T:16*K};
    if(p.name===k31)Object.assign(config,{block:K,lw:0});
    const {groups,t,plan,totals}=layout(p.name,config);
    const edges=[0,quarter,50,75,pct].map(percent=>Math.floor(t.T*percent/pct));
    for(const pos of [t.block,plan.stored[0]])if(pos)edges.push(pos-1,pos,pos+1);
    for(const prefixTokens of edges)for(const reuseInterval of intervals){
      const meta={requestCount:requests,reuseInterval,prefixTokens};
      assert.deepEqual(totals(meta).keys,enumerate(groups,meta),p.name+" P="+prefixTokens);
    }
    assert.equal(totals({...counter,prefixPercent:pct}).count,totals().count);
  }
});

test("已知分叉与续算改变后续状态位置，常规 KV 保持独立去重",()=>{
  const x=layout(glm,{...example,resume:true});
  const {plan}=x;
  const warm=stateDataset(plan,6400,4n,1n);
  const second=[5760,13440,21120,25600];
  assert.deepEqual(warm.second.stored,second);
  assert.equal(warm.from,0);
  assert.equal(warm.added,1);
  assert.equal(x.totals(counter).keys[0],71);
  const set=new Set();
  for(const [i,positions] of [plan.stored,second,second,second].entries()){
    for(const pos of positions)set.add(pos<=6399?String(pos):pos+"-"+i);
  }
  assert.equal(warm.count,BigInt(set.size));
  const partial=layout(kimi,{prefixMatchUnit:512,block:K,resume:true,sharedCheckpoint:true});
  const branch=stateDataset(partial.plan,6656,4n,1n);
  assert.equal(branch.junction,6656);
  assert.ok(branch.second.stored.includes(6656));
  assert.ok(!branch.steady.stored.includes(6656));
  const continuation=stateSchedule({...plan.config,start:plan.stored[0]});
  assert.deepEqual(continuation.stored,plan.stored.slice(1));
});

test("去重后的状态和 KV 比例传递到两套元数据基线和大容量池",()=>{
  const budget=1000n*(1n<<50n);
  for(const pool of pools)for(const p of [glm,kimi,k31,qsa]){
    const {groups,totals,t}=layout(p,{block:K,retentionInterval:null,T:16*K},pool);
    const cold=pool.scalePool(groups,budget);
    const weights=totals({...twoRequests,prefixPercent:quarter,requestCount:10**10}).keys;
    const mixed=pool.scalePool(groups,budget,weights);
    assert.notEqual(mixed.meta,cold.meta);
    assert.ok(BigInt(mixed.used)<=budget);
    assert.equal(BigInt(mixed.used),groups.reduce((s,g,i)=>s+BigInt(g.alloc)*BigInt(mixed.nums[i]),0n));
    assert.equal(datasetBlocksPerShard(groups,t.T,{...counter,requestCount:Number.MAX_SAFE_INTEGER}),null);
  }
});
