export const maxPrefixPercent = 100;

// At group_size=1, the forward and alternating traversals visit the same
// number of distinct prefixes, including an incomplete first sweep.
export function datasetBlocksPerShard(groups, length, {requestCount, reuseInterval, prefixPercent}) {
  const prefixLength = Math.floor(length * prefixPercent / maxPrefixPercent);
  const requests = BigInt(requestCount);
  const repeated = requests - BigInt(Math.min(requestCount, reuseInterval));
  const result = [];
  let totalKeys = 0n;
  for (const group of groups) {
    const wholeBlocks = Math.floor(length / group.span);
    const prefixBlocks = Math.floor(prefixLength / group.span);
    // Windowed groups retain the tail. For checkpoints, estimate their
    // positions at equal intervals among the completed blocks.
    let shared = Math.max(0, prefixBlocks - (wholeBlocks - group.blocks));
    if (group.checkpointed && wholeBlocks > 0) {
      shared = Math.floor(prefixBlocks * group.blocks / wholeBlocks);
    }
    const blocks = requests * BigInt(group.blocks) - repeated * BigInt(shared);
    totalKeys += blocks * BigInt(group.variants.length);
    if (totalKeys > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    result.push(Number(blocks));
  }
  return result;
}
