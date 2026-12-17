import test from "node:test";
import assert from "node:assert/strict";
import models from "../src/kv-cache/models.json" with {type:"json"};
import {align,makeGroups,addExternalDraft,effectiveBlock,indexFormats,mainFormats,layouts,
  modelCapabilities,parallelSizesUpTo,pcpSizesFor,dcpSizesFor,stateful,isV4,mla,sharedAttention,
  supportsDraft} from "../src/kv-cache/layout.mjs";
import {storePlan,storedBlocks} from "../src/kv-cache/retention.mjs";
import {datasetBlocksPerShard} from "../src/kv-cache/dataset.mjs";
import {versions} from "../src/metadata/index.mjs";
import {createBudgetAbi,compileOwnership} from "../src/metadata/abi.mjs";
import {createMemcacheBudget} from "../src/metadata/memcache/budget.mjs";
import {createDramPoolBudget} from "../src/metadata/memcache/pool.mjs";

const KiB=1024, MiB=KiB**2, PiB=BigInt(KiB)**5n;
const flash="DeepSeek-V4-Flash", kimi="Kimi-K3.1-Pro", mini="MiniMax-M3.1-Flash";
const targets=models.filter(p=>p.window || p.speculative?.window);
const pools=versions.map(v=>{
  const abi=createBudgetAbi(v.memcacheProfile);
  return createDramPoolBudget(createMemcacheBudget(compileOwnership(v.metaServiceLayout,abi),
    compileOwnership(v.localServiceLayout,abi)),align);
});
function groups(name,opts={},pool=pools[0]){
  const p=models.find(m=>m.name===name);
  const draft=opts.spec ? p.speculative : null;
  const t={T:32768,block:128,dtype:"bf16",ssm:4,tp:8,pp:1,pcp:1,dcp:1,lw:0,checkpoints:4,
    ...opts,draft,k:draft?.tokens??0,method:draft?.method??"none"};
  t.idx??=indexFormats(p,t.dtype)[0];
  t.block=effectiveBlock(p,t,t.block);
  const raw=makeGroups(p,t);
  addExternalDraft(p,t,raw);
  return pool.priceGroups(layouts[p.name]?.model??p.name,t,raw);
}
const total=(gs,field)=>gs.reduce((s,g)=>s+g.count*g[field],0);
const dataset=(gs,T,prefixPercent=50,requestCount=2,reuseInterval=1)=>
  datasetBlocksPerShard(gs,T,{requestCount,reuseInterval,prefixPercent});
const indices=plan=>Array.from({length:plan.limit},(_,i)=>i).filter(i=>
  storedBlocks(plan,(i+1)*plan.span+plan.lookahead)>storedBlocks(plan,i*plan.span+plan.lookahead));

test("全量 PUT、滑窗恢复与前缀去重分别计数",()=>{
  const length=16384,span=1024,window=4096;
  const store=storePlan({length,span,window,alignment:span,interval:null});
  const blocks=storedBlocks(store,length);
  assert.equal(blocks,16);
  assert.equal(Math.ceil((window-1)/span),4);
  assert.deepEqual(dataset([{store,span,blocks,variants:[{}]}],length),[24]);
  for (const [T,count] of [[1,0],[1024,1],[2048,2],[4096,4],[4199,4],[16384,5],[16385,4]]) {
    assert.equal(storedBlocks(storePlan({length:T,span,alignment:span,window}),T),count);
  }
});

test("离散窗口、重叠窗口和未对齐末块按真实位置求并集",()=>{
  const length=2048,span=128,alignment=512;
  const plan=(interval,window=250)=>storePlan({length,span,alignment,window,interval});
  assert.deepEqual(indices(plan(0)),[10,11,14,15]);
  assert.deepEqual(indices(plan(null)),[2,3,6,7,10,11,14,15]);
  assert.deepEqual(indices(plan(1024)),[6,7,10,11,14,15]);
  assert.deepEqual(indices(plan(0,660)),[6,7,8,9,10,11,12,13,14,15]);
  assert.equal(storedBlocks(plan(null),3*span),1);
  assert.equal(storedBlocks(plan(null),5*span),2);
  assert.equal(storedBlocks(plan(null,257),length),8);
  assert.throws(()=>plan(640),/512/);
  const store=plan(1024), g={store,blocks:6,span,variants:[{}]};
  for(const [pct,expected] of [[0,30],[50,24],[90,18],[100,12]]){
    assert.deepEqual(dataset([g],length,pct,5,2),[expected]);
    assert.deepEqual(dataset([g],length,pct,5,9),[30]);
  }
});

test("V4 全组联合对齐并截断 MTP 的未完成哈希，混合 Key 只计一次",()=>{
  assert.equal(targets.length,8);
  for(const p of targets.filter(p=>p.kind==="v4")){
    for(const block of [32,64,128]) for(const T of [8192,16384,32768,65536,131072]){
      for(const spec of [false,true]){
        const gs=groups(p.name,{block,T,spec});
        const lookahead=spec && p.speculative.method==="mtp" ? 1 : 0;
        const a=block*128;
        const ends=Math.floor((T-lookahead)/a);
        assert.ok(gs.every(g=>g.store.alignment===a && g.store.lookahead===lookahead));
        assert.equal(gs[0].blocks,32*ends);
        assert.equal(gs[1].blocks,ends);
        const windows=gs.filter(g=>g.span===block);
        assert.equal(windows.length,2);
        assert.equal(windows[0].blocks,Math.min(ends,2-lookahead)*(128/block));
        assert.equal(windows[0].blocks,windows[1].blocks);
        assert.equal(windows[0].net+windows[1].net,(p.L+(spec?p.speculative.layers:0))*block*1024);
      }
    }
  }
  const base=groups(flash),mtp=groups(flash,{spec:true});
  assert.deepEqual(base.map(g=>g.count),[64,2,2,2,2,8]);
  assert.deepEqual(mtp.map(g=>g.count),[32,1,1,1,1,4]);
  assert.equal(total(mtp,"net"),119857152);
  assert.equal(total(mtp,"alloc"),119947264);
  assert.deepEqual(dataset(base,32768),[96,3,3,3,3,12]);
  assert.deepEqual(dataset(mtp,32768),[33,2,2,2,2,5]);
  assert.deepEqual(dataset(mtp,32768,100),mtp.map(g=>g.blocks));
  assert.equal(groups(flash,{T:131072,retentionInterval:null})[2].blocks,8);
  assert.equal(groups(flash,{T:131072})[2].blocks,2);
  assert.equal(groups(flash,{T:131072,retentionInterval:65536})[2].blocks,3);
  assert.deepEqual(groups(flash,{dtype:"tq",spec:true}).map(g=>g.span),
    [512,16384,16384,16384,128,128,128,128,128,128,8,8,8,32,32,32]);
});

test("V4.1 有界回放同时排除主模型和 DSpark，长程组保留共享源层",()=>{
  for(const p of targets.filter(p=>p.kind==="v41")){
    for(const T of [16384,32768,65536,131072]) for(const spec of [false,true])
      for(const [dtype,row,long] of [["bf16",1024,369280],["packed",544,132864],["flashmla",528,122624]]){
        const opts={T,dtype,spec,tp:1};
        const gs=groups(p.name,opts);
        assert.equal(gs[0].net,long);
        assert.equal(gs[0].blocks,T/128);
        assert.ok(gs.slice(1).every(g=>!g.blocks && !g.count && !g.net && !g.alloc && !g.variants.length));
        for(const [retentionInterval,n] of [[0,2],[null,T/128],[4096,T/4096+1]]){
          const active=groups(p.name,{...opts,boundedReplay:false,retentionInterval});
          assert.equal(active.length,spec?12:11);
          assert.ok(active.slice(1).every(g=>g.count===n));
          assert.equal(total(active.slice(1),"net"),(spec?43:40)*n*128*row);
        }
      }
  }
});

test("DSpark 草稿的原生块、页统一、空块和 GVA 候选 Key",()=>{
  const opts={block:1024,spec:true,tp:4,T:16384};
  const gs=groups(mini,opts);
  assert.deepEqual(gs.map(g=>g.span),[2048,1024,1024]);
  const draft=gs.at(-1);
  assert.deepEqual([draft.blocks,draft.count,draft.net,draft.count*draft.net],[4,16,2.5*MiB,40*MiB]);
  assert.deepEqual(dataset(gs,opts.T),[12,24,8]);
  for(const [prefillStep,blocks] of [[2048,16],[8192,10],[16384,5]]){
    const dense={...opts,retentionInterval:null,prefillStep};
    assert.equal(groups(mini,dense).at(-1).blocks,blocks);
    assert.equal(groups(mini,{...dense,lw:1}).at(-1).blocks,16);
  }
  for(const tp of [4,8]) for (const lw of [0,1]) for (const block of [128,768,1024]){
    const config={tp,lw,block,spec:true};
    const draft=groups(kimi,config).at(-1);
    assert.equal(draft.span,128);
    assert.equal(draft.net,5*128*2*(16/tp)*64*2);
    assert.equal(draft.variants.length,1);
    assert.ok(!groups(kimi,{...config,spec:false}).some(g=>g.window));
    assert.throws(()=>groups(kimi,{...config,retentionInterval:32768}),/循环状态/);
  }
  const k=groups(kimi,{spec:true,block:1024});
  assert.equal(k[0].store.partialHash,32640);
  assert.equal(k[0].blocks,33);
  assert.equal(k.at(-1).blocks,16);
  assert.equal(groups(kimi,{spec:true,block:1024,lw:1})[0].blocks,32);
  assert.equal(groups(kimi,{spec:true,block:1024,dcp:8}).at(-1).variants.length,8);
});

test("两套元数据基线使用相同位置集合，超大数据集和容量按整字节缩放",()=>{
  for(const pool of pools){
    const gs=groups(flash,{spec:true},pool);
    const weights=dataset(gs,32768,50,1000000000000,7);
    assert.ok(weights.every(Number.isSafeInteger));
    assert.equal(dataset(gs,32768,0,Number.MAX_SAFE_INTEGER,1),null);
    for(const capacity of [100n*(1n<<40n),100n*PiB,1000n*PiB]){
      const result=pool.scalePool(gs,capacity,weights);
      assert.ok(BigInt(result.used)<=capacity && result.keys>0);
      assert.equal(BigInt(result.used),gs.reduce((s,g,i)=>s+BigInt(g.alloc)*BigInt(result.nums[i]),0n));
    }
    assert.equal(pool.scalePool(groups(flash,{T:8192},pool),PiB).keys,0);
  }
});

test("可选模型、并行组合及 SWA 精度的缓存组均可定价和去重",context=>{
  let checked=0;
  const names=new Set();
  for(const p of models){
    const formats=targets.includes(p) ? mainFormats(p) : ["bf16"];
    for(const dtype of formats){
      const caps=modelCapabilities(p,dtype);
      const paths=[0,1].filter(lw=>(lw ? caps.lw : caps.pool)!=="no");
      const tps=parallelSizesUpTo(caps.tp==="no"?1:Math.min(16,p.q,p.tpLimit??16));
      const pps=parallelSizesUpTo(caps.pp==="no"?1:p.L);
      for(const lw of paths) for(const tp of tps){
        if(p.q%tp || (!mla(p) && !isV4(p) && p.h%tp && tp%p.h))continue;
        if(stateful(p) && (p.kh%tp || p.vh%tp))continue;
        for(const pcp of pcpSizesFor(p,tp,caps,lw)){
          const dcpAllowed=caps.dcp!=="no" && (sharedAttention(p)||p.kind==="kimiSfa"||(p.kind==="kimi"&&pcp===1));
          const degrees=dcpAllowed?dcpSizesFor(tp,pcp,["sfa","kimiSfa"].includes(p.kind)):[1];
          const combinations=degrees.map(dcp=>({dcp,kvpp:0}));
          if(sharedAttention(p)&&!lw&&caps.kvpp!=="no"&&tp*pcp>1) combinations.push({dcp:1,kvpp:tp*pcp});
          for(const {dcp,kvpp} of combinations) for(const pp of pps){
            for(const spec of supportsDraft(p.speculative,tp,caps)?[false,true]:[false]){
              const opts={tp,pp,pcp,dcp,kvpp,lw,spec,dtype,T:131072,boundedReplay:false};
              const gs=groups(p.name,opts);
              assert.ok(gs.length && gs.every(g=>Number.isSafeInteger(g.net)&&g.alloc>=g.net&&
                g.alloc%4096===0 && g.count===g.blocks*g.variants.length),p.name);
              const counts=dataset(gs,opts.T,90,137,9);
              assert.ok(counts.every((n,i)=>n>=gs[i].blocks*9 && n<=gs[i].blocks*137),p.name);
              names.add(p.name);
              checked++;
            }
          }
        }
      }
    }
  }
  assert.equal(names.size,26);
  context.diagnostic(names.size+" 个模型，共 "+checked+" 种组合");
});
