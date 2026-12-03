import {byteCount} from "../abi.mjs";

const writeCacheSource = "ubsio-boostio/src/cache/write/";
const flowSource = "ubsio-boostio/src/flow/";
const wcacheMiB = 2 ** 20;

export const wcacheLayout = {
  name: "UBSIO WCache",
  types: {
    keyNode: {name: "WCache 哈希节点", size: 56, align: 8, source: writeCacheSource + "wcache_index.h",
      probe: {header:"wcache_index.h", type:"HashNode<std::remove_extent<decltype(WCacheIndexTable::sliceIndex)>::type>"}},
    sliceRef: {name: "WCacheSliceRef", size: 104, align: 8, source: "ubsio-boostio/src/cache/cache_slice.h#L228",
      probe: {header:"cache_slice.h", type:"WCacheSliceRef"}},
    slice: {name: "WCacheSlice", size: 88, align: 8, source: "ubsio-boostio/src/cache/cache_slice.h#L111",
      probe: {header:"cache_slice.h", type:"WCacheSlice"}},
    queueNode: {name: "mEvictSliceQueue 链表节点", size: 24, align: 8, source: writeCacheSource + "wcache_tier.h",
      probe: {header:"wcache_tier.h", type:"std::_List_node<WCacheSliceRefPtr>"}},
    flowAddr: {name: "FlowAddr", source: flowSource + "flow_type.h#L43",
      probe: {header:"flow_type.h", type:"FlowAddr"},
      members: [{name: "chunkId", type: "u64"}, {name: "chunkOffset", type: "u32"}, {name: "chunkLen", type: "u32"}]},
    compactRecord: {name: "WFlowCompactSliceMeta", size: 256, align: 1, source: writeCacheSource + "wcache_tier.h",
      probe: {header:"wcache_tier.h", type:"WFlowCompactSliceMeta"}},
    memoryRecord: {name: "WFlowSliceMeta", size: 512, align: 8, source: writeCacheSource + "wcache_tier.h",
      probe: {header:"wcache_tier.h", type:"WFlowSliceMeta"}},
    indexTable: {name: "WCacheIndexTable", size: 114688, align: 8, source: writeCacheSource + "wcache_index.h",
      probe: {header:"wcache_index.h", type:"WCacheIndexTable"}},
    ringSlot: {name: "执行器环槽", members: [{name: "item", type: "pointer"}], source: "ubsio-boostio/src/common/bio_ring_buffer.h"},
    bucket: {name: "保留桶槽", members: [{name: "head", type: "pointer"}], source: writeCacheSource + "wcache_index.h"}
  },
  allocations: [
    {type: "keyNode", owners: {pending: 1}, keyCopies: 1},
    {type: "sliceRef", owners: {pending: 1}},
    {type: "slice", owners: {pending: 1}},
    {type: "queueNode", owners: {pending: 1}},
    {type: "flowAddr", owners: {pending: 1}, buffer: true},
    {type: "compactRecord", owners: {fileRecord: 1}, raw: true},
    {type: "memoryRecord", owners: {memoryRecord: 1}, raw: true},
    {type: "indexTable", owners: {pt: 1}, raw: true},
    {type: "ringSlot", owners: {executor: 1}, capacity: {executor: 8192}, raw: true},
    {type: "bucket", owners: {retainedSlot: 1}, raw: true}
  ],
  policy: {pts: 16, segment: 4 * wcacheMiB, executors: 5, submapsPerPt: 1024,
    initialBuckets: 13, bucketsPerKey: 1.5, qosUpperPercent: 88, qosGapPercent: 5,
    memoryOnlyPercent: 90, refillBytes: 144 * wcacheMiB}
};

export function createWCacheBudget(model, distribute) {
  const policy = model.layout.policy;
  const {pts, segment} = policy;
  const segmentBytes = BigInt(segment);
  const owned = owner => model.bytes(model.scenario(owner));
  const floorDivide = (bytes, divisor) => bytes / divisor - (bytes % divisor < 0n ? 1n : 0n);
  function estimate(files, pool, hasFiles, published) {
    const capacity = BigInt(pool);
    const reserved = BigInt(4 * pts + 1) * segmentBytes + (capacity + 99n) / 100n;
    const qosPercent = Math.min(policy.qosUpperPercent, Number(floorDivide((capacity - reserved) * 100n, capacity)));
    const quota = (capacity / 100n) * BigInt(qosPercent);
    const requested = hasFiles ? 0 : policy.memoryOnlyPercent;
    const water = Math.min(requested, qosPercent - policy.qosGapPercent,
      Number(floorDivide((quota - BigInt(policy.refillBytes) - segmentBytes) * 100n, capacity)));
    const threshold = floorDivide(capacity * BigInt(water), 100n);
    const record = owned(hasFiles ? "fileRecord" : "memoryRecord");

    let grain = segment;
    for (const file of files) {
      let b = file.value;
      while (b) { const remainder = grain % b; grain = b; b = remainder; }
    }
    const heapPerFile = files.map(file => {
      const addresses = Math.ceil((file.value + segment - grain) / segment);
      const capacity = 2 ** Math.ceil(Math.log2(addresses));
      return model.bytes(model.scenario("pending", capacity), file.length);
    });
    const weight = files.reduce((sum, file) => sum + file.sequenceKeys, 0);
    const minValue = files.reduce((min, file) => Math.min(min, file.value), Infinity);
    const fit = keys => usage(files, distribute(files, weight, keys), heapPerFile, record);
    // At 1000 PiB even a one-byte Blob with its in-pool record keeps the key count below 2^51.
    let low = 0, high = files.length ? Number(floorDivide(threshold, BigInt(minValue + record))) : 0;
    while (low < high) {
      const mid = low + Math.ceil((high - low) / 2);
      if (fit(mid).segments <= threshold) low = mid;
      else high = mid - 1;
    }
    const selected = fit(low);
    const submaps = pts * policy.submapsPerPt;
    const touched = Math.round(-submaps * Math.expm1((published + selected.keys) * Math.log1p(-1 / submaps)));
    const slots = Math.max(policy.initialBuckets * touched, Math.ceil(policy.bucketsPerKey * selected.keys));
    const fixed = owned("process") + pts * owned("pt") + policy.executors * owned("executor");
    const metadata = BigInt(fixed) + BigInt(slots) * BigInt(owned("retainedSlot")) +
      BigInt(selected.keyHeap) + BigInt(selected.records);
    return {threshold: byteCount(threshold), selected, metadata: byteCount(metadata), metadataInPool: selected.records};
  }

  function usage(files, counts, heapPerFile, record) {
    const data = Array(pts).fill(0n), items = Array(pts).fill(0);
    let keys = 0, blob = 0n, keyHeap = 0n;
    files.forEach((file, i) => {
      const count = counts[i], perPt = Math.floor(count / pts), rest = count % pts;
      keys += count;
      const value = BigInt(file.value);
      blob += BigInt(count) * value;
      keyHeap += BigInt(count) * BigInt(heapPerFile[i]);
      // Rotate each class's first PT to preserve the estimator's integer distribution.
      for (let j = 0; j < pts; j++) {
        const pt = (i + j) % pts, n = perPt + Number(j < rest);
        data[pt] += BigInt(n) * value;
        items[pt] += n;
      }
    });
    const recordBytes = BigInt(record);
    const rounded = bytes => ((bytes + segmentBytes - 1n) / segmentBytes) * segmentBytes;
    const segments = data.reduce((sum, bytes) => sum + rounded(bytes), 0n) +
      items.reduce((sum, n) => sum + rounded(BigInt(n) * recordBytes), 0n);
    return {counts, keys, blob: byteCount(blob), keyHeap: byteCount(keyHeap),
      records: byteCount(BigInt(keys) * recordBytes), segments: byteCount(segments)};
  }
  return {estimate};
}
