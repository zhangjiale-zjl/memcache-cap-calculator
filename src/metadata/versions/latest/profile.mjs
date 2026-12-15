import {metaServiceLayout} from "./meta-service.mjs";
import {localServiceLayout} from "./local-service.mjs";
import {localFsLayout} from "./localfs.mjs";
import {wcacheLayout} from "./wcache.mjs";
import observations from "./observations.json" with {type: "json"};

// Linux LP64 snapshots used by this calculator. Container nodes with only a
// measured malloc charge are recorded as heapBytes in their owning component.
export const memcacheProfile = {
  source: "https://gitcode.com/Ascend/memcache",
  sourceLines: {rpcKey: 140, ssdBlob: 2157, lru: 217, descriptors: 678},
  revision: "46092f2a069804f6369960e57baf4cb4d8a9ad63",
  abi: "AArch64 · libstdc++ ABI 0 · glibc 2.35",
  cxx11Abi: 0, pointer: 8, alignment: 16, mallocHeader: 8, minChunk: 32,
  stringObject: 8, stringPrefix: 24, inlineChars: -1
};

export const ubsioProfile = {
  source: "https://gitcode.com/openeuler/ubs-io",
  maxKeyBytes: 256,
  revision: "3e66890db7f3981ac1e2abc429f6c9cef7a0d3b9",
  sourceTree: "ab82c3c3c830bced1d413e2b4ecfc8b79e825c1f",
  abi: "x86-64 · libstdc++ ABI 1 · glibc 2.43",
  cxx11Abi: 1, pointer: 8, alignment: 16, mallocHeader: 8, minChunk: 32,
  stringObject: 32, stringPrefix: 0, inlineChars: 15
};

// Git commit date of the MemCache revision used for this budget.
const commitDate = "2026-12-14";
const id = "latest";

export default {
  id, label: "latest-" + commitDate.slice(5), commitDate,
  memcacheProfile, ubsioProfile, metaServiceLayout, localServiceLayout, localFsLayout, wcacheLayout, observations
};
