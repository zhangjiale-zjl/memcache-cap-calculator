// Linux LP64 snapshots used by this calculator. Container nodes with only a
// measured malloc charge are recorded as heapBytes in their owning component.
export const memcacheProfile = {
  source: "https://gitcode.com/Ascend/memcache",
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

export function alignBytes(bytes, alignment) {
  return Math.ceil(bytes / alignment) * alignment;
}

export function byteCount(bytes) {
  return bytes >= BigInt(Number.MIN_SAFE_INTEGER) && bytes <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(bytes) : bytes;
}

export function createBudgetAbi(profile) {
  const chunk = bytes => bytes === 0 ? 0 :
    Math.max(profile.minChunk, alignBytes(bytes + profile.mallocHeader, profile.alignment));
  const keyHeap = length => length <= profile.inlineChars ? 0 : chunk(profile.stringPrefix + length + 1);
  return {profile, chunk, keyHeap};
}

// Only plain aggregates described by members are laid out here. Opaque C++
// classes and STL implementations use the measured size for the named ABI.
export function compileOwnership(layout, abi) {
  const {pointer, stringObject} = abi.profile;
  const primitives = {
    pointer: {size: pointer, align: pointer}, string: {size: stringObject, align: pointer},
    u32: {size: 4, align: 4}, u64: {size: 8, align: 8}
  };
  const sizes = new Map(), visiting = new Set();
  function integer(value, field, minimum = 0) {
    if (!Number.isSafeInteger(value) || value < minimum) throw new Error(layout.name + ": invalid " + field);
    return value;
  }
  for (const [id, type] of Object.entries(layout.types)) {
    const bases = [type.size, type.heapBytes, type.members].filter(value => value !== undefined);
    if (bases.length !== 1) throw new Error(layout.name + ": choose one size basis for " + id);
  }
  function sizeOf(id) {
    if (sizes.has(id)) return sizes.get(id);
    const type = layout.types[id] ?? primitives[id];
    if (!type || visiting.has(id)) throw new Error(layout.name + ": invalid embedded type " + id);
    visiting.add(id);
    let size = type.size, align = type.align ?? pointer;
    if (type.members) {
      size = 0;
      align = type.align ?? 1;
      for (const member of type.members) {
        const child = sizeOf(member.type);
        size = alignBytes(size, child.align) + child.size * integer(member.count ?? 1, id + " member count", 1);
        align = Math.max(align, child.align);
      }
      size = alignBytes(size, align);
    }
    integer(size, "sizeof " + id);
    integer(align, "alignof " + id, 1);
    const measured = {size, align};
    sizes.set(id, measured);
    visiting.delete(id);
    return measured;
  }

  for (const entry of layout.allocations) {
    if (!Object.hasOwn(layout.types, entry.type)) throw new Error(layout.name + ": unknown allocation " + entry.type);
    const type = layout.types[entry.type];
    if (type.heapBytes === undefined) sizeOf(entry.type);
    else integer(type.heapBytes, entry.type + " heapBytes");
    for (const [owner, copies] of Object.entries(entry.owners)) integer(copies, entry.type + " owner " + owner);
    integer(entry.keyCopies ?? 0, entry.type + " keyCopies");
    if (!Number.isFinite(entry.bucketAllowance ?? 0) || entry.bucketAllowance < 0) {
      throw new Error(layout.name + ": invalid bucket allowance for " + entry.type);
    }
  }
  const scenarios = new Map();
  function scenario(owner, bufferCapacity = 1) {
    const key = owner + "/" + bufferCapacity;
    if (scenarios.has(key)) return scenarios.get(key);
    const result = {fixed: 0, strings: 0, allowance: 0, rows: []};
    for (const entry of layout.allocations) {
      const count = entry.owners[owner] ?? 0;
      if (!count) continue;
      const type = layout.types[entry.type];
      const capacity = entry.buffer ? bufferCapacity : entry.capacity?.[owner] ?? 1;
      // An empty vector does not allocate a minimum-size malloc block.
      integer(capacity, entry.type + " capacity");
      let unit = type.heapBytes;
      if (unit === undefined) {
        const request = sizeOf(entry.type).size * capacity;
        unit = entry.raw ? request : abi.chunk(request);
      } else if (capacity !== 1) {
        throw new Error(layout.name + ": a vector requires an element sizeof for " + entry.type);
      }
      const row = {
        id: entry.type, allocation: entry, type, count, capacity, fixed: count * unit,
        strings: count * (entry.keyCopies ?? 0), allowance: count * (entry.bucketAllowance ?? 0)
      };
      result.rows.push(row);
      result.fixed += row.fixed;
      result.strings += row.strings;
      result.allowance += row.allowance;
    }
    scenarios.set(key, result);
    return result;
  }
  function bytes(terms, keyLength = 0) {
    return terms.fixed + terms.allowance + terms.strings * abi.keyHeap(keyLength);
  }
  function delta(after, before) {
    const a = scenario(after), b = scenario(before);
    return {fixed: a.fixed - b.fixed, strings: a.strings - b.strings, allowance: a.allowance - b.allowance};
  }
  return {layout, abi, sizeOf, scenario, bytes, delta};
}

// Key counts and weights are safe integers. Multiply them as BigInt to preserve rounding.
export function distributeStorageKeys(files, weight, keys) {
  let left = keys, remaining = weight;
  return files.map((file, i) => {
    if (i === files.length - 1) return left;
    const numerator = BigInt(left) * BigInt(file.sequenceKeys) + BigInt(Math.floor(remaining / 2));
    const count = Number(numerator / BigInt(remaining));
    left -= count;
    remaining -= file.sequenceKeys;
    return count;
  });
}
