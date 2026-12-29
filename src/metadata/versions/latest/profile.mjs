import {metaServiceLayout} from "./meta-service.mjs";
import {localServiceLayout} from "./local-service.mjs";
import {localFsLayout} from "./localfs.mjs";
import {wcacheLayout} from "./wcache.mjs";
import observations from "./observations.json" with {type: "json"};

// Linux LP64 snapshots used by this calculator. Container nodes with only a
// measured malloc charge are recorded as heapBytes in their owning component.
export const memcacheProfile = {
  source: "https://gitcode.com/Ascend/memcache",
  sourceLines: {rpcKey: 140, ssdBlob: 2268, lru: 398, descriptors: 676},
  revision: "5c6f24a39991ff51c3fe92263cb6742f40395490",
  abi: "AArch64 · libstdc++ ABI 0 · glibc 2.35",
  cxx11Abi: 0, pointer: 8, alignment: 16, mallocHeader: 8, minChunk: 32,
  stringObject: 8, stringPrefix: 24, inlineChars: -1
};

export const ubsioProfile = {
  source: "https://gitcode.com/openeuler/ubs-io",
  maxKeyBytes: 256,
  revision: "279f063d2662e94806f897c4828cdabce340279e",
  sourceTree: "fc153b246b12dc6da28620da833c94130256515c",
  abi: "x86-64 · libstdc++ ABI 1 · glibc 2.43",
  cxx11Abi: 1, pointer: 8, alignment: 16, mallocHeader: 8, minChunk: 32,
  stringObject: 32, stringPrefix: 0, inlineChars: 15
};

// Git commit date of the MemCache revision used for this budget.
const commitDate = "2026-12-28";
const id = "latest";

export default {
  id, label: "latest-" + commitDate.slice(5), commitDate,
  memcacheProfile, ubsioProfile, metaServiceLayout, localServiceLayout, localFsLayout, wcacheLayout, observations
};
