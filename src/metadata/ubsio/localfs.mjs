import {byteCount} from "../abi.mjs";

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
  disk: {footerFixed: 11, block: 4096, firstDirectories: 256, leafDirectories: 1048576,
    quotaPercent: 90, highPercent: 90, source: "ubsio-boostio/src/underfs/local_system.cpp"}
};

export function createLocalFsBudget(model, distribute) {
  const {disk} = model.layout;
  const index = model.scenario("file");
  const fixedIndex = BigInt(model.bytes(model.scenario("process")));
  const diskBlock = BigInt(disk.block);
  function file(value, length) {
    const footer = length + disk.footerFixed;
    const logical = value + footer;
    return {value, length, footer, logical, blocks: Math.ceil(logical / disk.block) * disk.block,
      index: model.bytes(index, length)};
  }
  function limits(diskBytes) {
    const quota = BigInt(diskBytes) * BigInt(disk.quotaPercent) / 100n;
    const high = quota * BigInt(disk.highPercent) / 100n;
    return {quota: byteCount(quota), high: byteCount(high)};
  }
  function indexBytes(files, counts) {
    return byteCount(files.reduce((sum, f, i) => sum + BigInt(counts[i]) * BigInt(f.index), fixedIndex));
  }
  function totals(files, counts) {
    let keys = 0, logical = 0n, blocks = 0n;
    files.forEach((f, i) => {
      const count = BigInt(counts[i]);
      keys += counts[i];
      logical += count * BigInt(f.logical);
      blocks += count * BigInt(f.blocks);
    });
    const occupied = slots => Math.round(-slots * Math.expm1(keys * Math.log1p(-1 / slots)));
    const directory = disk.block * (occupied(disk.firstDirectories) + occupied(disk.leafDirectories));
    return {keys, logical: byteCount(logical), blocks: byteCount(blocks), directory, index: indexBytes(files, counts), counts};
  }
  function capacity(files, logicalLimit, diskBytes) {
    const weight = files.reduce((sum, f) => sum + f.sequenceKeys, 0);
    if (!weight) return null;
    const usage = keys => totals(files, distribute(files, weight, keys));
    const smallest = files.reduce((min, f) => Math.min(min, f.logical), Infinity);
    const limit = BigInt(logicalLimit), available = BigInt(diskBytes);
    // At 1000 PiB the block count is below 2^48, so the search uses exact Number key counts.
    let low = 0, high = Math.min(Number(limit / BigInt(smallest)), Number(available / diskBlock));
    while (low < high) {
      const middle = low + Math.ceil((high - low) / 2);
      const trial = usage(middle);
      if (trial.logical <= limit && BigInt(trial.blocks) + BigInt(trial.directory) <= available) low = middle;
      else high = middle - 1;
    }
    return usage(low);
  }
  return {model, file, indexBytes, fixedIndex, limits, totals, capacity};
}
