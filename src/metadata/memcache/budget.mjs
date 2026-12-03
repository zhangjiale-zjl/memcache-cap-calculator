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
  function landing(files, backendCounts) {
    let common = 0;
    const extras = [0, 0];
    files.forEach((file, i) => {
      const overlap = Math.min(file.dramKeys[1], backendCounts[i]);
      const backendOnly = backendCounts[i] - overlap;
      common += overlap;
      services.forEach(({model, sharedIncrement, backend}, service) => {
        extras[service] += overlap * model.bytes(sharedIncrement, file.length) +
          backendOnly * model.bytes(backend, file.length);
      });
    });
    return {common, extraMeta: extras[0], extraLocal: extras[1]};
  }
  return {perKey, landing, fixedMeta: ms.process, fixedLocal: ls.process};
}
