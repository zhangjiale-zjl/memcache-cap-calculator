import test from "node:test";
import assert from "node:assert/strict";
import models from "../src/kv-cache/models.json" with {type:"json"};
import baseline from "./fixtures/group-sizes.json" with {type:"json"};
import {align, layouts, isV4, indexFormats, effectiveBlock, makeGroups, addExternalDraft, groupTitle} from "../src/kv-cache/layout.mjs";
import {versions} from "../src/metadata/index.mjs";
import {createBudgetAbi, compileOwnership} from "../src/metadata/abi.mjs";
import {createMemcacheBudget} from "../src/metadata/memcache/budget.mjs";
import {createDramPoolBudget} from "../src/metadata/memcache/pool.mjs";

const byName = name => models.find(p => p.name === name);
const defaultTopology = {tp:8, pp:1, pcp:1, dcp:1, kvpp:0, lw:0, dtype:"bf16", T:32768};
const blockTokens = 1024, compressedBlockTokens = 128, fixedStateBlock = 8192;
const bf16 = 2, fp32 = 4, twoStages = 2, fineStages = 32, owners = 16;
function layout(model, overrides = {}) {
  const p = typeof model === "string" ? byName(model) : model;
  const {draft = null, block = isV4(p) ? compressedBlockTokens : blockTokens} = overrides;
  const t = {...defaultTopology, ssm:p.stateBytes ?? 0, ...overrides, draft,
    method:draft?.method ?? "none", k:draft?.tokens ?? 0};
  t.idx ??= indexFormats(p,t.dtype)[0];
  t.block = effectiveBlock(p, t, block);
  const groups = makeGroups(p,t);
  addExternalDraft(p,t,groups);
  return {groups,t};
}
const labels = (p, params) => layout(p,params).groups.map(g => g.label);
const withDraft = (p, params) => ({draft:byName(p).speculative, ...params});
function pool(version) {
  const abi = createBudgetAbi(version.memcacheProfile);
  const budget = createMemcacheBudget(compileOwnership(version.metaServiceLayout,abi),
    compileOwnership(version.localServiceLayout,abi));
  return createDramPoolBudget(budget,align);
}

test("所有模型和版本沿用相同的组序、有效字节、分配字节、物理 Key 数与 Key 长度", () => {
  // TP8/PP1, BF16, first index format, 32K tokens. Hidden models use the layout engine directly.
  assert.deepEqual(Object.keys(baseline).sort(),models.map(p=>p.name).sort());
  for (const version of versions) {
    const {priceGroups} = pool(version);
    for (const p of models) {
      for (const draft of [null,p.speculative]) {
        const {groups,t} = layout(p,{draft});
        const priced = priceGroups(layouts[p.name]?.model ?? p.name,t,groups);
        const sizes = priced.map(g=>[g.id,g.net,g.alloc,g.count,g.variants[0]?.length ?? 0]);
        const scenario = draft ? "draft" : "base";
        assert.deepEqual(sizes,baseline[p.name][scenario],version.id+" "+p.name+" "+scenario);
        assert.deepEqual(priced.map(groupTitle),groups.map(groupTitle));
        const annotated = groups.filter(g=>/MTP|DSpark|EAGLE3|DFlash/.test(g.label));
        assert.equal(annotated.length > 0,Boolean(draft),p.name);
        assert.ok(groups.every(g=>g.label && !g.label.includes("undefined")),p.name);
      }
    }
  }
});

test("两种入池路径的 Key 字符串、描述符和池预算独立于展示名称", () => {
  const dramBytes = 64n * (1n << 30n);
  for (const version of versions) {
    const {priceGroups,scalePool} = pool(version);
    for (const p of models) {
      const name = layouts[p.name]?.model ?? p.name;
      for (const lw of [0,1]) {
        const {groups,t} = layout(p,{lw,pp:twoStages,draft:p.speculative});
        const priced = priceGroups(name,t,groups);
        const physical = groups.map(({label,components,...shape})=>shape);
        const expected = priceGroups(name,t,physical);
        assert.deepEqual(priced.map(({label,components,...entry})=>entry),expected,p.name);
        assert.deepEqual(scalePool(priced,dramBytes),scalePool(expected,dramBytes),p.name);
      }
    }
  }
});

test("普通注意力按模型原始头数区分 MHA、MQA、GQA，MLA 使用共享缓存", () => {
  const dense = byName("Qwen3-32B");
  assert.deepEqual(labels({...dense,h:dense.q}),["MHA"]);
  assert.deepEqual(labels({...dense,h:1}),["MQA"]);
  for (const p of models.filter(p=>p.kind==="gqa")) {
    assert.deepEqual(labels(p),["GQA"]);
    assert.deepEqual(labels(p,{draft:p.speculative}),["GQA + EAGLE3 草稿 · 1 层"]);
  }
  assert.deepEqual(labels("DeepSeek-R1"),["MLA"]);
  assert.deepEqual(labels("DeepSeek-R1",withDraft("DeepSeek-R1")),["MLA + MTP · 1 层"]);
  const draft = {...dense.speculative,method:"dflash"};
  assert.deepEqual(labels(dense,{draft}),["GQA + DFlash 草稿 · 1 层"]);
  assert.deepEqual(labels(dense,{draft,dtype:"fp16"}),["GQA","DFlash 草稿 · 1 层"]);
});

test("混合模型的状态按组、按 PP 实际层数命名，保留非连续组号", () => {
  const kda = ["KDA · 23 层","KDA · 23 层","KDA · 23 层"];
  assert.deepEqual(labels("Kimi-K3"),["MLA",...kda]);
  assert.deepEqual(labels("Kimi-K3.1-Pro"),["MLA + Indexer",...kda]);
  assert.deepEqual(labels("GLM-5.3-Flash"),["MLA + KPool Indexer","KDA · 12 层","KDA · 11 层","KDA · 11 层"]);
  assert.deepEqual(labels("GLM-5.3-Flash",withDraft("GLM-5.3-Flash",{pp:twoStages})),[
    "MLA + KPool Indexer","KDA · 6 层","KDA · 6 层","KDA · 6 层",
    "MLA + KPool Indexer + MTP · 1 层","KDA · 6 层","KDA · 5 层","KDA · 5 层"
  ]);
  const qsa = byName("Qwen3.8-Flash-Next");
  assert.deepEqual(layout(qsa).groups.map(groupTitle),[
    "PP0 · 组0 QSA（GQA + Indexer）","PP0 · 组1 GDN · 12 层","PP0 · 组2 GDN · 12 层",
    "PP0 · 组3 GDN · 12 层","PP0 · 组5 PLE 卷积状态 · 1 层"
  ]);
  assert.equal(labels(qsa,{draft:qsa.speculative})[0],"QSA（GQA + Indexer） + MTP · 1 层");
  assert.equal(labels({...qsa,idx:[]})[0],"GQA");
  for (const p of models.filter(p=>p.kind==="gdn")) {
    const state = "GDN · "+p.full.length+" 层";
    assert.deepEqual(labels(p),["GQA",state,state,state],p.name);
    assert.equal(labels(p,{draft:p.speculative})[0],"GQA + MTP · 1 层",p.name);
  }
});

test("Kimi-K3 基准及固定有效块长下的 KDA、GDN 精度隔离", () => {
  const kimi = byName("Kimi-K3");
  const expectedBytes = [28311552,18723840,18723840,18723840];
  assert.equal(kimi.convBytes,bf16);
  assert.deepEqual(layout(kimi,{ssm:fp32}).groups.map(g=>g.bytes),expectedBytes);
  for (const p of models.filter(p=>p.kernel)) {
    const a = layout(p,{block:fixedStateBlock,ssm:fp32});
    const b = layout(p,{block:fixedStateBlock,ssm:bf16});
    assert.equal(a.t.block,fixedStateBlock);
    assert.equal(b.t.block,fixedStateBlock);
    assert.deepEqual(a.groups.map(groupTitle),b.groups.map(groupTitle));
    a.groups.forEach((g,i)=>{
      const recurrent = /^(KDA|GDN) ·/.test(g.label);
      assert.equal(g.bytes !== b.groups[i].bytes,recurrent,p.name+" "+g.label);
    });
  }
});

test("索引标签跟随 PP Stage、KVPP Owner 和实际索引字节", () => {
  for (const p of models.filter(p=>p.kind==="sfa")) {
    assert.deepEqual(labels(p),["MLA + Indexer"]);
    assert.deepEqual(labels({...p,indexDim:0}),["MLA"]);
    assert.deepEqual(labels(p,{draft:p.speculative}),["MLA + Indexer + MTP · 1 层"]);
  }
  for (const name of ["GLM-5.2","GLM-5.3"]) {
    const pp = layout(name,{pp:fineStages});
    const firstStages = ["PP0 · 组0 MLA + Indexer","PP1 · 组0 MLA + Indexer","PP2 · 组0 MLA"];
    assert.deepEqual(pp.groups.slice(0,firstStages.length).map(groupTitle),firstStages);
    const kvpp = layout(name,{tp:owners,pp:twoStages,kvpp:owners,idx:"int8"});
    const [indexed,plain] = kvpp.groups;
    assert.equal(groupTitle(indexed),"PP0 · 组0 MLA + Indexer · owner 0");
    assert.equal(groupTitle(plain),"PP0 · 组0 MLA · owner 1");
    assert.ok(indexed.bytes>plain.bytes);
  }
  const m3 = labels("MiniMax-M3",{pp:fineStages});
  assert.equal(m3[0],"GQA");
  assert.equal(m3.at(-1),"GQA + MSA Indexer");
  assert.ok(labels("MiniMax-M3.1-Flash",{pp:fineStages}).every(s=>s==="GQA + MSA Indexer"));
  assert.deepEqual(labels("MiniMax-M3",withDraft("MiniMax-M3")),["GQA + MSA Indexer","EAGLE3 草稿 · 1 层"]);
  assert.deepEqual(labels("MiniMax-M3.1-Flash",withDraft("MiniMax-M3.1-Flash")),
    ["MSA Indexer","GQA","DSpark 草稿滑动窗口 KV · 5 层"]);
});

test("KVPP 每个末段 rank 都保存一份 MTP 含索引，主模型按层分摊", () => {
  // vLLM-Ascend bb0a34b9, AscendStoreConnector whole-block MemCache registration.
  const mtpBytes = 1_441_792;
  const cases = [
    {tp:16, pcp:1, pp:2, lastTargets:39, lastBytes:71_434_240},
    {tp:8, pcp:2, pp:2, lastTargets:39, lastBytes:71_434_240},
    {tp:16, pcp:1, pp:8, lastTargets:9, lastBytes:34_209_792},
    {tp:8, pcp:1, pp:16, lastTargets:4, lastBytes:16_515_072}
  ];
  for (const name of ["GLM-5.2","GLM-5.3"]) {
    for (const {tp,pcp,pp,lastTargets,lastBytes} of cases) {
      const kvpp = tp * pcp;
      const settings = {tp,pcp,pp,kvpp};
      const plain = layout(name,settings).groups;
      const {groups,t} = layout(name,withDraft(name,settings));
      const last = g => g.stage === pp-1;
      assert.deepEqual(groups.filter(g=>!last(g)),plain.filter(g=>!last(g)));
      const targets = plain.filter(last);
      const combined = groups.filter(last);
      assert.equal(targets.length,Math.min(lastTargets,kvpp));
      assert.equal(combined.length,kvpp);
      assert.equal(combined.reduce((sum,g)=>sum+g.bytes,0),lastBytes);
      combined.forEach((g,rank)=>{
        assert.equal(g.owner,rank);
        assert.equal(g.bytes,(targets[rank]?.bytes ?? 0)+mtpBytes);
        assert.ok(g.label.includes("MTP · 1 层") && g.label.includes("Indexer"));
      });
      const {priceGroups} = pool(versions[0]);
      const priced = priceGroups(layouts[name]?.model ?? name,t,groups);
      const keys = priced.flatMap(g=>g.variants.map(v=>v.key));
      assert.equal(new Set(keys).size,groups.length);
      assert.equal(priced.filter(last).reduce((sum,g)=>sum+g.count,0),kvpp*t.T/t.block);
    }
  }
});

test("外置草稿只出现在末 stage，合并与独立缓存随布局切换", () => {
  const name = "Kimi-K3";
  assert.equal(labels(name,withDraft(name))[0],"MLA + DSpark 草稿 · 3 层");
  assert.equal(labels(name,withDraft(name,{dcp:defaultTopology.tp})).at(-1),"DSpark 草稿 · 3 层（MLA）");
  assert.equal(labels("Kimi-K3.1-Pro",withDraft("Kimi-K3.1-Pro")).at(-1),"DSpark 草稿滑动窗口 KV · 5 层（GQA）");
  for (const p of models) {
    const {groups} = layout(p,{pp:twoStages,draft:p.speculative});
    const drafts = groups.filter(g=>/MTP|DSpark|EAGLE3/.test(g.label));
    assert.ok(drafts.length && drafts.every(g=>g.stage===twoStages-1),p.name);
    assert.deepEqual(labels(p,{lw:1,draft:p.speculative}),labels(p,{lw:0,draft:p.speculative}),p.name);
  }
});

test("V4 按滑动窗口分组分摊草稿层，V4.1 主模型与草稿各自成组", () => {
  const base = ["C4 MLA + Indexer","C128 MLA","滑动窗口 KV","滑动窗口 KV","C4 压缩器状态","C128 压缩器状态"];
  for (const p of models.filter(p=>p.kind==="v4")) {
    const [c4,c128,,,state4,state128]=base;
    const ordered = windows => p.ratios[0]===128
      ? [c4,c128,state128,...windows,state4] : [c4,c128,...windows,state4,state128];
    assert.deepEqual(labels(p),ordered(base.slice(2,4)));
    const windows = p.speculative.method === "mtp"
      ? ["滑动窗口 KV","滑动窗口 KV + MTP · 1 层"]
      : ["滑动窗口 KV + DSpark 草稿 · 1 层","滑动窗口 KV + DSpark 草稿 · 2 层"];
    assert.deepEqual(labels(p,{draft:p.speculative}),ordered(windows),p.name);
  }
  for (const p of models.filter(p=>p.kind==="v41")) {
    const plain = labels(p);
    assert.equal(plain[0],"长程 MLA + 压缩索引");
    assert.ok(plain.slice(1).every(s=>s==="主模型滑动窗口 KV"));
    assert.deepEqual(labels(p,{draft:p.speculative}),[...plain,"DSpark 草稿滑动窗口 KV · 3 层"]);
  }
});
