const fileIndexHeader = "ubsio-boostio/src/underfs/file_eviction_policy.h";

export const localFsLayout = {
  name: "UBSIO LocalFS",
  types: {
    FileRecord: {
      probe: {header:"file_eviction_policy.h", type:"FileRecord"},
      source: fileIndexHeader + "#L29",
      members: [{name: "leaf", type: "string"}, {name: "sizeBytes", type: "u64"}]
    },
    FileEvictionNode: {
      probe: {header:"file_eviction_policy.h", type:"FileEvictionNode"},
      source: fileIndexHeader + "#L34",
      members: ["key", "previous", "next"].map(name => ({name, type: "pointer"}))
    },
    IndexedFile: {
      probe: {header:"file_eviction_policy.h", type:"IndexedFile"},
      source: fileIndexHeader + "#L44",
      members: [{name: "record", type: "FileRecord"}, {name: "eviction", type: "FileEvictionNode"},
        {name: "references", type: "u32"}]
    },
    FileIndexNode: {
      probe: {header:"file_eviction_policy.h", type:"HashNode<FileIndex>"},
      name: "FileIndex 哈希节点", source: fileIndexHeader + "#L51",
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
  const fixedIndex = model.bytes(model.scenario("process"));
  function file(value, length) {
    const footer = length + disk.footerFixed;
    const logical = value + footer;
    return {value, length, footer, logical, blocks: Math.ceil(logical / disk.block) * disk.block,
      index: model.bytes(index, length)};
  }
  function limits(diskBytes) {
    const quota = Math.floor(diskBytes * disk.quotaPercent / 100);
    return {quota, high: Math.floor(quota * disk.highPercent / 100)};
  }
  function indexBytes(files, counts) {
    return files.reduce((sum, f, i) => sum + counts[i] * f.index, fixedIndex);
  }
  function totals(files, counts) {
    const out = {keys: 0, logical: 0, blocks: 0, directory: 0, index: indexBytes(files, counts), counts};
    files.forEach((f, i) => {
      out.keys += counts[i];
      out.logical += counts[i] * f.logical;
      out.blocks += counts[i] * f.blocks;
    });
    const occupied = slots => Math.round(-slots * Math.expm1(out.keys * Math.log1p(-1 / slots)));
    out.directory = disk.block * (occupied(disk.firstDirectories) + occupied(disk.leafDirectories));
    return out;
  }
  function capacity(files, logicalLimit, diskBytes) {
    const weight = files.reduce((sum, f) => sum + f.sequenceKeys, 0);
    if (!weight) return null;
    const usage = keys => totals(files, distribute(files, weight, keys));
    const smallest = files.reduce((min, f) => Math.min(min, f.logical), Infinity);
    let low = 0, high = Math.min(Math.floor(logicalLimit / smallest), Math.floor(diskBytes / disk.block));
    while (low < high) {
      const middle = low + Math.ceil((high - low) / 2);
      const trial = usage(middle);
      if (trial.logical <= logicalLimit && trial.blocks + trial.directory <= diskBytes) low = middle;
      else high = middle - 1;
    }
    return usage(low);
  }
  return {model, file, indexBytes, limits, totals, capacity};
}
