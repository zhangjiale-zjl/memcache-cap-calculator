import {byteCount} from "../abi.mjs";

// Each service exposes a whole-key cost in each residency state. The extra
// charge for an overlapping Key is the difference between two whole states.
export function createMemcacheBudget(meta, local) {
  const services = [meta, local].map(model => ({
    model, dram: model.scenario("dram"), backend: model.scenario("backend"),
    sharedIncrement: model.delta("shared", "dram"), process: model.bytes(model.scenario("process"))
  }));
  const [ms, ls] = services;
  function perKey(length) {
    return {storage: meta.abi.keyHeap(length), meta: meta.bytes(ms.dram, length), local: local.bytes(ls.dram, length)};
  }
  function landing(files, backendCounts, {breakdown = false} = {}) {
    const sharedCounts = files.map((file, i) => Math.min(file.dramKeys, backendCounts[i]));
    const backendOnlyCounts = backendCounts.map((count, i) => count - sharedCounts[i]);
    function summarize(counts, scenario) {
      const keys = counts.reduce((sum, count) => sum + count, 0);
      const costs = services.map(service => {
        let bytes = 0n;
        const rates = new Set();
        files.forEach((file, i) => {
          const count = counts[i];
          if (keys && !count) return;
          const rate = service.model.bytes(service[scenario], file.length);
          bytes += BigInt(count) * BigInt(rate);
          rates.add(rate);
        });
        return {bytes, rates: [...rates]};
      });
      return {keys, counts, costs};
    }
    const shared = summarize(sharedCounts, "sharedIncrement");
    const backendOnly = summarize(backendOnlyCounts, "backend");
    const totals = {
      common: shared.keys,
      extraMeta: byteCount(shared.costs[0].bytes + backendOnly.costs[0].bytes),
      extraLocal: byteCount(shared.costs[1].bytes + backendOnly.costs[1].bytes)
    };
    return breakdown ? {...totals, shared, backendOnly} : totals;
  }
  return {perKey, landing, fixedMeta: ms.process, fixedLocal: ls.process};
}
