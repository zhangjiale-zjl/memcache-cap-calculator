import {metaServiceLayout} from "./meta-service.mjs";
import {localServiceLayout} from "./local-service.mjs";
import {localFsLayout} from "./localfs.mjs";
import {wcacheLayout} from "./wcache.mjs";
import observations from "./observations.json" with {type: "json"};

// Linux LP64 snapshots used by this calculator. Container nodes with only a
// measured malloc charge are recorded as heapBytes in their owning component.
export const memcacheProfile = {
  source: "https://gitcode.com/Ascend/memcache",
  sourceLines: {rpcKey: 145, ssdBlob: 1795, lru: 190, descriptors: 618},
  revision: "409a63d3f5a89e2dfad49c59291b1026b56c8e84",
  abi: "AArch64 · libstdc++ ABI 0 · glibc 2.35",
  cxx11Abi: 0, pointer: 8, alignment: 16, mallocHeader: 8, minChunk: 32,
  stringObject: 8, stringPrefix: 24, inlineChars: -1
};

export const ubsioProfile = {
  source: "https://gitcode.com/openeuler/ubs-io",
  // The public revision contains the same file-index declarations as the measured tree.
  sourceRevision: "b63d767f82ed02cb4bace24a914a527958bdabfa",
  revision: "7516850f0142d4b673d151c39039f6fd478c4407",
  sourceTree: "fca670e887771e9c5bcc46098b6743bcc46b049c",
  abi: "x86-64 · libstdc++ ABI 1 · glibc 2.43",
  cxx11Abi: 1, pointer: 8, alignment: 16, mallocHeader: 8, minChunk: 32,
  stringObject: 32, stringPrefix: 0, inlineChars: 15
};

// Git commit date of the MemCache revision used for this budget.
const commitDate = "2026-11-24";
const id = "latest";

export default {
  id, label: "latest-" + commitDate.slice(5), commitDate,
  memcacheProfile, ubsioProfile, metaServiceLayout, localServiceLayout, localFsLayout, wcacheLayout, observations
};
