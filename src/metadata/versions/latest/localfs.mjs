const fileIndexHeader = "ubsio-boostio/src/underfs/file_eviction_policy.h";

export const localFsLayout = {
  name: "UBSIO LocalFS",
  types: {
    FileRecord: {
      probe: {header:"file_eviction_policy.h", type:"FileRecord"},
      source: fileIndexHeader + "#L29",
      note: "extraBytes 含原始 Key、文件尾和直写填充。叶目录名使用短字符串内联存储。",
      related: [["写入预留", "ubsio-boostio/src/underfs/local_system.cpp#L384"],
        ["索引登记", "ubsio-boostio/src/underfs/lru_eviction_policy.cpp#L111"]],
      declaration: `struct FileRecord {
    FileRecord() = default;

    FileRecord(std::string path, uint32_t valueSize, uint16_t extraBytes) noexcept
        : leaf(std::move(path)), valueSize(valueSize), extraBytes(extraBytes) {}

    uint64_t GetFileSize() const noexcept
    {
        return static_cast<uint64_t>(valueSize) + extraBytes;
    }

    std::string leaf;
    uint32_t valueSize{0};
    uint16_t extraBytes{0};
};`,
      members: [{name: "leaf", type: "string"}, {name: "valueSize", type: "u32"},
        {name: "extraBytes", type: "u16"}]
    },
    FileEvictionNode: {
      probe: {header:"file_eviction_policy.h", type:"FileEvictionNode"},
      source: fileIndexHeader + "#L49",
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
      source: fileIndexHeader + "#L59",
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
      name: "FileIndex 哈希节点", source: fileIndexHeader + "#L66",
      declaration: "using FileIndex = std::unordered_map<std::string, IndexedFile>;",
      members: [{name: "next", type: "pointer"}, {name: "key", type: "string"},
        {name: "value", type: "IndexedFile"}, {name: "cachedHash", type: "u64"}]
    }
  },
  // The six-character leaf is inline. Only the outer node has an allocation.
  allocations: [{type: "FileIndexNode", owners: {file: 1}, keyCopies: 1, bucketAllowance: 14}],
  disk: {keyInFooter: true, footerFixed: 11, writeAlignment: 512, block: 4096, firstDirectories: 256, leafDirectories: 1048576,
    capacityLimitPercent: 99, maxCapacityGiB: 0x7fffffff, highPercent: 90, checkIntervalSeconds: 10,
    source: "ubsio-boostio/src/underfs/local_system.cpp#L910",
    configSource: "ubsio-boostio/src/config/bio_config_instance.h#L113"}
};
