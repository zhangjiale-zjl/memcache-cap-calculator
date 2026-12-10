const fileIndexHeader = "ubsio-boostio/src/underfs/file_eviction_policy.h";

export const localFsLayout = {
  name: "UBSIO LocalFS",
  types: {
    FileRecord: {
      probe: {header:"file_eviction_policy.h", type:"FileRecord"},
      source: fileIndexHeader + "#L29",
      declaration: `struct FileRecord {
    std::string leaf;
    uint64_t sizeBytes;
};`,
      members: [{name: "leaf", type: "string"}, {name: "sizeBytes", type: "u64"}]
    },
    FileEvictionNode: {
      probe: {header:"file_eviction_policy.h", type:"FileEvictionNode"},
      source: fileIndexHeader + "#L34",
      declaration: `struct FileEvictionNode {
    FileEvictionNode() noexcept = default;
    FileEvictionNode(const FileEvictionNode &) = delete;
    FileEvictionNode &operator=(const FileEvictionNode &) = delete;

    const std::string *key{ nullptr };
    FileEvictionNode *previous{ nullptr };
    FileEvictionNode *next{ nullptr };
};`,
      members: ["key", "previous", "next"].map(name => ({name, type: "pointer"}))
    },
    IndexedFile: {
      probe: {header:"file_eviction_policy.h", type:"IndexedFile"},
      source: fileIndexHeader + "#L44",
      declaration: `struct IndexedFile {
    explicit IndexedFile(FileRecord file) noexcept : record(std::move(file)) {}
    FileRecord record;
    FileEvictionNode eviction;
    std::atomic<uint32_t> references{0};
};`,
      members: [{name: "record", type: "FileRecord"}, {name: "eviction", type: "FileEvictionNode"},
        {name: "references", type: "u32"}]
    },
    FileIndexNode: {
      probe: {header:"file_eviction_policy.h", type:"HashNode<FileIndex>"},
      name: "FileIndex 哈希节点", source: fileIndexHeader + "#L51",
      declaration: "using FileIndex = std::unordered_map<std::string, IndexedFile>;",
      members: [{name: "next", type: "pointer"}, {name: "key", type: "string"},
        {name: "value", type: "IndexedFile"}, {name: "cachedHash", type: "u64"}]
    }
  },
  // The six-character leaf is inline. Only the outer node has an allocation.
  allocations: [{type: "FileIndexNode", owners: {file: 1}, keyCopies: 1, bucketAllowance: 14}],
  disk: {keyInFooter: true, footerFixed: 11, block: 4096, firstDirectories: 256, leafDirectories: 1048576,
    quotaPercent: 90, highPercent: 90, source: "ubsio-boostio/src/underfs/local_system.cpp"}
};
