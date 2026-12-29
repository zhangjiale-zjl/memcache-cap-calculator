import {byteCount} from "../abi.mjs";

const bytesPerGiB = 1n << 30n;
const percentScale = 100n;

export function createLocalFsBudget(model, distribute) {
  const {disk} = model.layout;
  const index = model.scenario("file");
  const fixedIndex = BigInt(model.bytes(model.scenario("process")));
  const diskBlock = BigInt(disk.block);
  const writeAlignment = disk.writeAlignment ?? 1;
  const hasWatermark = disk.highPercent != null;
  const capacityLabel = hasWatermark ? "启动时可用容量" : "文件系统总容量";
  function file(value, length) {
    const footer = (disk.keyInFooter ? length : 0) + disk.footerFixed;
    const logical = Math.ceil((value + footer) / writeAlignment) * writeAlignment;
    return {value, length, footer, logical, blocks: Math.ceil(logical / disk.block) * disk.block,
      index: model.bytes(index, length)};
  }
  // LocalSystem::InitializeCapacity snapshots f_bavail. The UI models one slot
  // with the automatic quota. A configured quota must be strictly below the cap.
  function limits(availableBytes, capacityInGb = 0) {
    if (!hasWatermark) return {quota:availableBytes, high:availableBytes};
    let quota = BigInt(availableBytes);
    if (capacityInGb !== 0) {
      if (!Number.isInteger(capacityInGb) || capacityInGb < 0 || capacityInGb > disk.maxCapacityGiB) {
        throw new RangeError("capacity_in_gb 必须为 0 到 " + disk.maxCapacityGiB + " 的整数");
      }
      const requested = BigInt(capacityInGb) * bytesPerGiB;
      if (requested * percentScale >= quota * BigInt(disk.capacityLimitPercent)) {
        throw new RangeError("显式配额须小于启动时可用容量的 " + disk.capacityLimitPercent + "%");
      }
      quota = requested;
    }
    const high = quota * BigInt(disk.highPercent) / percentScale;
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
  return {model, file, indexBytes, fixedIndex, hasWatermark, capacityLabel, limits, totals, capacity};
}
