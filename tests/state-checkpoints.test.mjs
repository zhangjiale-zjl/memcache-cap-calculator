import test from "node:test";
import assert from "node:assert/strict";
import {K,MiB,fp32,bf16,tp8,prompt,glm,kimi,k31,qsa,hybrids,layout,pools,twoRequests} from "./state-helpers.mjs";
import {stateSchedule} from "../src/kv-cache/state.mjs";
import {indexFormats} from "../src/kv-cache/layout.mjs";

const glmB=640,mtp=3,mtp5=5,pp2=2,pcp16=16,KiB=K;
const batch4=4*K,batch8=8*K,batch16=16*K;
const coordinates=r=>r.runs.flatMap(run=>Array.from({length:run.count},(_,i)=>run.first+run.step*i));
const copies=states=>states.reduce((sum,g)=>sum+g.variants.length,0);
const snapshot=states=>states.reduce((sum,g)=>sum+g.net*g.variants.length,0);

test("GLM 原生 KDA 按实际调度端点写出，KPool Tail 不生成物理 Key",()=>{
  const dense={tokens:mtp,retentionInterval:null};
  const {t,p,groups,states,plan,totals}=layout(glm,dense);
  assert.deepEqual(indexFormats(p,"bf16"),["bf16","int8","fp8"]);
  assert.equal(t.block,glmB);
  assert.deepEqual(groups.map(g=>[g.id,g.label,g.net]),[
    [0,"MLA + KPool Indexer + MTP · 1 层",8355840],[2,"KDA · 12 层",6733824],
    [3,"KDA · 11 层",6172672],[4,"KDA · 11 层",6172672]]);
  assert.equal(copies(states),24);
  assert.equal(snapshot(states)/MiB,145.5625);
  const expected=[7680,15360,23040,30720,32640];
  assert.deepEqual(plan.stored,expected);
  assert.deepEqual(coordinates(plan),[...expected,prompt]);
  assert.deepEqual(totals().keys,[51,40,40,40]);
  assert.equal(totals().count,171);
  assert.equal(totals().alloc,BigInt(1134.21875*MiB));
  const larger=layout(glm,{...dense,maxNumBatchedTokens:batch16});
  assert.deepEqual(larger.plan.stored,[16000,32000,32640]);
  assert.equal(larger.totals().count,123);
  assert.equal(larger.totals().alloc,BigInt(843.09375*MiB));
  for(const [idx,row] of [["bf16",256],["int8",130],["fp8",132]]){
    const {groups}=layout(glm,{...dense,idx});
    assert.equal(groups[0].net,12*glmB*(1024+row/4));
  }
});

test("GLM 池化典配、GVA 中间页、PCP 后缀和元数据版本隔离",()=>{
  for(const pool of pools){
    const a=layout(glm,{preset:0},pool), b=layout(glm,{preset:1},pool);
    assert.equal(a.t.pcp,pcp16);
    assert.equal(a.t.block,384);
    assert.equal(a.totals().count,133);
    assert.deepEqual(a.plan.stored,[32640]);
    const dense=layout(glm,{preset:0,retentionInterval:null},pool);
    assert.deepEqual(dense.plan.stored,[16128,32256,32640]);
    assert.equal(dense.totals().count,229);
    assert.equal(dense.totals().alloc,BigInt(454.0078125*MiB));
    assert.equal(b.t.k,mtp5);
    assert.equal(b.t.block,1152);
    assert.equal(b.totals().count,52);
    assert.deepEqual(b.plan.stored,[32256]);
    assert.equal(copies(b.states),24);
    assert.match(b.states[0].variants.at(-1).key,/@pcp_size:8@pcp_rank:7$/);
    const c=layout(glm,{preset:1,maxNumBatchedTokens:batch8});
    assert.ok(c.plan.stored.length>c.plan.retained.length);
    const noDraft=layout(glm,{preset:1,tokens:0});
    assert.ok(noDraft.states[0].state.conv<b.states[0].state.conv);
    assert.equal(noDraft.states[0].state.temporal,b.states[0].state.temporal);
  }
});

test("Kimi 原生 KDA、CoW 尾页和普通 GVA 的入池资格",()=>{
  const base={block:512};
  const {t,states}=layout(kimi,base);
  assert.equal(t.block,K);
  assert.equal(states[0].state.bytes,814080);
  assert.equal(snapshot(states)/MiB,428.5546875);
  assert.deepEqual(states.map(g=>g.state.layers),[23,23,23]);
  for(const T of [batch8,batch16,prompt])for(const maxNumBatchedTokens of [batch4,batch8,batch16]){
    const sparse=layout(kimi,{...base,T,maxNumBatchedTokens});
    assert.deepEqual(sparse.plan.stored,[T-K,T]);
    const dense=layout(kimi,{...base,T,maxNumBatchedTokens,retentionInterval:null});
    const ends=[];
    for(let end=maxNumBatchedTokens;end<T-K;end+=maxNumBatchedTokens)ends.push(end);
    assert.deepEqual(dense.plan.stored,[...ends,T-K,T]);
  }
  const partial={...base,T:6657,prefixMatchUnit:512,maxNumBatchedTokens:batch4};
  const bulk=layout(kimi,partial),gva=layout(kimi,{...partial,lw:1});
  assert.deepEqual(bulk.plan.stored,[6144,6656]);
  assert.equal(bulk.groups[0].store.partialHash,6656);
  assert.deepEqual(gva.plan.stored,[4096,6144]);
  assert.ok(gva.plan.localOnly.includes(6656));
  assert.throws(()=>layout(kimi,{...partial,prefixMatchUnit:500}),/整除/);
  assert.throws(()=>layout(kimi,{...partial,retentionInterval:K}),/循环状态/);
});

test("Kimi-K3.1-Pro 按分组分开统计 DSpark、KDA、MLA 和 DCP 物理 Key",()=>{
  for(const preset of [0,1]){
    const {groups,states,t}=layout(k31,{preset});
    assert.equal(t.pcp,t.dcp);
    assert.equal(copies(states),states.length*t.pcp);
    assert.equal(groups[0].span,12288);
    assert.equal(groups[0].variants.length,t.dcp);
    assert.match(groups[0].variants.at(-1).key,/@layout:memcache-cp-v2:\w{64}@dcp_size:/);
    assert.ok(states.every(g=>g.variants.every(v=>v.key.includes("@pcp_rank:")&&!v.key.includes("@dcp_rank:"))));
    assert.equal(groups.at(-1).span,128);
    assert.equal(groups.at(-1).blocks,0);
  }
  const {groups,plan}=layout(k31,{tp:tp8,block:K,tokens:mtp});
  assert.equal(groups[0].blocks,33);
  assert.deepEqual(plan.stored,[32640,32768]);
  assert.equal(groups.at(-1).blocks,16);
  assert.equal(groups.at(-1).net,320*KiB);
});

test("全部 GDN 模型和独立 PLE 物理页",()=>{
  for(const p of hybrids.filter(p=>!p.latent)){
    for(const tokens of [0,...p.speculative.choices])for(const ssm of [bf16,fp32])
      for(const tp of [1,tp8])for(const pp of [1,pp2])for(const retentionInterval of [null,0]){
        const pcp=p.kind==="qsa"?pp2:1;
        const {states,t,plan,totals}=layout(p.name,{tokens,ssm,tp,pp,pcp,retentionInterval,maxNumBatchedTokens:batch4});
        const gdn=states.filter(g=>g.state.type==="GDN");
        assert.equal(gdn.reduce((n,g)=>n+g.state.layers,0),p.L-p.full.length);
        assert.equal(gdn[0].state.temporal*tp*pcp,p.vh*p.vd*p.kd*ssm);
        assert.equal(gdn[0].state.conv*tp*pcp,(p.kernel-1+tokens)*(2*p.kh*p.kd+p.vh*p.vd)*p.convBytes);
        assert.ok(plan.stored.every(x=>x%t.block===0 && x+plan.lookahead<=t.T));
        assert.ok(totals(twoRequests).alloc>=totals().alloc);
      }
  }
  const {groups,plan,totals}=layout(qsa,{preset:0});
  const ple=groups.filter(g=>g.state?.type==="PLE");
  assert.equal(ple.length,1);
  assert.equal(ple[0].net,245760);
  assert.equal(ple[0].variants.length,pp2);
  assert.notEqual(ple[0].schedule,plan);
  assert.deepEqual(ple[0].schedule.stored,[32256]);
  assert.equal(totals(twoRequests).keys[groups.indexOf(ple[0])],4);
  assert.ok(groups.every(g=>g.id!==4));
});

test("内部导出、短序列、非完整末页和极小预算",()=>{
  const base={block:K,length:batch8,budget:batch4,interval:null};
  assert.deepEqual(stateSchedule({...base,internalAlignment:64}).stored,[3072,4096,7168,8192]);
  assert.deepEqual(stateSchedule({...base,length:K-1}).stored,[]);
  assert.deepEqual(stateSchedule({...base,length:K,lookahead:1}).stored,[]);
  assert.deepEqual(stateSchedule({...base,length:K}).stored,[K]);
  const large=stateSchedule({...base,length:16*MiB,budget:1});
  assert.equal(large.stored.length,large.config.length/K);
  assert.ok(large.runs.length<10);
});
