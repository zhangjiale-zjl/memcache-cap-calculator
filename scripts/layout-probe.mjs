import {readFile, writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {compileOwnership, createBudgetAbi} from "../src/metadata/abi.mjs";
import {versions, defaultVersionId} from "../src/metadata/index.mjs";

function probeFamily(name, versionId) {
  const version = versions.find(item => item.id === versionId);
  if (!version) throw new Error("Unknown metadata version: " + versionId);
  if (name === "memcache") return {namespace:"ock::mmc", profile:version.memcacheProfile,
    layouts:[version.metaServiceLayout, version.localServiceLayout]};
  if (name === "ubsio") return {namespace:"ock::bio", profile:version.ubsioProfile,
    layouts:[version.localFsLayout, version.wcacheLayout]};
  throw new Error("Unknown probe family: " + name);
}

function entries(family) {
  return family.layouts.flatMap(layout => Object.entries(layout.types)
    .filter(([, type]) => type.probe)
    .map(([id, type]) => ({id, type, layout})));
}

export function probeSource(familyName, versionId = defaultVersionId) {
  const family = probeFamily(familyName, versionId), rows = entries(family);
  const headers = [...new Set(rows.map(row => row.type.probe.header))].sort();
  const prints = rows.map(({id, type}) => {
    const probe = type.probe;
    return probe.type ? '    report<' + probe.type + '>(' + JSON.stringify(id) + ');' :
      '    retainedBuckets<' + probe.bucketsOf + '>(' + JSON.stringify(id) + ');';
  });
  return `// ${familyName} / ${versionId} / reference ${family.profile.revision}
#include <cstdio>
#include <list>
#include <map>
#include <string>
#include <type_traits>
#include <unordered_map>
#include <unordered_set>
#include <vector>
#include <gnu/libc-version.h>
#include <sys/utsname.h>
${headers.map(h => '#include "' + h + '"').join("\n")}

template <typename Container>
using HashNode = std::__detail::_Hash_node<typename Container::value_type,
    std::__cache_default<typename Container::key_type, typename Container::hasher>::value>;

template <typename Container>
using ListNode = std::_List_node<typename Container::value_type>;

template <typename T>
void report(const char *name)
{
    std::printf("%s %zu %zu\\n", name, sizeof(T), alignof(T));
}

template <typename Set>
void retainedBuckets(const char *name)
{
    Set clients;
    clients.insert(1);
    clients.erase(1);
    std::printf("%s %zu %zu\\n", name, clients.bucket_count() * sizeof(void *), alignof(void *));
}

int main()
{
    using namespace ${family.namespace};
    struct utsname host{};
    if (uname(&host) != 0) return 1;
    std::puts(${JSON.stringify("baseline " + versionId + " " + familyName + " " + family.profile.revision)});
    std::printf("abi %d\\npointer %zu\\nplatform %s glibc %s\\n", _GLIBCXX_USE_CXX11_ABI, sizeof(void *),
        host.machine, gnu_get_libc_version());
${prints.join("\n")}
}
`;
}

export function checkLayout(familyName, report, versionId = defaultVersionId) {
  const family = probeFamily(familyName, versionId), abi = createBudgetAbi(family.profile);
  const actual = new Map();
  for (const line of report.trim().split(/\r?\n/)) {
    const [id, ...values] = line.trim().split(/\s+/);
    if (actual.has(id)) throw new Error("Duplicate probe entry " + id);
    actual.set(id, values);
  }
  // Historical probe output identifies the ABI and platform only.
  const baseline = actual.get("baseline");
  if (baseline && baseline.join(" ") !== [versionId, familyName, family.profile.revision].join(" ")) {
    throw new Error("Probe baseline mismatch: " + baseline.join(" "));
  }
  if (Number(actual.get("abi")?.[0]) !== family.profile.cxx11Abi ||
      Number(actual.get("pointer")?.[0]) !== family.profile.pointer) throw new Error("Probe ABI / pointer width mismatch");
  const models = new Map(family.layouts.map(layout => [layout, compileOwnership(layout, abi)]));
  const problems = [];
  const rows = entries(family);
  for (const {id, type, layout} of rows) {
    const [size, alignment] = (actual.get(id) ?? []).map(Number);
    if (!Number.isSafeInteger(size) || !Number.isSafeInteger(alignment)) {
      problems.push(id + " missing or invalid");
    } else if (type.heapBytes !== undefined) {
      if (abi.chunk(size) !== type.heapBytes) problems.push(id + " heap " + abi.chunk(size) + " vs " + type.heapBytes);
    } else {
      const expected = models.get(layout).sizeOf(id);
      if (size !== expected.size || alignment !== expected.align) {
        problems.push(id + " sizeof/alignof " + size + "/" + alignment + " vs " + expected.size + "/" + expected.align);
      }
    }
  }
  if (problems.length) throw new Error([actual.get("platform")?.join(" ") + " / " + family.profile.abi, ...problems].join("\n"));
  return {version:versionId, entries:rows.length, platform:actual.get("platform")?.join(" "), profile:family.profile.abi};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, family, file, version, ...extra] = process.argv.slice(2);
  if (!file || extra.length || !["generate","check"].includes(action)) {
    throw new Error("node scripts/layout-probe.mjs generate|check memcache|ubsio FILE [VERSION]");
  }
  if (action === "generate") await writeFile(file, probeSource(family, version), "utf8");
  else console.log(checkLayout(family, await readFile(file, "utf8"), version));
}
