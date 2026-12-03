// These descriptions consume the very same ownership records as the estimator.
// Only the dated probe observation is independent of the current budget.
export function formatCost(terms, symbolicBuckets = false) {
  const parts = [];
  const constant = terms.fixed + (symbolicBuckets ? 0 : terms.allowance);
  if (constant) parts.push([constant, String(Math.abs(constant))]);
  if (terms.strings) {
    const copies = Math.abs(terms.strings);
    parts.push([terms.strings, copies === 1 ? "S" : copies + "×S"]);
  }
  if (symbolicBuckets && terms.allowance) parts.push([terms.allowance, "H"]);
  return parts.map(([coefficient, text], i) =>
    (coefficient < 0 ? (i ? " − " : "−") : (i ? " + " : "")) + text).join("") || "0";
}

export function structureEquation(model, owner) {
  const total = model.scenario(owner);
  const parts = total.rows.map(row => {
    const text = formatCost(row, row.allowance === total.allowance);
    return text.includes(" + ") ? "(" + text + ")" : text;
  });
  return model.layout.name + " = " + (parts.join(" + ") || "0") + " = " + formatCost(total, true);
}

function namedContributions(model, owner, previous) {
  const rows = state => new Map(model.scenario(state).rows.map(row => [row.allocation, formatCost(row)]));
  const after = rows(owner), before = previous ? rows(previous) : new Map();
  const parts = [];
  for (const allocation of model.layout.allocations) {
    const current = after.get(allocation) ?? "0", prior = before.get(allocation) ?? "0";
    if (current === prior) continue;
    const name = model.layout.types[allocation.type].name ?? allocation.type;
    const cost = prior === "0" ? current : current + " − " + (prior.includes(" + ") ? "(" + prior + ")" : prior);
    parts.push(name + " " + cost);
  }
  return parts.length ? "（" + parts.join("、") + "）" : "";
}

function basisCode(doc, value) {
  const code = doc.createElement("code");
  code.textContent = value;
  return code;
}

function sourceUrl(profile, path) {
  return profile.source + "/blob/" + profile.revision + "/" + path;
}

function populateStructureRows(body, model) {
  const doc = body.ownerDocument;
  const budget = model.scenario("dram");
  body.replaceChildren();
  for (const [i, row] of budget.rows.entries()) {
    const {id, type} = row, name = type.name ?? id;
    const tr = body.insertRow(), th = doc.createElement("th");
    th.scope = "row";
    tr.append(th);
    if (type.declaration || type.source) {
      const anchor = "mc-structure-" + id;
      const target = doc.getElementById(anchor) ? anchor + "-" + model.layout.name.toLowerCase() + "-" + i : anchor;
      th.style.setProperty("--mc-popover-anchor", "--" + target);
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "mc-popover-trigger";
      button.setAttribute("popovertarget", target);
      button.append(basisCode(doc, name));
      th.append(button);

      const detail = doc.createElement("section");
      detail.id = target;
      detail.className = "mc-popover mc-structure-popover";
      detail.setAttribute("popover", "auto");
      detail.setAttribute("aria-labelledby", target + "-heading");
      const heading = doc.createElement("h4");
      heading.id = target + "-heading";
      heading.append(basisCode(doc, name));
      detail.append(heading);
      if (type.declaration) {
        const pre = doc.createElement("pre");
        pre.append(basisCode(doc, type.declaration));
        detail.append(pre);
      }
      if (type.source) {
        const sources = doc.createElement("div");
        sources.className = "mc-source-links";
        for (const [label, path] of [["查看源码", type.source], ...(type.related ?? [])]) {
          const link = doc.createElement("a");
          link.href = sourceUrl(model.abi.profile, path);
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          link.textContent = label + " ↗";
          sources.append(link);
        }
        detail.append(sources);
      }
      th.append(detail);
    } else {
      th.append(basisCode(doc, name));
    }
    if (type.kind) th.append(" " + type.kind);
    const note = doc.createElement("span");
    note.className = "mc-secondary mc-basis-fields";
    note.textContent = type.note ?? "";
    if (type.size !== undefined) note.append(" sizeof " + type.size + " B");
    th.append(note);
    const text = formatCost(row, row.allowance === budget.allowance);
    tr.insertCell().textContent = text + (row.strings || row.allowance ? "" : " B");
  }
}

export function renderMetadataBasis(doc, meta, local, fs, observations) {
  const part = id => doc.getElementById("mc-" + id);
  const set = (id, text) => { part(id).textContent = text; };
  const profile = meta.abi.profile, fsAbi = fs.model.abi.profile;
  const allowance = meta.scenario("dram").allowance;
  populateStructureRows(part("meta-structures"), meta);
  populateStructureRows(part("local-structures"), local);
  const revision = part("metadata-commit");
  revision.href = profile.source + "/commit/" + profile.revision;
  revision.replaceChildren(basisCode(doc, profile.revision), " ↗");
  for (const link of doc.querySelectorAll("[data-memcache-source]")) {
    link.href = sourceUrl(profile, link.dataset.memcacheSource);
  }
  set("meta-profile", profile.abi + "。按单副本、写入完成且租约已释放时的常驻堆块计算。每条活跃租约另占 " +
    meta.bytes(meta.scenario("activeLease")) + " B。");
  const keyOverhead = profile.stringPrefix + 1 + profile.mallocHeader;
  set("term-storage", "一份 Key 字符区含 " + profile.stringPrefix + " B 字符串头、1 B 终止符和 " +
    profile.mallocHeader + " B 分配器开销，按 " + profile.alignment + " B 对齐。");
  set("term-buckets", "哈希桶由所有 Key 分摊。桶指针 " + profile.pointer + " B，当前按 " + allowance + " B/Key 预算。");
  set("equation-string", "S = align" + profile.alignment + "(L + " + keyOverhead + ")");
  set("equation-meta", structureEquation(meta, "dram"));
  set("equation-local", structureEquation(local, "dram"));
  set("equation-shared", "共有 Key 的新增开销 · " + [meta, local].map(model =>
    model.layout.name + " " + formatCost(model.delta("shared", "dram")) + " B" +
    namedContributions(model, "shared", "dram")).join("，") + "。");
  for (const [id, model] of [["meta", meta], ["local", local]]) {
    set("equation-backend-" + id, "仅后端 Key · " + model.layout.name + " = " +
      formatCost(model.scenario("backend")) + " B" + namedContributions(model, "backend"));
  }
  function fixedNote(id, models) {
    const costs = models.flatMap(model => model.scenario("process").rows.map(row =>
      model.layout.name + " " + (row.type.name ?? row.id) + " " + model.bytes(row) + " B"));
    part(id).hidden = costs.length === 0;
    set(id, costs.length ? "每个进程另计 " + costs.join("、") + "。" : "");
  }
  fixedNote("mem-fixed-note", [meta, local]);
  fixedNote("fs-fixed-note", [fs.model]);

  const rpc = observations.memcacheRpc;
  set("mem-observation", "提交 " + rpc.revision.slice(0,8) + " 的 RPC 实测，Key 长 " + rpc.keyLength +
    " B、Value 长 " + rpc.valueBytes + " B。进程堆增量为 MetaService " + rpc.metaHeapBytesPerKey +
    " B/Key、LocalService " + rpc.localHeapBytesPerKey + " B/Key。当前结构预算分别为 " +
    meta.bytes(meta.scenario("dram"), rpc.keyLength) + " 和 " + local.bytes(local.scenario("dram"), rpc.keyLength) + " B/Key。");
  const {disk, types} = fs.model.layout;
  set("fs-environment", "单机、单 slot、单副本，按 " + disk.block / 1024 + " KiB ext4 估算。");
  set("fs-file-formula", "文件尾 = L + " + disk.footerFixed + " B，逻辑长度 = V + 文件尾，文件数据块按 " + disk.block + " B 对齐。");
  set("fs-quota-formula", "配额 = ⌊文件系统总量 × " + disk.quotaPercent + "%⌋，高水位 = ⌊配额 × " + disk.highPercent + "%⌋");
  const index = fs.model.scenario("file");
  set("fs-index-formula", index.rows.flatMap(row => {
    const parts = [];
    if (row.fixed) parts.push((row.type.name ?? row.id) + " " + row.fixed + " B");
    if (row.strings) parts.push(row.strings + " 份原始 Key 字符区");
    if (row.allowance) parts.push("桶与分配器摊销约 " + row.allowance + " B");
    return parts;
  }).join(" + ") || "0 B");
  const embedded = new Set();
  function collect(id) {
    if (!types[id] || embedded.has(id)) return;
    for (const member of types[id].members ?? []) collect(member.type);
    if (types[id].heapBytes === undefined) embedded.add(id);
  }
  for (const row of index.rows) collect(row.id);
  const sizes = [...embedded].map(id => id + " " + fs.model.sizeOf(id).size + " B");
  set("fs-abi-note", fsAbi.abi + "（提交 " + fsAbi.revision.slice(0,8) + "）。Key 长度 ≤ " + fsAbi.inlineChars +
    " B 时字符内联，长 Key 字符区为 max(" + fsAbi.minChunk + ", align" + fsAbi.alignment + "(L + " +
    (fsAbi.stringPrefix + 1 + fsAbi.mallocHeader) + ")) B。布局（含内嵌成员）为 " +
    (sizes.join("、") || "已测量的分配块") + "。");
  const observation = observations.localFsIndex;
  const measured = observation.samples.map(sample => sample.heapBytes / sample.keys);
  set("fs-observation", "提交 " + observation.revision.slice(0,8) + " 的 " + observation.keyLength + " B Key 实测为 " +
    Math.min(...measured).toFixed(3) + "～" + Math.max(...measured).toFixed(3) +
    " B/Key。当前结构预算为 " + fs.model.bytes(index, observation.keyLength) + " B/Key。");
}
