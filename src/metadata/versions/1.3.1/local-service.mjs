// MemCache C++ declarations. Copyright (c) Huawei Technologies Co., Ltd. 2025-2025. All rights reserved.
// These declarations are licensed under Mulan PSL v2. See licenses/MulanPSL-2.0.txt.

const localKey = {dram: 1, shared: 1, backend: 1};

export const localServiceLayout = {
  name: "LocalService",
  types: {
    "blob-map": {
      name: "blobMap_", kind: "红黑树节点", size: 64, align: 8,
      probe: {header:"mmc_local_service_default.h", type:"std::_Rb_tree_node<decltype(MmcLocalServiceDefault::blobMap_)::value_type>"},
      note: "树节点内嵌 Key 和向量对象，另计 Key 字符区和向量缓冲区。",
      source: "src/memcache/csrc/local_service/mmc_local_service_default.h#L146",
      declaration: "std::map<std::string, std::vector<MmcMemBlobDesc>> blobMap_;"
    },
    "mem-blob-desc": {
      name: "MmcMemBlobDesc", size: 40, align: 8,
      probe: {header:"mmc_blob_common.h", type:"MmcMemBlobDesc"},
      note: "同一 Key 的描述符共用一个向量缓冲区，DRAM 淘汰后沿用既有容量。",
      source: "src/memcache/csrc/entities/mmc_blob_common.h#L26",
      declaration: `struct MmcMemBlobDesc {
    uint64_t size_ = 0;
    uint64_t gva_ = UINT64_MAX;
    uint32_t rank_ = UINT32_MAX;
    uint16_t mediaType_ = UINT16_MAX;
    BlobState state_ = NONE;
    uint64_t leaseTimeoutTtlMs_ = 0;
    uint64_t allocSize_ = 0;
};`
    }
  },
  allocations: [
    {type: "blob-map", owners: localKey, keyCopies: 1},
    {type: "mem-blob-desc", owners: localKey, capacity: {dram: 1, shared: 2, backend: 2}}
  ]
};
