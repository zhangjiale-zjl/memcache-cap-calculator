import {metaServiceLayout} from "./meta-service.mjs";
import {localServiceLayout} from "./local-service.mjs";
import {localFsLayout} from "./localfs.mjs";
import {wcacheLayout} from "./wcache.mjs";
import observations from "./observations.json" with {type: "json"};

// Linux LP64 snapshots used by this calculator. Container nodes with only a
// measured malloc charge are recorded as heapBytes in their owning component.
export const memcacheProfile = {
  source: "https://gitcode.com/Ascend/memcache",
  sourceLines: {rpcKey: 140, ssdBlob: 1770, lru: 101, descriptors: 648},
  revision: "9922c255e915f0af42545ee8056878abb49ac7c5",
  abi: "AArch64 · libstdc++ ABI 0 · glibc 2.35",
  cxx11Abi: 0, pointer: 8, alignment: 16, mallocHeader: 8, minChunk: 32,
  stringObject: 8, stringPrefix: 24, inlineChars: -1
};

export const ubsioProfile = {
  source: "https://gitcode.com/openeuler/ubs-io",
  maxKeyBytes: 255,
  revision: "ac2485528f6a33e7ad579ad3cbc0234b4c151a74",
  sourceTree: "f6dd32c37bd656b912f2451b0d79a70575a711a1",
  abi: "x86-64 · libstdc++ ABI 1 · glibc 2.43",
  cxx11Abi: 1, pointer: 8, alignment: 16, mallocHeader: 8, minChunk: 32,
  stringObject: 32, stringPrefix: 0, inlineChars: 15
};

// Git commit date of the MemCache revision used for this budget.
const commitDate = "2026-11-09";
const id = "1.3.1";

export default {
  id, label: "v" + id, commitDate,
  memcacheProfile, ubsioProfile, metaServiceLayout, localServiceLayout, localFsLayout, wcacheLayout, observations
};
