const writeCacheSource = "ubsio-boostio/src/cache/write/";
const flowSource = "ubsio-boostio/src/flow/";
const wcacheMiB = 2 ** 20;

export const wcacheLayout = {
  name: "UBSIO WCache",
  types: {
    keyNode: {name: "WCache 哈希节点", size: 56, align: 8, source: writeCacheSource + "wcache_index.h#L28",
      related: [["落盘回调",writeCacheSource + "wcache.cpp#L1118"], ["索引释放",writeCacheSource + "wcache_index.cpp#L185"]],
      probe: {header:"wcache_index.h", type:"HashNode<std::remove_extent<decltype(WCacheIndexTable::sliceIndex)>::type>"}},
    sliceRef: {name: "WCacheSliceRef", size: 104, align: 8, source: "ubsio-boostio/src/cache/cache_slice.h#L251",
      probe: {header:"cache_slice.h", type:"WCacheSliceRef"}},
    slice: {name: "WCacheSlice", size: 104, align: 8, source: "ubsio-boostio/src/cache/cache_slice.h#L118",
      probe: {header:"cache_slice.h", type:"WCacheSlice"}},
    queueNode: {name: "mEvictSliceQueue 链表节点", size: 24, align: 8, source: writeCacheSource + "wcache_tier.h#L161",
      probe: {header:"wcache_tier.h", type:"std::_List_node<WCacheSliceRefPtr>"}},
    flowAddr: {name: "FlowAddr", source: flowSource + "flow_type.h#L68",
      probe: {header:"flow_type.h", type:"FlowAddr"},
      members: [{name: "chunkId", type: "u64"}, {name: "chunkOffset", type: "u32"}, {name: "chunkLen", type: "u32"}]},
    compactRecord: {name: "WFlowCompactSliceMeta", size: 257, align: 1, source: writeCacheSource + "wcache_tier.h#L42",
      probe: {header:"wcache_tier.h", type:"WFlowCompactSliceMeta"}},
    memoryRecord: {name: "WFlowSliceMeta", size: 512, align: 8, source: writeCacheSource + "wcache_tier.h#L28",
      note: "恢复和删除时的对齐栈缓冲区只在操作期间存在。",
      related: [["对齐临时记录",writeCacheSource + "wcache.cpp#L715"]],
      probe: {header:"wcache_tier.h", type:"WFlowSliceMeta"}},
    indexTable: {name: "WCacheIndexTable", size: 114688, align: 8, source: writeCacheSource + "wcache_index.h#L26",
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
