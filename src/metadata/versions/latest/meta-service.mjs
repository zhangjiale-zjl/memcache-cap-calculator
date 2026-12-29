// MemCache C++ declarations. Copyright (c) Huawei Technologies Co., Ltd. 2025-2026. All rights reserved.
// These declarations are licensed under Mulan PSL v2. See licenses/MulanPSL-2.0.txt.

const metaKey = {dram: 1, shared: 1, backend: 1};
const metaBlob = {dram: 1, shared: 2, backend: 1};
const lruHeader = "mmc_meta_container_lru.cpp";
const lruType = "MmcMetaContainerLRU<std::string_view, MmcMemObjMetaPtr>";

export const metaServiceLayout = {
  name: "MetaService",
  leaseNote: "每个 Blob 内联 2 个租约持有者。第 3 个触发向量分配，回落至 2 个时释放。",
  types: {
    "meta-map": {
      name: "metaMap_", kind: "哈希节点",
      probe: {header:lruHeader, type:"HashNode<decltype(" + lruType + "::metaMap_)>"},
      note: "节点保存 Key 视图、内嵌 ValueLruItem 和缓存哈希。字符区由元数据对象持有。",
      source: "src/memcache/csrc/meta_service/mmc_meta_container_lru.cpp#L136",
      related: [["容器实例化", "src/memcache/csrc/meta_service/mmc_meta_manager.h#L987"]],
      declaration: "using Key = std::string_view;\nstd::unordered_map<Key, ValueLruItem> metaMap_;",
      members: [{name:"next", type:"pointer"}, {name:"keyView", type:"pointer", count:2},
        {name:"value", type:"lru-item"}, {name:"cachedHash", type:"u64"}]
    },
    "lru-item": {
      name: "ValueLruItem", size: 80, align: 8,
      probe: {header:lruHeader, type:lruType + "::ValueLruItem"},
      note: "每个节点内含主链、未固定链和已固定链的三对指针。仅 SSD 驻留时也保留这些字段。",
      source: "src/memcache/csrc/meta_service/mmc_meta_container_lru.cpp#L93",
      related: [["挂链", "src/memcache/csrc/meta_service/mmc_meta_container_lru.cpp#L405"],
        ["摘链与删除", "src/memcache/csrc/meta_service/mmc_meta_container_lru.cpp#L271"]],
      embedded: ["intrusive-link"],
      declaration: `struct MainLinkTag : IntrusiveLink {};
struct NonPinnedLinkTag : IntrusiveLink {};
struct PinnedLinkTag : IntrusiveLink {};

struct ValueLruItem : MainLinkTag, NonPinnedLinkTag, PinnedLinkTag {
    Value value_;
    const Key *keyPtr_{nullptr};
    uint64_t accessSequence_{0};
    MediaType mediaType_{MEDIA_NONE};
    bool lazy_{false};
};`
    },
    "intrusive-link": {
      name: "IntrusiveLink", note: "每组含前驱和后继各一个指针。链表哨兵和计数按分片持有。",
      probe: {header:"mmc_intrusive_list.h", type:"IntrusiveLink"},
      source: "src/memcache/csrc/common/mmc_intrusive_list.h#L21",
      members: [{name:"prev", type:"pointer"}, {name:"next", type:"pointer"}],
      declaration: `struct IntrusiveLink {
    IntrusiveLink *prev{nullptr};
    IntrusiveLink *next{nullptr};
};`
    },
    "mem-obj-meta": {
      name: "MmcMemObjMeta", size: 144, align: 8,
      probe: {header:"mmc_mem_obj_meta.h", type:"MmcMemObjMeta"},
      note: "每个对象持有一份 Key。软固定引用计数、过期时间和 TTL 常驻。空会话且无读等待时按此结构计费。",
      source: "src/memcache/csrc/entities/mmc_mem_obj_meta.h#L406",
      related: [["Key 赋值", "src/memcache/csrc/meta_service/mmc_meta_manager.cpp#L2768"],
        ["读等待与释放", "src/memcache/csrc/entities/mmc_mem_obj_meta.h#L326"]],
      declaration: `class MmcMemObjMeta : public MmcReferable {
private:
    std::string sessionId_;
    uint8_t priority_{0};
    uint8_t numBlobs_{0};
    std::atomic<uint32_t> softPinRefCount_{0};
    std::atomic<uint64_t> softPinExpireAtMs_{0};
    std::atomic<uint64_t> softPinTtlMs_{0};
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
      source: "src/memcache/csrc/entities/mmc_mem_obj_meta.h#L412",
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
      source: "src/memcache/csrc/entities/mmc_mem_obj_meta.h#L401",
      declaration: `struct ReadWaitState {
    std::condition_variable cv;
    std::size_t waiterCount{0};
};`
    }
  },
  allocations: [
    {type: "meta-map", owners: metaKey, bucketAllowance: 12},
    {type: "mem-obj-meta", owners: metaKey, keyCopies: 1},
    {type: "blobs-list", owners: metaBlob},
    {type: "mem-blob", owners: metaBlob},
    {type: "read-wait", owners: {readWait: 1}}
  ]
};
