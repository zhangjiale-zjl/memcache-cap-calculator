// MemCache C++ declarations. Copyright (c) Huawei Technologies Co., Ltd. 2025-2025. All rights reserved.
// These declarations are licensed under Mulan PSL v2. See licenses/MulanPSL-2.0.txt.

const metaKey = {dram: 1, shared: 1, backend: 1};
const metaBlob = {dram: 1, shared: 2, backend: 1};
const metaDramBlob = {dram: 1, shared: 1};

export const metaServiceLayout = {
  name: "MetaService",
  leaseNote: "每个 Blob 内联 2 个租约持有者。第 3 个触发向量分配，回落至 2 个时释放。",
  types: {
    "meta-map": {
      name: "metaMap_", kind: "哈希节点", size: 64, align: 8,
      probe: {header:"mmc_meta_container_lru.cpp", type:"HashNode<decltype(MmcMetaContainerLRU<std::string_view, MmcMemObjMetaPtr>::metaMap_)>"},
      note: "哈希节点内嵌 string_view 和 ValueLruItem，指向对象持有的 Key。",
      source: "src/memcache/csrc/meta_service/mmc_meta_container_lru.cpp#L63",
      related: [["容器实例化", "src/memcache/csrc/meta_service/mmc_meta_manager.h#L345"]],
      declaration: `using Key = std::string_view;
using LruKeyList = std::list<const Key *>;
struct ValueLruItem {
    Value value_;
    typename LruKeyList::iterator lruIter_;
    uint64_t accessSequence_;
    MediaType mediaType_;
    bool lazy_ = false;
};

std::unordered_map<Key, ValueLruItem> metaMap_;`
    },
    "lru-lists": {
      name: "lruLists_", kind: "链表节点", size: 24, align: 8,
      probe: {header:"mmc_meta_container_lru.cpp", type:"ListNode<std::remove_extent_t<decltype(MmcMetaContainerLRU<std::string_view, MmcMemObjMetaPtr>::lruLists_)>>"},
      note: "DRAM 驻留时，链表节点保存哈希表中 Key 视图的地址。",
      source: "src/memcache/csrc/meta_service/mmc_meta_container_lru.cpp#L84",
      declaration: "using LruKeyList = std::list<const Key *>;\nLruKeyList lruLists_[MEDIA_NONE];"
    },
    "mem-obj-meta": {
      name: "MmcMemObjMeta", size: 128, align: 8,
      probe: {header:"mmc_mem_obj_meta.h", type:"MmcMemObjMeta"},
      note: "每个对象持有一份 Key。按空 sessionId、无并发读等待的稳态计算。",
      source: "src/memcache/csrc/entities/mmc_mem_obj_meta.h#L244",
      related: [["Key 赋值", "src/memcache/csrc/meta_service/mmc_meta_manager.cpp#L2526"],
        ["读等待与释放", "src/memcache/csrc/entities/mmc_mem_obj_meta.h#L187"]],
      declaration: `class MmcMemObjMeta : public MmcReferable {
private:
    std::string sessionId_;
    uint8_t priority_{0};
    uint8_t numBlobs_{0};
    std::atomic<bool> keepSsdOnEvict_{false};
    std::list<MmcMemBlobPtr> blobs_;
    uint64_t size_{0};
    std::mutex mutex_;
    std::unique_ptr<ReadWaitState> readWait_;
    MmcRankBlobIndex *rankBlobIndex_{nullptr};
    std::string key_;
};`
    },
    "blobs-list": {
      name: "blobs_", kind: "链表节点", size: 24, align: 8,
      probe: {header:"mmc_mem_obj_meta.h", type:"ListNode<decltype(MmcMemObjMeta::blobs_)>"},
      note: "每个 Blob 副本持有一个链表节点。",
      source: "src/memcache/csrc/entities/mmc_mem_obj_meta.h#L248",
      declaration: "using MmcMemBlobPtr = MmcRef<MmcMemBlob>;\nstd::list<MmcMemBlobPtr> blobs_;"
    },
    "mem-blob": {
      name: "MmcMemBlob", size: 120, align: 8,
      probe: {header:"mmc_mem_blob.h", type:"MmcMemBlob"},
      note: "每个副本一个 Blob。反向索引的属主、前驱和后继指针以及租约管理器都计入对象大小。",
      source: "src/memcache/csrc/entities/mmc_mem_blob.h#L259",
      embedded: ["lease-manager"],
      related: [["按 rank 和介质挂链", "src/memcache/csrc/meta_service/mmc_rank_blob_index.h#L27"]],
      declaration: `class MmcMemBlob final : public MmcReferable {
private:
    const uint32_t rank_;
    const uint64_t gva_;
    const uint64_t size_;
    const uint64_t allocSize_;
    const enum MediaType mediaType_;
    BlobState state_{BlobState::NONE};
    uint32_t flags_{0};
    MmcMetaLeaseManager metaLeaseManager_;
    MmcMemObjMeta *rankBlobOwner_{nullptr};
    MmcMemBlob *rankBlobPrev_{nullptr};
    MmcMemBlob *rankBlobNext_{nullptr};
};`
    },
    "lease-manager": {
      name: "MmcMetaLeaseManager", size: 48, align: 8,
      probe: {header:"mmc_meta_lease_manager.h", type:"MmcMetaLeaseManager"},
      source: "src/memcache/csrc/entities/mmc_meta_lease_manager.h#L30",
      embedded: ["lease-holders"],
      declaration: `class MmcMetaLeaseManager {
    uint64_t defaultTtlMs_{MMC_DATA_TTL_MS};
    uint64_t lease_{0};
    MmcLeaseHolders useClient;
};`
    },
    "lease-holders": {
      name: "MmcLeaseHolders", size: 32, align: 8,
      probe: {header:"mmc_lease_holders.h", type:"MmcLeaseHolders"},
      source: "src/memcache/csrc/common/mmc_lease_holders.h#L33",
      related: [["持有者扩容与释放", "src/memcache/csrc/common/mmc_lease_holders.cpp#L31"]],
      declaration: `class MmcLeaseHolders {
    static constexpr std::size_t INLINE_CAPACITY = 2;
    struct InlineHolders {
        std::array<uint64_t, INLINE_CAPACITY> ids{};
        std::size_t count{0};
    };
    using HeapHolders = std::vector<uint64_t>;
    std::variant<InlineHolders, HeapHolders> holders_{InlineHolders{}};
};`
    },
    "read-wait": {
      name: "ReadWaitState", size: 56, align: 8,
      note: "同一 Key 的并发等待者共用一份，最后一位退出时释放。稳态按 0 B 计。",
      probe: {header:"mmc_mem_obj_meta.h", type:"MmcMemObjMeta::ReadWaitState"},
      source: "src/memcache/csrc/entities/mmc_mem_obj_meta.h#L239",
      declaration: `struct ReadWaitState {
    std::condition_variable cv;
    std::size_t waiterCount{0};
};`
    }
  },
  allocations: [
    {type: "meta-map", owners: metaKey, bucketAllowance: 12},
    {type: "lru-lists", owners: metaDramBlob},
    {type: "mem-obj-meta", owners: metaKey, keyCopies: 1},
    {type: "blobs-list", owners: metaBlob},
    {type: "mem-blob", owners: metaBlob},
    {type: "read-wait", owners: {readWait: 1}}
  ]
};
