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
  return profile.source + "/blob/" + (profile.sourceRevision ?? profile.revision) + "/" + path;
}

function populateStructureRows(body, model, owner) {
  const doc = body.ownerDocument;
  const budget = model.scenario(owner);
  body.replaceChildren();
  function addStructure(id, cost, seen, parent) {
    const type = model.layout.types[id], name = type.name ?? id;
    const tr = body.insertRow(), th = doc.createElement("th");
    th.scope = "row";
    tr.append(th);
    const hasSource = Boolean(type.source && model.abi.profile.source);
    const {declaration} = type;
    if (declaration || hasSource) {
      const anchor = "mc-structure-" + id;
      const target = doc.getElementById(anchor) ? anchor + "-" + body.id + "-" + body.rows.length : anchor;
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
      if (declaration) {
        const pre = doc.createElement("pre");
        pre.append(basisCode(doc, declaration));
        detail.append(pre);
      }
      if (hasSource) {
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
    const size = type.members ? model.sizeOf(id).size : type.size;
    note.textContent = [type.note, parent && "内嵌于 " + parent,
      size !== undefined ? "sizeof " + size + " B" : ""].filter(Boolean).join(" · ");
    if (note.textContent) th.append(note);
    tr.insertCell().textContent = cost;
    for (const member of type.members ?? []) {
      if (!Object.hasOwn(model.layout.types, member.type) || seen.has(member.type)) continue;
      seen.add(member.type);
      addStructure(member.type, "计入外层", seen, name);
    }
  }
  for (const row of budget.rows) {
    const text = formatCost(row, row.allowance === budget.allowance);
    addStructure(row.id, text + (row.strings || row.allowance ? "" : " B"), new Set([row.id]));
  }
}

export function renderMetadataBasis(doc, meta, local, fs, {observations}) {
  const part = id => doc.getElementById("mc-" + id);
  const set = (id, text) => { part(id).textContent = text; };
  const profile = meta.abi.profile, fsAbi = fs.model.abi.profile;
  const allowance = meta.scenario("dram").allowance;
  populateStructureRows(part("meta-structures"), meta, "dram");
  populateStructureRows(part("local-structures"), local, "dram");
  populateStructureRows(part("fs-structures"), fs.model, "file");
  const revision = part("metadata-commit");
  revision.href = profile.source + "/commit/" + profile.revision;
  revision.replaceChildren(basisCode(doc, profile.revision), " ↗");
  for (const link of doc.querySelectorAll("[data-memcache-source]")) {
    link.href = sourceUrl(profile, link.dataset.memcacheSource + "#L" + profile.sourceLines[link.dataset.location]);
  }
  set("meta-profile", profile.abi + "。按单副本、写入完成且租约已释放时的常驻堆块计算。每条活跃租约另占 " +
    meta.bytes(meta.scenario("activeLease")) + " B。");
  const keyOverhead = profile.stringPrefix + 1 + profile.mallocHeader;
  set("term-storage", "一份 Key 字符区含 " + profile.stringPrefix + " B 字符串头、1 B 终止符和 " +
    profile.mallocHeader + " B 分配器开销，按 " + profile.alignment + " B 对齐。");
  set("term-buckets", "哈希桶由所有 Key 分摊。桶指针 " + profile.pointer + " B，当前按 " + allowance + " B/Key 预算。");
  const inlineRule = profile.inlineChars < 0 ? "" : "L ≤ " + profile.inlineChars + " 时 S = 0；其余 ";
  set("equation-string", inlineRule + "S = max(" + profile.minChunk + ", align" + profile.alignment + "(L + " + keyOverhead + "))");
  set("equation-meta", structureEquation(meta, "dram"));
  set("equation-local", structureEquation(local, "dram"));
  for (const [id, model] of [["meta", meta], ["local", local]]) {
    for (const [prefix, scenario, previous] of [["shared", "shared", "dram"], ["backend", "backend"]]) {
      const cost = previous ? model.delta(scenario, previous) : model.scenario(scenario);
      part("equation-" + prefix + "-" + id).dataset.costBasis =
        model.layout.name + " " + formatCost(cost) + " B" + namedContributions(model, scenario, previous);
    }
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
  set("mem-observation", rpc ? "提交 " + rpc.revision.slice(0,8) + " 的 RPC 实测，Key 长 " + rpc.keyLength +
    " B、Value 长 " + rpc.valueBytes + " B。进程堆增量为 MetaService " + rpc.metaHeapBytesPerKey +
    " B/Key、LocalService " + rpc.localHeapBytesPerKey + " B/Key。当前结构预算分别为 " +
    meta.bytes(meta.scenario("dram"), rpc.keyLength) + " 和 " + local.bytes(local.scenario("dram"), rpc.keyLength) + " B/Key。" :
    "本版本的 MemCache RPC 独立实测待采集。");
  const {disk} = fs.model.layout;
  const scope = fs.hasWatermark ? "高水位" : "盘满";
  set("fs-keys-label", scope + "落盘 Key 数");
  set("fs-scenario-label", "LocalFS " + scope + "计算");
  set("utilization-heading", fs.hasWatermark ? "存储池高水位" : "存储池预算占用");
  set("utilization-fs-label", fs.hasWatermark ? "LocalFS" : "LocalFS（盘满）");
  part("utilization-fs").title = scope + " Blob 容量 / 文件系统总容量";
  set("cap-limit-label", fs.hasWatermark ? "淘汰高水位" : "预算上限");
  set("cap-keys-label", fs.hasWatermark ? "高水位物理 Key" : "预算物理 Key");
  set("cap-blob-label", fs.hasWatermark ? "高水位 KV Blob" : "预算 KV Blob");
  const footerSize = disk.keyInFooter ? "L + " + disk.footerFixed : String(disk.footerFixed);
  set("fs-footer-heading", "文件尾（" + footerSize + " B）");
  set("fs-block-heading", "磁盘块占用（" + disk.block / 1024 + " KiB 对齐）");
  set("fs-environment", "单机、单 slot、单副本，按 " + disk.block / 1024 + " KiB ext4 估算。");
  set("fs-file-formula", "文件尾 = (" + footerSize + ") B，逻辑文件 = V + 文件尾，数据块 = align" + disk.block + "(逻辑文件)");
  set("fs-quota-formula", fs.hasWatermark ? "配额 = ⌊文件系统总容量 × " + disk.quotaPercent + "%⌋，高水位 = ⌊配额 × " + disk.highPercent + "%⌋" :
    "LocalSystem 按磁盘空间写入。按配置容量估算可驻留上限，计入文件数据块与两级目录。");
  const index = fs.model.scenario("file");
  set("fs-index-formula", "索引 = (" + formatCost(index, true) + ") B/Key");
  const fsCommit = doc.createElement(fsAbi.source ? "a" : "span");
  fsCommit.id = "mc-fs-commit";
  fsCommit.append(basisCode(doc, fsAbi.revision));
  if (fsAbi.source) {
    const sourceRevision = fsAbi.sourceRevision ?? fsAbi.revision;
    fsCommit.href = fsAbi.source + "/commit/" + sourceRevision;
    fsCommit.target = "_blank";
    fsCommit.rel = "noopener noreferrer";
    fsCommit.title = "UBSIO 源码提交 " + sourceRevision;
    fsCommit.append(" ↗");
  } else {
    fsCommit.className = "mc-source-pill";
  }
  part("fs-commit").replaceWith(fsCommit);
  const indexed = index.rows.length > 0;
  const report = part("fs-report");
  const reportHref = indexed ? doc.location.protocol === "file:" && report.dataset.reportHref : sourceUrl(fsAbi, disk.source);
  report.href = reportHref || "#mc-fs-observation";
  report.target = reportHref ? "_blank" : "_self";
  report.rel = "noopener noreferrer";
  report.textContent = indexed ? (reportHref ? "LocalFS 源码核算与实测报告 ↗" : "LocalFS 索引实测记录") : "LocalSystem 源码 ↗";
  set("fs-detail-description", indexed ? "MemCache 的 SSD 记录与 UBSIO 文件索引" : "MemCache 的 SSD 记录，LocalFS 按哈希路径定位文件");
  set("fs-abi-note", fsAbi.abi + (indexed ? "。每个已发布文件对应一条常驻索引。内嵌结构的字段和对齐填充计入外层哈希节点的堆块。" :
    "。LocalSystem 按 Key 的 SHA-256 生成文件路径，用户态常驻索引为 0 B/Key。"));
  part("fs-structures").closest("table").hidden = !indexed;
  part("fs-terms-heading").closest("section").hidden = !indexed;
  const fsKeyOverhead = fsAbi.stringPrefix + 1 + fsAbi.mallocHeader;
  set("fs-term-storage", "一份原始 Key 字符区的堆开销。L ≤ " + fsAbi.inlineChars +
    " B 时内联，S = 0。长 Key 按 max(" + fsAbi.minChunk + ", align" + fsAbi.alignment +
    "(L + " + fsKeyOverhead + ")) B 计。");
  set("fs-term-buckets", "哈希桶与分配器摊销，当前按 " + index.allowance + " B/Key 计。");
  const observation = observations.localFsIndex;
  if (!observation?.samples.length) {
    set("fs-observation", indexed ? "本版本的 LocalFS 文件索引独立实测待采集。" :
      "源码依据：LocalSystem::BuildFilePath 按需计算路径。文件内容为 Value，磁盘目录项和 inode 由文件系统管理。");
    return;
  }
  const measured = observation.samples.map(sample => sample.heapBytes / sample.keys);
  set("fs-observation", "实测对照 · 提交 " + observation.revision.slice(0,8) + " 的 " + observation.keyLength + " B Key 实测为 " +
    Math.min(...measured).toFixed(3) + "～" + Math.max(...measured).toFixed(3) +
    " B/Key。当前结构预算为 " + fs.model.bytes(index, observation.keyLength) + " B/Key。");
}
