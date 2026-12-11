import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createBudgetAbi, compileOwnership, distributeStorageKeys} from "../src/metadata/abi.mjs";
import {versions, defaultVersionId} from "../src/metadata/index.mjs";
import {createMemcacheBudget} from "../src/metadata/memcache/budget.mjs";
import {createDramPoolBudget} from "../src/metadata/memcache/pool.mjs";
import {align, layouts, makeGroups} from "../src/kv-cache/layout.mjs";
import {datasetBlocksPerShard, maxPrefixPercent} from "../src/kv-cache/dataset.mjs";
import {createLocalFsBudget} from "../src/metadata/ubsio/localfs.mjs";
import {createWCacheBudget} from "../src/metadata/ubsio/wcache.mjs";
import {formatCost, structureEquation} from "../src/ui/metadata-basis.mjs";
import {assembleV2} from "../scripts/build-v2.mjs";
import {probeSource, checkLayout} from "../scripts/layout-probe.mjs";

const [latest] = versions;
const {memcacheProfile, ubsioProfile, metaServiceLayout, localServiceLayout, localFsLayout, wcacheLayout,
  observations:evidence} = latest;
const memAbi = createBudgetAbi(memcacheProfile), ubsAbi = createBudgetAbi(ubsioProfile);
const GiB = 2 ** 30;
function memory(metaLayout = metaServiceLayout, localLayout = localServiceLayout) {
  const meta = compileOwnership(metaLayout, memAbi), local = compileOwnership(localLayout, memAbi);
  return {meta, local, budget: createMemcacheBudget(meta, local)};
}
function fileSystem(layout = localFsLayout) {
  return createLocalFsBudget(compileOwnership(layout, ubsAbi), distributeStorageKeys);
}
function writeCache(layout = wcacheLayout) {
  return createWCacheBudget(compileOwnership(layout, ubsAbi), distributeStorageKeys);
}
function landing(budget, dram, disk) {
  return budget.landing([{length: 156, dramKeys: dram}], [disk]);
}
const files = [{length: 156, value: 4096, sequenceKeys: 1}];

test("版本注册顺序、提交日期和独立布局", () => {
  assert.equal(latest.id, defaultVersionId);
  assert.equal(defaultVersionId, "latest");
  assert.equal(new Set(versions.map(v => v.id)).size, versions.length);
  assert.match(latest.commitDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(new Date(latest.commitDate).toISOString().slice(0, 10), latest.commitDate);
  assert.equal(latest.label, "latest-" + latest.commitDate.slice(5));
  const seen = new Set();
  for (const version of versions) {
    const owned = new Set();
    function visit(value) {
      if (!value || typeof value !== "object" || owned.has(value)) return;
      assert.ok(!seen.has(value), version.id + " shares a mutable definition");
      owned.add(value);
      Object.values(value).forEach(visit);
    }
    visit(version);
    for (const obj of owned) seen.add(obj);
    for (const field of ["label", "commitDate", "memcacheProfile", "ubsioProfile", "observations",
      "metaServiceLayout", "localServiceLayout", "localFsLayout", "wcacheLayout"]) assert.ok(version[field], field);
  }
});

test("发布版修改 sizeof 仅改变该版本的预算与探针对照", async t => {
  const release = versions.find(version => version.id === "1.3.1");
  const record = release.metaServiceLayout.types["mem-blob"], original = record.size;
  t.after(() => { record.size = original; });
  const cost = version => {
    const abi = createBudgetAbi(version.memcacheProfile);
    const model = compileOwnership(version.metaServiceLayout, abi);
    return model.bytes(model.scenario("dram"), evidence.memcacheRpc.keyLength);
  };
  const target = cost(release), control = cost(latest);
  record.size += release.memcacheProfile.alignment;
  assert.equal(cost(release), target + release.memcacheProfile.alignment);
  assert.equal(cost(latest), control);
  const report = await readFile(new URL("../evidence/1.3.1/memcache-9922c255-x86_64-abi0.layout", import.meta.url), "utf8");
  assert.throws(() => checkLayout("memcache", report, release.id), /mem-blob sizeof/);
  assert.throws(() => probeSource("memcache", "invalid-version"), /Unknown metadata version/);
  assert.match(probeSource("memcache", release.id), /memcache \/ 1\.3\.1/);
});

test("v1.3.1 的 DRAM、共有副本及后端独驻成本按发布标签定价", () => {
  const release = versions.find(version => version.label === "v1.3.1");
  const abi = createBudgetAbi(release.memcacheProfile);
  const meta = compileOwnership(release.metaServiceLayout, abi), local = compileOwnership(release.localServiceLayout, abi);
  const keyLength = evidence.memcacheRpc.keyLength;
  const bytes = owner => [meta.bytes(meta.scenario(owner), keyLength), local.bytes(local.scenario(owner), keyLength)];
  assert.deepEqual(bytes("dram"), [924, 320]);
  assert.deepEqual(bytes("shared"), [1100, 368]);
  assert.deepEqual(bytes("backend"), [588, 368]);
});

test("两个 MemCache 基线的目标架构布局与 AArch64 编译结果一致", async () => {
  for (const version of versions.filter(v => ["latest", "1.3.1"].includes(v.id))) {
    const commit = version.memcacheProfile.revision.slice(0, 8);
    const path = "../evidence/" + version.id + "/memcache-" + commit + "-aarch64-abi0.sizeof";
    const lines = (await readFile(new URL(path, import.meta.url), "utf8")).trim().split(/\r?\n/);
    const sizes = new Map(lines.filter(line => !line.startsWith("#")).map(line => line.split(" ")));
    const abi = createBudgetAbi(version.memcacheProfile);
    for (const layout of [version.metaServiceLayout, version.localServiceLayout]) {
      const model = compileOwnership(layout, abi);
      for (const [id, type] of Object.entries(layout.types)) {
        if (!type.probe?.type) continue;
        const compiled = Number(sizes.get(id));
        assert.ok(Number.isInteger(compiled), id);
        if (type.heapBytes !== undefined) assert.equal(abi.chunk(compiled), type.heapBytes, id);
        else assert.equal(compiled, model.sizeOf(id).size, id);
      }
    }
  }
});

test("UBSIO release/1.3 按哈希路径存储原始 Value，容量只受磁盘空间约束", async () => {
  const release = versions.find(version => version.label === "v1.3.1");
  const fs = createLocalFsBudget(compileOwnership(release.localFsLayout, createBudgetAbi(release.ubsioProfile)), distributeStorageKeys);
  const value = 4096;
  for (const length of [16, 156, 255]) {
    assert.deepEqual(fs.file(value, length), {value, length, logical:value, blocks:value, footer:0, index:0});
  }
  assert.equal(fs.hasWatermark, false);
  assert.deepEqual(fs.limits(GiB), {quota:GiB, high:GiB});
  const file = {...fs.file(value, 156), sequenceKeys:1};
  const fit = fs.capacity([file], GiB, GiB), next = fs.totals([file], [fit.keys + 1]);
  assert.ok(fit.keys > 0 && fit.blocks + fit.directory <= GiB && next.blocks + next.directory > GiB);
  const report = await readFile(new URL("../evidence/1.3.1/ubsio-ac248552-x86_64-abi1.layout", import.meta.url), "utf8");
  assert.equal(checkLayout("ubsio", report, release.id).entries, 8);
});

test("数据集只复用完整共享块、保留滑窗与共享前缀内的检查点", () => {
  const length = 1024, span = 128, retained = 2, requestCount = 4, reuseInterval = 2;
  const all = {span, blocks:length / span, variants:[{}]};
  const window = {...all, blocks:retained};
  const groups = [all, window, {...window, checkpointed:true}];
  const at = (prefixPercent, interval = reuseInterval) =>
    datasetBlocksPerShard(groups, length, {requestCount, reuseInterval:interval, prefixPercent});
  assert.deepEqual(at(0),[32,8,8]);
  assert.deepEqual(at(49),[26,8,8]);
  assert.deepEqual(at(50),[24,8,6]);
  assert.deepEqual(at(90),[18,6,6]);
  assert.deepEqual(at(maxPrefixPercent),[16,4,4]);
  assert.deepEqual(at(maxPrefixPercent, requestCount+1),at(0));
});

test("V4-Flash 非 Layerwise 的 PCP 副本共用入池 Key 和分配规格", async () => {
  const catalog = JSON.parse(await readFile(new URL("../src/kv-cache/models.json", import.meta.url)));
  const {priceGroups} = createDramPoolBudget(memory().budget, align);
  for (const name of ["DeepSeek-V4-Flash", "DeepSeek-V4-Flash-0731"]) {
    const model = catalog.find(p => p.name === name);
    for (const draft of [null, model.speculative]) {
      const topology = {tp:8, pp:1, dcp:1, lw:0, kvpp:0, T:32768, block:128, dtype:"bf16", idx:"int8",
        draft, method:draft?.method ?? "none", k:draft?.tokens ?? 0};
      const groupsAt = pcp => {
        const t = {...topology, pcp};
        return priceGroups(layouts[name]?.model ?? name, t, makeGroups(model,t));
      };
      const baseline = groupsAt(1);
      assert.ok(baseline.some(group => group.count > 0));
      assert.deepEqual(groupsAt(8), baseline);
    }
  }
});

test("ABI、短字符串以及单次分配的档位", () => {
  assert.deepEqual([15, 16, 156].map(memAbi.keyHeap), [48, 64, 192]);
  assert.deepEqual([15, 16, 156].map(ubsAbi.keyHeap), [0, 32, 176]);
  assert.deepEqual([0, 24, 40, 48, 80, 96, 104, 136, 144].map(memAbi.chunk), [0, 32, 48, 64, 96, 112, 112, 144, 160]);
});

test("单副本、共有和后端独驻使用同一组类型", () => {
  const {meta, local, budget} = memory();
  assert.deepEqual(budget.perKey(156), {storage: 192, meta: 956, local: 320});
  assert.deepEqual(landing(budget, 1, 1), {common: 1, extraMeta: 176, extraLocal: 48});
  assert.deepEqual(landing(budget, 0, 1), {common: 0, extraMeta: 620, extraLocal: 368});
  assert.equal(landing(budget, 1, 3).extraMeta, 176 + 2 * 620);
  assert.equal(formatCost(meta.scenario("dram"), true), "560 + 2×S + H");
  assert.equal(formatCost(local.scenario("dram"), true), "128 + S");
});

test("落盘分项按文件规格和驻留状态汇总，保留大容量的整字节", () => {
  const {budget} = memory();
  const dramKeys = 2 ** 45 + 1;
  const backendKeys = 2 ** 46 + 5;
  const shapes = [{length: 156, dramKeys}, {length: 172, dramKeys: 3}];
  const {common, extraMeta, extraLocal, shared, backendOnly} = budget.landing(shapes, [backendKeys, 11], {breakdown: true});
  const exclusive = backendKeys - dramKeys;
  assert.equal(common, dramKeys + 3);
  assert.deepEqual(shared.counts, [dramKeys, 3]);
  assert.deepEqual(backendOnly.counts, [exclusive, 8]);
  assert.deepEqual(shared.costs, [
    {rates: [176], bytes: BigInt(dramKeys + 3) * 176n},
    {rates: [48], bytes: BigInt(dramKeys + 3) * 48n}
  ]);
  assert.deepEqual(backendOnly.costs, [
    {rates: [620, 636], bytes: BigInt(exclusive) * 620n + 8n * 636n},
    {rates: [368, 384], bytes: BigInt(exclusive) * 368n + 8n * 384n}
  ]);
  assert.equal(extraMeta, shared.costs[0].bytes + backendOnly.costs[0].bytes);
  assert.equal(extraLocal, shared.costs[1].bytes + backendOnly.costs[1].bytes);
});

test("改 MmcMemBlob 的 sizeof，同步影响三个场景及公式", () => {
  const layout = structuredClone(metaServiceLayout);
  layout.types["mem-blob"].size += 8;
  const {meta, budget} = memory(layout);
  assert.equal(budget.perKey(156).meta, 972);
  assert.equal(landing(budget, 1, 1).extraMeta, 192);
  assert.equal(landing(budget, 0, 1).extraMeta, 636);
  assert.equal(meta.scenario("dram").rows.find(r => r.id === "mem-blob").fixed, 160);
  assert.match(structureEquation(meta, "dram"), /576 \+ 2×S \+ H$/);
  assert.equal(formatCost(meta.delta("shared", "dram")), "192");
});

test("描述符向量按 capacity × sizeof 一次取整，后端保留双槽", () => {
  const layout = structuredClone(localServiceLayout);
  layout.types["mem-blob-desc"].size = 48;
  const {local, budget} = memory(metaServiceLayout, layout);
  assert.equal(budget.perKey(156).local, 336);
  assert.equal(landing(budget, 1, 1).extraLocal, 48);
  assert.equal(landing(budget, 0, 1).extraLocal, 384);
  assert.equal(local.scenario("backend").rows.find(r => r.id === "mem-blob-desc").fixed, 112);
  assert.equal(formatCost(local.scenario("backend")), "192 + S");
});

test("添加、移除每 Blob 的对象只改所属模型，固定项每进程一次", () => {
  const layout = structuredClone(metaServiceLayout);
  layout.types.audit = {name: "Audit", size: 24};
  layout.allocations.push({type: "audit", owners: {dram: 1, shared: 2, backend: 1, process: 3}});
  let {meta, budget} = memory(layout);
  assert.equal(budget.fixedMeta, 96);
  assert.equal(budget.perKey(156).meta, 988);
  assert.equal(landing(budget, 1, 1).extraMeta, 208);
  assert.equal(landing(budget, 0, 1).extraMeta, 652);
  assert.equal(meta.scenario("dram").rows.at(-1).id, "audit");
  layout.allocations = layout.allocations.filter(row => row.type !== "blobs-list");
  delete layout.types["blobs-list"];
  ({meta, budget} = memory(layout));
  assert.equal(budget.perKey(156).meta, 956);
  assert.equal(landing(budget, 1, 1).extraMeta, 176);
  assert.ok(!meta.scenario("dram").rows.some(row => row.id === "blobs-list"));
});

test("LocalFS 的 ABI 实测锚点与文件布局、0/1/多 Key 容量", () => {
  const fs = fileSystem();
  assert.deepEqual(["FileRecord","FileEvictionNode","IndexedFile","FileIndexNode"].map(id=>fs.model.sizeOf(id).size), [40,24,72,120]);
  assert.deepEqual(fs.file(4096,156), {value:4096, length:156, footer:167, logical:4263, blocks:8192, index:318});
  assert.deepEqual(fs.limits(1000), {quota:900,high:810});
  const f={...fs.file(4096,156),sequenceKeys:1};
  assert.equal(fs.capacity([f], 0, 100000).keys, 0);
  assert.equal(fs.capacity([f], f.logical, 100000).index, 318);
  assert.equal(fs.totals([f], [100]).index, 31800);
});

test("LocalFS 内嵌成员占用填充和跨分配档位分别处理，文件格式独立", () => {
  const layout = structuredClone(localFsLayout);
  layout.types.IndexedFile.members.push({name: "flags", type: "u32"});
  let fs = fileSystem(layout);
  assert.equal(fs.file(4096,156).index,318);
  layout.types.FileRecord.members.push({name: "stamp", type:"u64"});
  fs = fileSystem(layout);
  assert.deepEqual(["FileRecord","IndexedFile","FileIndexNode"].map(id=>fs.model.sizeOf(id).size),[48,80,128]);
  assert.deepEqual(fs.file(4096,156),{value:4096,length:156,footer:167,logical:4263,blocks:8192,index:334});
  layout.types.extra = {size:24};
  layout.allocations.push({type:"extra",owners:{file:1,process:1}});
  fs=fileSystem(layout);
  assert.equal(fs.file(4096,156).index,366);
  assert.equal(fs.totals([fs.file(4096,156)], [2]).index,2*366+32);
  layout.allocations.pop(); delete layout.types.extra; layout.types.FileRecord.members.pop();
  assert.equal(fileSystem(layout).file(4096,156).index,318);
});

test("WCache 区分分区固定项、保留桶、逐条堆块和池内记录", () => {
  const model = compileOwnership(wcacheLayout, ubsAbi);
  assert.equal(model.bytes(model.scenario("pending",1),156), 512);
  assert.equal(model.bytes(model.scenario("pending",2),156), 528);
  const cache=writeCache();
  const drained=cache.estimate(files,GiB,true,0);
  assert.equal(drained.threshold,0);assert.equal(drained.selected.keys,0);
  assert.equal(drained.metadata,16*114688+5*8192*8);
  assert.ok(cache.estimate(files,GiB,true,6400).metadata>drained.metadata);
  const resident=cache.estimate(files,GiB,false,0);
  assert.equal(resident.threshold,Math.floor(GiB*.58));
  assert.ok(resident.selected.keys>0);
  assert.equal(resident.selected.records,resident.selected.keys*512);
  assert.equal(resident.metadataInPool,resident.selected.records);
  const changed=structuredClone(wcacheLayout);
  changed.types.sliceRef.size+=16;
  const next=writeCache(changed).estimate(files,GiB,false,0);
  assert.equal(next.selected.keys,resident.selected.keys);
  assert.equal(next.metadata-resident.metadata,16*resident.selected.keys);
  assert.equal(writeCache(changed).estimate(files,GiB,true,0).metadata,drained.metadata);
  changed.types.memoryRecord.size=1024;
  const larger=writeCache(changed).estimate(files,GiB,false,0);
  assert.equal(larger.selected.records,1024*larger.selected.keys);
  assert.ok(larger.selected.keys<resident.selected.keys);
});

test("WCache 增删每 PT 的独立对象，按实际 PT 数传播", () => {
  const layout=structuredClone(wcacheLayout), base=writeCache().estimate(files,GiB,true,100).metadata;
  layout.types.newIndex={size:24};
  layout.allocations.push({type:"newIndex",owners:{pt:1}});
  assert.equal(writeCache(layout).estimate(files,GiB,true,100).metadata,base+16*32);
  layout.allocations.pop();delete layout.types.newIndex;
  assert.equal(writeCache(layout).estimate(files,GiB,true,100).metadata,base);
});

for (const [label, capacity] of [["100T", 100n * 2n ** 40n], ["100P", 100n * 2n ** 50n], ["1000P", 1000n * 2n ** 50n]]) {
  test(label + " 的 DRAM 分配、WCache 分段与 LocalFS 配额按整字节计算", () => {
    const {budget} = memory();
    const {scalePool} = createDramPoolBudget(budget);
    const group = {alloc: 4096, count: 17, variants: [budget.perKey(156)]};
    const dram = scalePool([group], capacity - 1n);
    assert.equal(dram.keys, Number(capacity / 4096n) - 1);
    assert.equal(BigInt(dram.used), capacity - 4096n);
    assert.equal(BigInt(dram.meta), BigInt(dram.keys) * 956n + BigInt(budget.fixedMeta));

    const fs = fileSystem();
    const shapes = [
      {...fs.file(4097, 156), sequenceKeys: 531441},
      {...fs.file(8191, 160), sequenceKeys: 262144}
    ];
    const weight = shapes[0].sequenceKeys + shapes[1].sequenceKeys;
    const count = Number(capacity / 4096n);
    const first = Number((2n * BigInt(count) * BigInt(shapes[0].sequenceKeys) + BigInt(weight)) / (2n * BigInt(weight)));
    assert.deepEqual(distributeStorageKeys(shapes, weight, count), [first, count - first]);

    const {quota, high} = fs.limits(capacity);
    assert.equal(BigInt(quota), capacity * 90n / 100n);
    assert.equal(BigInt(high), BigInt(quota) * 90n / 100n);
    for (const limit of [high, quota]) {
      const disk = fs.capacity(shapes, limit, capacity);
      assert.ok(Number.isSafeInteger(disk.keys) && disk.keys > 0);
      assert.ok(disk.logical <= limit && BigInt(disk.blocks) + BigInt(disk.directory) <= capacity);
      const bytesFor = field => shapes.reduce((sum, f, i) => sum + BigInt(disk.counts[i]) * BigInt(f[field]), 0n);
      assert.equal(BigInt(disk.logical), bytesFor("logical"));
      assert.equal(BigInt(disk.index), bytesFor("index"));
      const next = fs.totals(shapes, distributeStorageKeys(shapes, weight, disk.keys + 1));
      assert.ok(next.logical > limit || BigInt(next.blocks) + BigInt(next.directory) > capacity);
      const landed = landing(budget, 0, disk.keys);
      assert.equal(BigInt(landed.extraMeta), BigInt(disk.keys) * 620n);
    }
    const largeFile = {...fs.file(2 ** 20 + 3, 156), sequenceKeys: 1};
    const logicalBound = fs.capacity([largeFile], high, capacity);
    const logicalKeys = BigInt(high) / BigInt(largeFile.logical);
    assert.equal(logicalBound.keys, Number(logicalKeys));
    assert.equal(BigInt(logicalBound.logical), logicalKeys * BigInt(largeFile.logical));

    const cache = writeCache();
    const wc = cache.estimate(shapes, capacity, false, 0);
    const {selected} = wc;
    assert.equal(BigInt(wc.threshold), capacity * 83n / 100n);
    assert.ok(Number.isSafeInteger(selected.keys) && selected.keys > 0);
    assert.equal(BigInt(selected.blob), shapes.reduce((sum, f, i) =>
      sum + BigInt(selected.counts[i]) * BigInt(f.value), 0n));
    assert.equal(BigInt(wc.metadataInPool), BigInt(selected.keys) * 512n);
    assert.ok(selected.segments <= wc.threshold);
    const {pts, segment} = wcacheLayout.policy;
    const next = distributeStorageKeys(shapes, weight, selected.keys + 1);
    const roundToSegment = bytes => (bytes + BigInt(segment) - 1n) / BigInt(segment) * BigInt(segment);
    let segments = 0n;
    for (let pt = 0; pt < pts; pt++) {
      const counts = next.map((n, i) => BigInt(Math.floor(n / pts) + Number((pt - i + pts) % pts < n % pts)));
      const data = shapes.reduce((sum, f, i) => sum + counts[i] * BigInt(f.value), 0n);
      segments += roundToSegment(data) + roundToSegment((counts[0] + counts[1]) * 512n);
    }
    assert.ok(segments > wc.threshold);
    const partialCapacity = capacity - BigInt(GiB);
    assert.equal(BigInt(cache.estimate(shapes, partialCapacity, false, 0).threshold), partialCapacity * 83n / 100n);
    assert.equal(cache.estimate(shapes, capacity, true, count).selected.keys, 0);
  });
}

test("删除被引用类型或内嵌循环会直接报告模型错误", () => {
  const local=structuredClone(localServiceLayout);
  delete local.types["mem-blob-desc"];
  assert.throws(()=>memory(metaServiceLayout,local),/unknown allocation mem-blob-desc/);
  const fs=structuredClone(localFsLayout);
  fs.types.FileRecord.members.push({type:"IndexedFile"});
  assert.throws(()=>fileSystem(fs),/invalid embedded type/);
  const ambiguous=structuredClone(metaServiceLayout);
  ambiguous.types["meta-map"].heapBytes=80;
  assert.throws(()=>memory(ambiguous),/choose one size basis for meta-map/);
});

test("真实 C++ 布局探针按构建 ABI 核对节点并报告差异", async () => {
  const output = async name => readFile(new URL("../evidence/latest/" + name, import.meta.url), "utf8");
  const ubs = await output("ubsio-7516850f-x86_64-abi1.layout");
  const mem = await output("memcache-409a63d3-x86_64-abi0.layout");
  assert.equal(checkLayout("ubsio", ubs).entries, 12);
  const stamped = "baseline latest ubsio " + ubsioProfile.revision + "\n" + ubs;
  assert.equal(checkLayout("ubsio", stamped, defaultVersionId).version, defaultVersionId);
  assert.throws(() => checkLayout("ubsio", stamped, "1.3.1"), /baseline mismatch/);
  assert.throws(() => checkLayout("memcache", mem), /mem-obj-meta sizeof\/alignof 136\/8 vs 144\/8/);
  assert.throws(() => checkLayout("ubsio", ubs.replace("abi 1", "abi 0")), /ABI \/ pointer width mismatch/);
  assert.throws(() => checkLayout("ubsio", ubs.replace(/^IndexedFile .*$/m, "")), /IndexedFile missing/);
  for (const [family, layouts] of [["memcache", [metaServiceLayout, localServiceLayout]], ["ubsio", [localFsLayout, wcacheLayout]]]) {
    const source = probeSource(family);
    for (const layout of layouts) for (const [id,type] of Object.entries(layout.types)) {
      if (type.probe) assert.ok(source.includes('>("' + id + '");'));
    }
  }
});

test("历史实测独立于当前布局，模型源码可重复生成单文件", async () => {
  const obs=evidence.localFsIndex;
  assert.deepEqual(obs.samples.map(s=>(s.heapBytes/s.keys).toFixed(3)),["317.285","317.873"]);
  assert.equal(evidence.memcacheRpc.metaHeapBytesPerKey,973.09);
  assert.equal(evidence.memcacheRpc.localHeapBytesPerKey,323.08);
  const html=await assembleV2();
  assert.equal(html,await assembleV2());
  assert.doesNotMatch(html, /\/\* @embed /);
  assert.doesNotMatch(html,/<script\s+[^>]*src=/i);
  assert.match(html,/MemCache &amp; UBS IO \| 缓存容量计算器/);
  const bundled = JSON.parse(html.match(/id="mc-baselines">([^<]+)<\/script>/)[1]);
  assert.deepEqual(bundled, {defaultVersionId, versions});
  const withReport = await assembleV2(undefined, {localFsReportHref:"report.html?a=1&b=2"});
  assert.match(withReport, /data-report-href="report\.html\?a=1&amp;b=2"/);
});
