import {byteCount} from "../abi.mjs";

export function createLocalFsBudget(model, distribute) {
  const {disk} = model.layout;
  const index = model.scenario("file");
  const fixedIndex = BigInt(model.bytes(model.scenario("process")));
  const diskBlock = BigInt(disk.block);
  const writeAlignment = disk.writeAlignment ?? 1;
  const hasWatermark = disk.quotaPercent != null;
  function file(value, length) {
    const footer = (disk.keyInFooter ? length : 0) + disk.footerFixed;
    const logical = Math.ceil((value + footer) / writeAlignment) * writeAlignment;
    return {value, length, footer, logical, blocks: Math.ceil(logical / disk.block) * disk.block,
      index: model.bytes(index, length)};
  }
  function limits(diskBytes) {
    if (!hasWatermark) return {quota:diskBytes, high:diskBytes};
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
  return {model, file, indexBytes, fixedIndex, hasWatermark, limits, totals, capacity};
}
