// MemCache C++ declarations. Copyright (c) Huawei Technologies Co., Ltd. 2025-2025. All rights reserved.
// These declarations are licensed under Mulan PSL v2. See licenses/MulanPSL-2.0.txt.

const metaKey = {dram: 1, shared: 1, backend: 1};
const metaBlob = {dram: 1, shared: 2, backend: 1};
const metaDramBlob = {dram: 1, shared: 1};

export const metaServiceLayout = {
  name: "MetaService",
  types: {
    "meta-map": {
      name: "metaMap_", kind: "哈希节点", size: 64, align: 8,
      probe: {header:"mmc_meta_container_lru.cpp", type:"HashNode<decltype(MmcMetaContainerLRU<std::string, MmcMemObjMetaPtr>::metaMap_)>"},
      note: "哈希节点内嵌 Key 和 ValueLruItem。原始 Key 字符区与桶数组分别计费。",
      source: "src/memcache/csrc/meta_service/mmc_meta_container_lru.cpp#L51",
      declaration: `struct ValueLruItem {
    Value value_;
    MediaType mediaType_;
    typename std::list<Key>::iterator lruIter_;
    uint64_t accessSequence_;
    bool lazy_ = false;
};

std::unordered_map<Key, ValueLruItem> metaMap_;`
    },
    "lru-lists": {
      name: "lruLists_", kind: "链表节点", heapBytes: 32,
      probe: {header:"mmc_meta_container_lru.cpp", type:"ListNode<std::remove_extent_t<decltype(MmcMetaContainerLRU<std::string, MmcMemObjMetaPtr>::lruLists_)>>"},
      note: "DRAM 驻留期间，链表节点持有一份独立的 Key 字符区。",
      source: "src/memcache/csrc/meta_service/mmc_meta_container_lru.cpp#L61",
      declaration: "std::list<Key> lruLists_[MEDIA_NONE];"
    },
    "mem-obj-meta": {
      name: "MmcMemObjMeta", size: 144, align: 8,
      probe: {header:"mmc_mem_obj_meta.h", type:"MmcMemObjMeta"},
      note: "每个物理 Key 持有一个对象，其 Blob 链表按已登记的副本分配节点。",
      source: "src/memcache/csrc/entities/mmc_mem_obj_meta.h#L164",
      declaration: `class MmcMemObjMeta : public MmcReferable {
private:
    uint16_t prot_{0};
    uint8_t priority_{0};
    uint8_t numBlobs_{0};
    std::atomic<bool> keepSsdOnEvict_{false};
    std::list<MmcMemBlobPtr> blobs_;
    uint64_t size_{0};
    std::mutex mutex_;
    mutable std::condition_variable cv_;
};`
    },
    "blobs-list": {
      name: "blobs_", kind: "链表节点", heapBytes: 32,
      probe: {header:"mmc_mem_obj_meta.h", type:"ListNode<decltype(MmcMemObjMeta::blobs_)>"},
      note: "每个 Blob 副本持有一个链表节点。",
      source: "src/memcache/csrc/entities/mmc_mem_obj_meta.h#L168",
      declaration: "using MmcMemBlobPtr = MmcRef<MmcMemBlob>;\nstd::list<MmcMemBlobPtr> blobs_;"
    },
    "mem-blob": {
      name: "MmcMemBlob", size: 136, align: 8,
      probe: {header:"mmc_mem_blob.h", type:"MmcMemBlob"},
      note: "每个副本一个 Blob 对象，租约管理器内嵌在该对象中。",
      source: "src/memcache/csrc/entities/mmc_mem_blob.h#L215",
      declaration: `class MmcMemBlob final : public MmcReferable {
private:
    const uint32_t rank_;
    const uint64_t gva_;
    const uint64_t size_;
    const uint64_t allocSize_;
    const enum MediaType mediaType_;
    BlobState state_{BlobState::NONE};
    uint16_t prot_{0};
    uint32_t flags_{0};
    MmcMetaLeaseManager metaLeaseManager_;
};`
    },
    "lease-clients": {
      name: "MmcMetaLeaseManager::useClient",
      probe: {header:"mmc_meta_lease_manager.h", bucketsOf:"decltype(MmcMetaLeaseManager::useClient)"},
      members: [{name: "buckets", type: "pointer", count: 13}],
      note: "DRAM 写租约首次登记分配桶数组，释放后仍保留。此处按未取得读租约的后端副本核算。",
      source: "src/memcache/csrc/entities/mmc_meta_lease_manager.h#L60",
      related: [["租约登记和释放", "src/memcache/csrc/entities/mmc_meta_lease_manager.cpp#L26"]],
      declaration: `class MmcMetaLeaseManager : public MmcReferable {
private:
    uint64_t defaultTtlMs_{MMC_DATA_TTL_MS};
    uint64_t lease_{0};
    std::unordered_set<uint64_t> useClient;
};`
    },
    "active-lease": {
      name: "useClient 活跃租约节点", heapBytes: 32,
      probe: {header:"mmc_meta_lease_manager.h", type:"HashNode<decltype(MmcMetaLeaseManager::useClient)>"},
      source: "src/memcache/csrc/entities/mmc_meta_lease_manager.cpp#L26"
    }
  },
  allocations: [
    {type: "meta-map", owners: metaKey, keyCopies: 1, bucketAllowance: 12},
    {type: "lru-lists", owners: metaDramBlob, keyCopies: 1},
    {type: "mem-obj-meta", owners: metaKey},
    {type: "blobs-list", owners: metaBlob},
    {type: "mem-blob", owners: metaBlob},
    {type: "lease-clients", owners: metaDramBlob},
    {type: "active-lease", owners: {activeLease: 1}}
  ]
};
