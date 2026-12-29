(() => {
"use strict";
function poolPaths(caps) {
  return [0, 1].filter(layerwise => (layerwise ? caps.lw : caps.pool) !== "no");
}
const catalog = JSON.parse(document.getElementById("mc-catalog").textContent)
  .filter(model => poolPaths(modelCapabilities(model)).length > 0);
const profiles = new Map(catalog.map(p => [p.name, p]));
const root = document.getElementById("mc-app");
const part = id => document.getElementById("mc-" + id);
const form = part("form");
const fields = Object.fromEntries(Array.from(form.elements).filter(el => el.name).map(el => [el.name, el]));
const MiB = 2 ** 20, GiB = 2 ** 30, TiB = 2 ** 40, PiB = 2 ** 50;
const maxCapacityGiB = 1000 * PiB / GiB;
const number = new Intl.NumberFormat("zh-CN", {maximumFractionDigits:3});
const money = new Intl.NumberFormat("zh-CN", {minimumFractionDigits:2, maximumFractionDigits:2});
const budgetPercent = new Intl.NumberFormat("zh-CN", {style:"percent", maximumFractionDigits:3});
const sharePercent = new Intl.NumberFormat("zh-CN", {style:"percent", minimumFractionDigits:1, maximumFractionDigits:1});
const {versions, defaultVersionId} = JSON.parse(part("baselines").textContent);
const versionTrigger = part("version-trigger"), versionPanel = part("version-popover");
const versionOptions = versionPanel.querySelector(".mc-version-options");
let metaCosts, memCache, priceGroups, scalePool, localFs, wcache;

function selectVersion(version) {
  const memAbi = createBudgetAbi(version.memcacheProfile), ubsAbi = createBudgetAbi(version.ubsioProfile);
  metaCosts = compileOwnership(version.metaServiceLayout, memAbi);
  const localCosts = compileOwnership(version.localServiceLayout, memAbi);
  memCache = createMemcacheBudget(metaCosts, localCosts);
  ({priceGroups, scalePool} = createDramPoolBudget(memCache, align));
  localFs = createLocalFsBudget(compileOwnership(version.localFsLayout, ubsAbi), distributeStorageKeys);
  wcache = createWCacheBudget(compileOwnership(version.wcacheLayout, ubsAbi), distributeStorageKeys);
  renderMetadataBasis(document, metaCosts, localCosts, localFs, version);
  versionTrigger.dataset.version = version.id;
  part("version-current").textContent = version.label;
  for (const button of versionOptions.children) {
    button.setAttribute("aria-pressed", String(button.dataset.version === version.id));
  }
  render();
}

function showVersionPanel(open) {
  versionPanel.hidden = !open;
  versionTrigger.setAttribute("aria-expanded", String(open));
}

for (const version of versions) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mc-version-option";
  button.dataset.version = version.id;
  button.textContent = version.label;
  button.addEventListener("click", () => {
    selectVersion(version);
    showVersionPanel(false);
    versionTrigger.focus({preventScroll: true});
  });
  versionOptions.append(button);
}
versionTrigger.addEventListener("click", () => showVersionPanel(versionPanel.hidden));
document.addEventListener("click", event => {
  if (!versionPanel.hidden && !part("version-switcher").contains(event.target)) showVersionPanel(false);
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.defaultPrevented || versionPanel.hidden) return;
  showVersionPanel(false);
  versionTrigger.focus({preventScroll: true});
  event.preventDefault();
});
function configureParallel(p,caps,read,changed) {
  const degree=n=>n===1?"关闭":String(n);
  const shared=sharedAttention(p);
  const supportsDcp=caps.dcp!=="no" && (shared || p.kind==="kimi" || p.kind==="kimiSfa");
  const sparse=p.kind==="sfa" || p.kind==="kimiSfa";
  const tpLimit=Math.min(p.q,maxTensorParallelSize,p.tpLimit ?? maxTensorParallelSize);
  const tpSizes=caps.tp==="no" ? [1] : parallelSizesUpTo(tpLimit).filter(n=>p.q%n===0 &&
    (mla(p)||isV4(p)||p.h%n===0||n%p.h===0) && (!stateful(p)||p.kh%n===0&&p.vh%n===0));
  const maxTp=tpSizes.at(-1);
  const paths=poolPaths(caps);
  const layerwise=paths.includes(1) && (!paths.includes(0) || Number(read("lw",0))===1);
  const allowKvpp=shared && caps.kvpp!=="no" && !layerwise && (maxTp>1 || caps.pcp!=="no");
  let wantDcp=Number(read("dcp",1));
  let kvpp=allowKvpp && wantDcp===1 && Number(read("kvpp",0))===1;
  let wantTp=Number(read("tp",referenceTp(p))),wantPcp=Number(read("pcp",1));
  if (kvpp && wantTp===1 && wantPcp===1) {
    if (changed==="tp" || changed==="pcp") kvpp=false;
    else if (maxTp>1) wantTp=tpSizes[1];
    else wantPcp=2;
  }
  values(fields.tp,tpSizes,wantTp);
  const ppSizes=caps.pp==="no" ? [1] : parallelSizesUpTo(p.L);
  values(fields.pp,ppSizes,read("pp",1),degree);
  fields.pp.title="主干共 "+p.L+" 层，当前模型最多可选 PP"+ppSizes.at(-1)+"。";
  if(p.caps["300I"]?.pp==="no") fields.pp.title+=" 300I Duo 典配使用 PP1。";
  const tp=+fields.tp.value;
  const pcpSizes=pcpSizesFor(p,tp,caps,layerwise);
  values(fields.pcp,pcpSizes,wantPcp,degree);
  const pcp=+fields.pcp.value;
  const standaloneKimi = p.kind === "kimi" && pcp > 1;
  const dcps=supportsDcp && !kvpp && !standaloneKimi ? dcpSizesFor(tp,pcp,sparse) : [1];
  if(changed==="tp" && wantDcp>1 && !dcps.includes(wantDcp) && pcp===wantPcp){
    // Keep an active split on the same axis when changing TP.
    wantDcp=pcp>1 ? pcp*tp : sparse ? tp : Math.min(tp,wantDcp);
  }
  values(fields.dcp,dcps,wantDcp,n=>n===1?"1（关闭）":String(n));
  const dcp=+fields.dcp.value;
  let dcpHelp="当前模型在此布局下使用 DCP1。";
  if(kvpp) dcpHelp="KVPP 按层分片，使用 DCP1。";
  else if(standaloneKimi) dcpHelp="Kimi-K3 的 PCP 与 DCP 联用尚待上游验证。选择 PCP1 可配置独立 DCP。";
  else if(supportsDcp){
    const rule=pcp>1 ? "联合启用时，DCP 可取 PCP 或 TP × PCP。" :
      sparse ? "PCP=1 时，稀疏 SFA 开启 DCP 需要 DCP=TP。" : "PCP=1 时，DCP 必须整除 TP。";
    dcpHelp="vLLM 默认 DCP=1。"+rule;
    if(layouts[p.name]?.dcp>1) dcpHelp+=" 本页初值按实测配置取 DCP="+layouts[p.name].dcp+"。";
  }
  fields.dcp.title=fields.dcp.closest("label").title=dcpHelp;
  const tpOrigin=p.poolProfiles?.length?"默认配置":layouts[p.name]?"实测配置":p.tutorialTp?"教程示例":"结构基线";
  let tpHelp=tpOrigin+"的 TP 初值为 "+referenceTp(p);
  if(caps.tp==="no"){
    tpHelp=p.kind==="v41" && read("dtype","bf16")!=="bf16"
      ? "长程 FP4 / 滑窗 FP8 使用 950DT 的缓存布局，当前支持矩阵限定为 TP1"
      : "当前支持矩阵将张量并行度限定为 1";
  }else if(isV4(p)){
    tpHelp+="。该模型在 Ascend 上的 TP 上限为 "+p.tpLimit;
  }else if(shared){
    tpHelp+="。所选 TP 决定可用的 DCP 组合和 KVPP 分片数";
  }
  fields.tp.title=fields.tp.closest("label").title=tpHelp;
  let pcpHelp="各 PCP rank 分工写入同一前缀的完整 KV 块。";
  if(layerwise && pcpSizes.length===1) pcpHelp="当前 GVA 布局使用 PCP1。";
  else if(pcpShardsState(p)) pcpHelp="循环状态按 TP × PCP 分片，分片数须整除状态头数。";
  else if(isV4(p) || p.kind==="gqa") pcpHelp="PCP 改变 Prefill 的计算和写入分工，同一前缀入池的 KV 块规格及数量相同，容量按 PCP1 估算。";
  else if(pcpSizes.length===1) pcpHelp="当前模型的入池布局使用 PCP1。";
  else if(shared) pcpHelp="所选 PCP 决定联合 DCP 的可用度数。启用 KVPP 时，分片数为 TP × PCP。";
  if(caps.pcp==="experimental" && !layerwise) pcpHelp+=" 当前缓存格式采用上游实验性 PCP 配置。";
  fields.pcp.title=fields.pcp.closest("label").title=pcpHelp;
  values(fields.kvpp,allowKvpp && dcp===1?[0,1]:[0],Number(kvpp),v=>v?"启用":"关闭");
  fields.kvpp.closest("label").title="KVPP 适用于非混合 MLA/SFA，在非 Layerwise 路径使用 DCP1，按 TP × PCP 分配层。";
  const cpGva=p.kind==="glmHybrid" || (p.kind==="kimiSfa" && (dcp===1 || (tp===1 && pcp===dcp)));
  const allowedPaths=kvpp || ((pcp>1 || dcp>tp) && !cpGva) ? [0] : paths;
  values(fields.lw,allowedPaths,Number(layerwise),v=>v?"GVA Layerwise":"非 Layerwise");
}
function values(select,options,current,display=String) {
  select.replaceChildren(...options.map(v=>new Option(display(v),String(v))));
  select.value=options.some(v=>String(v)===String(current))?String(current):String(options[0]);
  select.disabled=options.length<=1;
}
const quantityScales = {
  capacity: {
    "": 1, g: 1, gb: 1, gib: 1,
    t: TiB / GiB, tb: TiB / GiB, tib: TiB / GiB,
    p: PiB / GiB, pb: PiB / GiB, pib: PiB / GiB
  },
  sequence: {"": 1, token: 1, tokens: 1, k: 1024}
};
function parseQuantity(input) {
  const match = /^\s*(\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)\s*([a-z]*)\s*$/i.exec(input.value);
  if (!match) return null;
  const scale = quantityScales[input.dataset.quantity][match[2].toLowerCase()];
  const value = Number(match[1]) * scale;
  return Number.isFinite(value) ? {literal: match[1], scale, value} : null;
}
function quantityValue(input) {
  return parseQuantity(input)?.value ?? NaN;
}
function capacityGiB(input) {
  const quantity = parseQuantity(input);
  if (!quantity) return null;
  if (quantity.value === 0) return "0";

  const [mantissa, exponent = "0"] = quantity.literal.toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const places = fraction.length - Number(exponent);
  const digits = (BigInt(whole + fraction) * BigInt(quantity.scale)).toString();
  if (places <= 0) return digits + "0".repeat(-places);
  const padded = digits.padStart(places + 1, "0");
  const split = padded.length - places;
  const decimals = padded.slice(split).replace(/0+$/, "");
  return padded.slice(0, split) + (decimals ? "." + decimals : "");
}
function normalizeQuantity(input) {
  if (input.dataset.quantity === "capacity") {
    const capacity = capacityGiB(input);
    if (capacity !== null) input.value = capacity;
    return;
  }
  const value = quantityValue(input);
  if (Number.isFinite(value)) input.value = String(value);
}
function readCapacity(input, {allowZero = true, integer = false} = {}) {
  const gib = capacityGiB(input);
  if (gib === null || (!allowZero && gib === "0")) return null;
  const [whole, fraction = ""] = gib.split(".");
  const units = Number(whole);
  if (units > maxCapacityGiB || (fraction && (units === maxCapacityGiB || integer))) return null;
  const unitBytes = BigInt(GiB);
  const fractionalBytes = fraction ? BigInt(fraction) * unitBytes / 10n ** BigInt(fraction.length) : 0n;
  return {gib, bytes: BigInt(units) * unitBytes + fractionalBytes};
}
const percentOf = (bytes, percent) => bytes * BigInt(percent) / 100n;

function windowOptions(p,t) {
  const replay=p.kind==="v41", external=Boolean(t.draft?.window);
  const recurrent=stateful(p);
  const visible=isV4(p)||external||recurrent;
  const title=recurrent?"状态入池":"滑窗入池";
  output("policy-label",title);
  part("swa-options").setAttribute("aria-label",title);
  part("batch-field").hidden=fields.maxNumBatchedTokens.disabled=!recurrent;
  part("match-field").hidden=fields.prefixMatchUnit.disabled=!recurrent||external;
  part("state-mode").hidden=!recurrent;
  part("state-formula").hidden=part("dataset-totals").hidden=true;
  output("effective","");
  const unit=external?t.draft.blockSize:fields.prefixMatchUnit.value.trim()?quantityValue(fields.prefixMatchUnit):t.block;
  const fine=recurrent && (unit<t.block || t.dcp>1);
  const fork=fields.fork.querySelector('[value="shared"]');
  fork.hidden=fork.disabled=!fine;
  fields.fork.disabled=!recurrent || fields.requestCount.valueAsNumber<=fields.reuseInterval.valueAsNumber ||
    [0,maxPrefixPercent].includes(fields.prefixPercent.valueAsNumber);
  if(!fine && fields.fork.value==="shared") fields.fork.value="resume";
  if(recurrent){
    t.prefixMatchUnit=unit;
    t.maxNumBatchedTokens=quantityValue(fields.maxNumBatchedTokens);
    t.resume=!fields.fork.disabled && fields.fork.value!=="independent";
    t.sharedCheckpoint=t.resume && fields.fork.value==="shared";
    fields.prefixMatchUnit.placeholder="自动 "+t.block;
  }
  t.boundedReplay=replay && fields.boundedReplay.value==="on";
  const active=visible && !t.boundedReplay;
  const periodic=active && !external && !recurrent;
  const interval=periodic && fields.retention.value==="interval";
  const dense=active && fields.retention.value==="none";
  const prefill=dense && external && !t.lw && !recurrent;
  part("swa-options").hidden=!visible;
  part("swa-formula").hidden=!(isV4(p)||external);
  output("swa-description","");
  for(const [id,name,enabled] of [["replay","boundedReplay",replay],["retention","retention",active],
    ["interval","interval",interval],["prefill","prefill",prefill]]){
    part(id+"-field").hidden=!enabled;
    fields[name].disabled=!enabled;
  }
  const custom=fields.retention.querySelector('[value="interval"]');
  custom.hidden=custom.disabled=external||recurrent;
  if(!periodic && fields.retention.value==="interval") fields.retention.value="0";
  t.retentionInterval=dense ? null : interval ? fields.interval.valueAsNumber : 0;
  if(prefill && fields.prefill.value) t.prefillStep=fields.prefill.valueAsNumber;
}
function describeWindows(groups,t) {
  const windows=groups.filter(g=>g.window);
  if(!windows.length)return;
  const {alignment,lookahead,interval,step}=windows[0].store;
  const spans=[...new Set(windows.map(g=>g.window+"/"+g.span))].join("、");
  const policy=t.boundedReplay ? "有界回放开启，主模型和草稿滑窗均由回放重建，私有环形状态不入池。" :
    windows[0].draftTail ? interval===null ?
      !t.lw ? "按 Prefill 分段累计各步有物理页的草稿块，末步按实际长度计。" : "GVA 按完整块哈希分配草稿 Key。" :
      "DSpark 只写入回放时会读取的草稿块，受请求末端和对齐边界共同限制。" :
    (interval===0 ? "只保留回放边界" : interval===null ? "每个对齐边界保留窗口" : "每 "+fmt(interval)+" token 及回放边界保留窗口")+
      "，每个窗口取 ceil((W − 1) / B) 块，重叠部分只计一次。";
  const end=Math.floor(Math.max(0,t.T-lookahead)/alignment)*alignment;
  const extra=groups.find(g=>g.store?.partialHash)?.store.partialHash;
  output("swa-description","窗口与块跨度 W/B 为 "+spans+"，联合对齐 A = "+fmt(alignment)+" token。"+
    policy+"哈希前瞻 "+lookahead+" token，常规写入至 "+fmt(end)+" token。"+
    (extra ? "可复用尾部另按 "+fmt(extra)+" token 的哈希写入完整页。" : ""));
  fields.interval.step=fields.interval.min=String(alignment);
  fields.interval.placeholder=String(alignment);
  fields.prefill.placeholder=step ? String(step) : "";
}
function topo() {
  const p = profiles.get(fields.model.value);
  const tp = +fields.tp.value, pcp = +fields.pcp.value, pp = +fields.pp.value;
  const draft = fields.speculative.checked ? {...p.speculative} : null;
  if(draft && stateful(p)) draft.tokens=Number(fields.draftTokens.value);
  const t = {tp, pcp, pp, dcp:+fields.dcp.value, kvpp:+fields.kvpp.value ? tp*pcp : 0,
    lw:+fields.lw.value, dtype:fields.dtype.value, idx:fields.idx.value, ssm:+fields.ssm.value,
    draft, method:draft?.method ?? "none", k:draft?.tokens ?? 0, T:quantityValue(fields.sequence)};
  t.block = effectiveBlock(p,t,fields.block.valueAsNumber);
  windowOptions(p,t);
  return t;
}
function optionsFor(p,prefer={},changed="") {
  const read=(k,def)=>prefer[k]??(fields[k]?.value||def);
  const caps=modelCapabilities(p,read("dtype","bf16"));
  configureParallel(p,caps,read,changed);
  const tp=+fields.tp.value;
  const supported = supportsDraft(p.speculative, tp, caps);
  fields.speculative.disabled = !supported;
  fields.speculative.closest("label").title = supported ? "" : "当前模型与并行配置没有可用的配套草稿布局";
  if (!supported) fields.speculative.checked = false;
  const enabled=stateful(p) && fields.speculative.checked;
  const choices=p.speculative?.choices??[];
  if(stateful(p))values(fields.draftTokens,choices,read("draftTokens",p.speculative?.tokens),
    value=>methodLabels[p.speculative.method]+" · "+value+" token");
  fields.draftTokens.hidden=!enabled;
  fields.draftTokens.disabled=!enabled||choices.length<2;
  const recover=enabled && p.poolProfiles?.some(v=>v.replay && v.tokens===Number(fields.draftTokens.value))
    && (p.kind!=="glmHybrid" || Number(fields.pp.value)===1);
  part("recovery").hidden=!enabled || !mla(p);
  output("recovery",recover?"ReplaySSM · 持久状态同形":"原生 KDA");
  const source = part("draft-source");
  source.hidden = !(fields.speculative.checked && p.speculative?.source);
  if (source.hidden) source.removeAttribute("href");
  else source.href = p.speculative.source;
  const formats=mainFormats(p);
  values(fields.dtype,formats,read("dtype",formats[0]),value=>formatLabel(p,value));
  const indices=indexFormats(p,fields.dtype.value);
  values(fields.idx,indices,read("idx",indices[0]),value=>labelDtype[value]||"无索引");
  values(fields.ssm,stateful(p)?[2,4]:[0],read("ssm",p.stateBytes||0),v=>v===2?"BF16":v===4?"FP32":"无循环状态");
}
let activeGroups=[];
const fmt=n=>number.format(n);
function mem(bytes) {
  if (bytes == null) return "—";
  if (bytes < 1024) return fmt(bytes) + " B";
  const [unit, suffix] = bytes < MiB ? [1024, "KiB"] :
    bytes < GiB ? [MiB, "MiB"] : bytes < TiB ? [GiB, "GiB"] :
    bytes < PiB ? [TiB, "TiB"] : [PiB, "PiB"];
  if (typeof bytes !== "bigint") return fmt(bytes / unit) + " " + suffix;

  const divisor = BigInt(unit);
  const thousandths = (bytes * 1000n + divisor / 2n) / divisor;
  const decimal = (thousandths / 1000n) + "." + String(thousandths % 1000n).padStart(3, "0");
  return fmt(decimal) + " " + suffix;
}
function scenarioMem(bytes, unit = MiB) {
  if (bytes >= TiB) return mem(bytes);
  return money.format(Number(bytes) / unit) + (unit === MiB ? " MiB" : " GiB");
}
const rangeLabel=(items,format)=>{if(!items.length)return "—";let min=Infinity,max=-Infinity;for(const v of items){min=Math.min(v,min);max=Math.max(v,max);}return format(min)+(min!==max?" – "+format(max):"");};
function keySizeLabel(sizes) {
  const label = rangeLabel(sizes, mem);
  const [lower, upper] = label.split(" – ");
  if (!upper) return label;
  const [lowerValue, unit] = lower.split(" ");
  return upper.endsWith(" " + unit) ? lowerValue + "–" + upper : label;
}
const output=(id,value)=>{const el=part(id);if(el.tagName==="OUTPUT")el.value=value;else el.textContent=value;};
function configureModel(p) {
  const layout = layouts[p.name];
  const profile=p.poolProfiles?.[0]??{};
  fields.draftTokens.replaceChildren();
  fields.retention.value=profile.retention===null?"none":"0";
  fields.maxNumBatchedTokens.value=profile.budget??defaultBatchTokens;
  fields.prefixMatchUnit.value="";
  fields.fork.value="independent";
  fields.boundedReplay.value="on";
  fields.interval.value=fields.prefill.value="";
  fields.speculative.checked = Boolean(profile.tokens || (layout?.method && layout.method === p.speculative?.method));
  fields.block.value = profile.block??fields.block.defaultValue;
  optionsFor(p, {
    tp:referenceTp(p), pp:1, pcp:1, dcp:layout?.dcp ?? 1, kvpp:0,
    lw:0, dtype:"bf16", idx:layout?.index ?? indexFormats(p,"bf16")[0],
    ssm:p.stateBytes ?? 0,...profile,draftTokens:profile.tokens
  });
}
// Keep one valid configuration per history entry. Only store inputs, never
// derived budgets or the dynamically generated options for a particular model.
let pendingConfig;
function rememberConfiguration() {
  const inputs={};
  for (const [name,field] of Object.entries(fields)) {
    inputs[name]=field.type==="checkbox" ? field.checked : field.value;
  }
  if (!pendingConfig) {
    queueMicrotask(()=>{
      history.replaceState({...history.state,mcConfig:pendingConfig},"");
      pendingConfig=undefined;
    });
  }
  pendingConfig={inputs,version:versionTrigger.dataset.version};
}

function initializeModel() {
  const saved=history.state?.mcConfig;
  const model=profiles.get(saved?.inputs?.model);
  if (model) fields.model.value=model.name;
  configureModel(model ?? profiles.get(fields.model.value));
  if (!model) return;

  // Some options (e.g. DCP and Indexer) exist only after restoring TP and
  // the KV format. Rebuild them through the regular capability checks.
  const preferred={};
  for (const [name,field] of Object.entries(fields)) {
    const value=saved.inputs[name];
    if (field.type==="checkbox") {
      if (typeof value==="boolean") field.checked=value;
    } else if (typeof value==="string") {
      if (field instanceof HTMLSelectElement) {
        preferred[name]=value;
        if (![...field.options].some(option=>option.value===value)) continue;
      }
      field.value=value;
    }
  }
  optionsFor(model,preferred);
  return saved.version;
}

function tableRow(parent,values){
  const row=document.createElement("tr");values.forEach((val,i)=>{const cell=document.createElement(i?"td":"th");if(!i)cell.scope="row";cell.textContent=val;row.appendChild(cell);});parent.appendChild(row);
  return row;
}
const groupAuto = part("group-auto"), groupBytes = part("group-bytes");
function renderGroupSizes() {
  const showBytes = groupBytes.getAttribute("aria-pressed") === "true";
  const rows = part("groups").rows;
  function setSize(cell, bytes) {
    cell.title = fmt(bytes) + " B";
    cell.textContent = showBytes ? cell.title : mem(bytes);
  }
  activeGroups.forEach((group, index) => {
    const [, , valueCell, allocationCell] = rows[index].cells;
    setSize(valueCell, group.net);
    setSize(allocationCell, group.alloc);
  });
}
const visiblePositions=10;
function positionText(positions){
  if(!positions.length)return "无";
  const head=positions.slice(0,visiblePositions).map(fmt);
  if(positions.length>visiblePositions)head.push("…",fmt(positions.at(-1)));
  return head.join("、");
}
function renderStateSummary(p,t,groups,dataset,counts){
  const states=groups.filter(g=>g.schedule);
  if(!states.length)return;
  const {schedule:plan,state}=states[0];
  const layers=states.filter(g=>g.state.type===state.type);
  const copies=layers.reduce((sum,g)=>sum+g.variants.length,0);
  const bytes=layers.reduce((sum,g)=>sum+BigInt(g.variants.length)*BigInt(g.net),0n);
  const valid=counts!==null;
  const prefix=valid?Math.floor(t.T*dataset.prefixPercent/maxPrefixPercent):0;
  const reuse=valid?stateDataset(plan,prefix,BigInt(dataset.requestCount),
    BigInt(Math.min(dataset.requestCount,dataset.reuseInterval))):null;
  const batchKeys=valid?counts.reduce((sum,b,i)=>sum+b*groups[i].variants.length,0):0;
  const unique=reuse?fmt(reuse.count*BigInt(copies)):"—";
  const shared=reuse?fmt(dataset.requestCount>dataset.reuseInterval?reuse.shared:0):"—";
  const local=p.kind==="glmHybrid"?"组 1 KPool Tail 是 FP32 环形状态，容量为 "+(p.ratio+t.k)+" 个位置，仅驻留设备。":
    p.kind==="qsa"?"QSA 原始索引环形页仅驻留设备。PLE 卷积状态单独分组，按 TP rank 写入。":"";
  const spec=t.draft?"卷积历史含 "+t.k+" 个候选槽。":"";
  const groupCount=fmt(plan.stored.length);
  const rule="单层每分片卷积 "+fmt(state.conv)+" B、循环矩阵 "+fmt(state.temporal)+" B。"+spec+
    "哈希前瞻 "+plan.lookahead+" token。"+local;
  const mode=plan.config.interval===null?"保留已生成快照":"保留可回放边界";
  const flow=t.lw?"GVA 另外写入对齐分段末页。":"整块路径接收 Core 交付的有效边界页。";
  part("state-formula").hidden=false;
  output("state-description",rule+flow+"按实际哈希位置去重，假设单请求独占批次且无淘汰。");
  output("effective","生效块长 "+fmt(t.block)+" · 哈希 "+fmt(plan.hashBlock)+" token");
  output("state-summary",state.type+" 每份 "+fmt(copies)+" Key · "+mem(bytes)+"，单请求入池 "+groupCount+
    " 份，前缀可共享 "+shared+" 份，数据集去重后 "+unique+" 个 "+state.type+" Key。");
  const positions=part("state-positions");
  positions.replaceChildren();
  const line=(label,value)=>{
    const dt=document.createElement("dt"),dd=document.createElement("dd");
    dt.textContent=label; dd.textContent=value;positions.append(dt,dd);
  };
  line("请求 / 生效块长",fields.block.value+" / "+fmt(t.block)+" token · 联合对齐 "+fmt(plan.alignment));
  line("Prefill 预算",fmt(plan.budget)+" token · "+mode);
  line("分段结束",plan.runs.map(r=>r.count===1?fmt(r.first):
    fmt(r.first)+" … "+fmt(r.first+(r.count-1)*r.step)+"（步长 "+fmt(r.step)+"）").join("、"));
  line("常规快照 · "+fmt(plan.normal.length),positionText(plan.normal));
  line("额外边界 · "+fmt(plan.extra.length),positionText(plan.extra));
  line("本地可复用",positionText(plan.retained));
  line("入池 · "+groupCount,positionText(plan.stored));
  line("仅本地",positionText(plan.localOnly));
  if(!plan.generated.includes(plan.runningEnd))line("请求末状态",fmt(plan.runningEnd)+" · 运行中，未另计 Key");
  if(plan.pageOnly.length)line("GVA 物理页边界",positionText(plan.pageOnly));
  if(reuse?.second)line("后续请求","命中 "+fmt(reuse.from)+"，新增共享位置 "+reuse.added+"，写入 "+positionText(reuse.second.stored));
  if(reuse?.steady && reuse.steady!==reuse.second && dataset.requestCount>dataset.reuseInterval*2)
    line("分叉后续算",positionText(reuse.steady.stored));
  const ple=groups.findIndex(g=>g.state?.type==="PLE" && g.schedule);
  if(ple>=0){
    const g=groups[ple], ranks=g.variants.length;
    const total=valid?" · 去重后 "+fmt(counts[ple]*ranks)+" Key":"";
    line("PLE 卷积状态","入池位置 "+positionText(g.schedule.stored)+" · 每份 "+fmt(ranks)+" Key · "+mem(g.net*ranks)+total);
  }
  part("dataset-totals").hidden=!valid;
  if(valid)output("dataset-totals","数据集共 "+fmt(batchKeys)+" 个物理 Key · KV 有效量 "+
    part("all-sequences-value").textContent+" · DRAM 分配 "+part("all-sequences-allocation").textContent);
}
function selectGroupUnit(button) {
  if (button.getAttribute("aria-pressed") === "true") return;
  groupAuto.setAttribute("aria-pressed", String(button === groupAuto));
  groupBytes.setAttribute("aria-pressed", String(button === groupBytes));
  renderGroupSizes();
}
for (const button of [groupAuto, groupBytes]) {
  button.addEventListener("click", () => selectGroupUnit(button));
}
part("group-units").addEventListener("keydown", event => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  const button = event.key === "ArrowRight" ? groupBytes : groupAuto;
  selectGroupUnit(button);
  button.focus();
});
function showKeySample(){
  const g=activeGroups[+part("key-sample-group").value]||activeGroups[0], v=g?.variants[0];
  const title = g ? groupTitle(g) : "";
  const single = activeGroups.length === 1 ? title + " · " : "";
  output("key-sample",v?.key||"—");
  output("key-sample-size",v?single+"字符串 "+v.length+" B · 单份堆块 "+v.storage+" B":"—");
  output("value-formula",g ? "按组内层数、分片头数、缓存行宽和块跨度求和。当前 Key 示例为 "+title+"，共 "+fmt(g.net)+" B。" : "—");
}
function renderBasisGroups(basis, groups) {
  for (const node of document.getElementById(basis).querySelectorAll("[data-basis-group]")) {
    const stage = Number(node.dataset.basisStage ?? 0);
    const group = groups.find(g => g.stage === stage && g.id === Number(node.dataset.basisGroup));
    node.textContent = group?.label ?? "—";
  }
}
function storageShapes(groups, dramHigh, hasLocalFs, datasetBlocks) {
  const files = new Map();
  const weighted = datasetBlocks && groups.some(g=>g.store || g.schedule);
  for (const [i, group] of groups.entries()) {
    if (group.count === 0 && !datasetBlocks?.[i]) continue;
    const value = group.region;
    const variantCount = group.variants.length;
    const dramCount = dramHigh?.nums[i] ?? 0;
    group.variants.forEach((variant, rank) => {
      const length = variant.length;
      const shape = value + "/" + length;
      let file = files.get(shape);
      if (!file) {
        const sizes = hasLocalFs ? localFs.file(value, length) : {value, length};
        file = {...sizes, sequenceKeys: 0, datasetKeys: 0, dramKeys: 0};
        files.set(shape, file);
      }
      file.sequenceKeys += weighted ? datasetBlocks[i] : group.blocks;
      if (datasetBlocks) file.datasetKeys += datasetBlocks[i];
      file.dramKeys += Math.floor(dramCount / variantCount) + Number(rank < dramCount % variantCount);
    });
  }
  return Array.from(files.values());
}

const localFsScenarios = [
  ["high", "LocalFS 高水位"],
  ["quota", "LocalFS 配额上限"],
  ["sequence", "当前数据集全部落盘"]
];

function showLocalFsRows(results) {
  const body = part("fs-rows");
  body.replaceChildren();
  for (const [name, label] of localFsScenarios) {
    if (name === "quota" && !localFs.hasWatermark) continue;
    const total = results[name];
    const quantities = total ? [total.keys, total.logical, total.blocks, total.directory, total.index] : [];
    const cells = total ? [fmt(total.keys), ...quantities.slice(1).map(mem)] : Array(5).fill("—");
    tableRow(body, [name === "high" && !localFs.hasWatermark ? "LocalFS 盘满估算" : label, ...cells]);
    const row = body.lastElementChild;
    row.dataset.fsScenario = name;
    quantities.forEach((value, i) => {
      row.cells[i + 1].title = fmt(value) + (i === 0 ? " 个物理 Key" : " B");
    });
  }
}

function budgetBytes(id, bytes, prefix = "") {
  output(id, prefix + mem(bytes));
  part(id).title = bytes == null ? "" : fmt(bytes) + " B";
}

function renderKeyBytesEquation(id, keys, rates, bytes) {
  const equation = part(id);
  const rate = document.createElement("span");
  rate.textContent = keySizeLabel(rates) + "/Key";
  const exactRate = rangeLabel(rates, fmt).replace(" – ", "–") + " B/Key";
  rate.title = [exactRate, equation.dataset.costBasis].filter(Boolean).join("\n");
  equation.replaceChildren(fmt(keys) + " Key × ", rate, " = " + mem(bytes));
  equation.title = fmt(bytes) + " B";
}

function renderLocalFsIncrements(files, disk, subtotal, enabled) {
  part("fs-increments").hidden = !disk;
  part("fs-increment-subtotal").hidden = !disk;
  part("fs-increment-note").hidden = Boolean(disk);
  output("fs-increment-note", enabled ? "当前参数下暂无落盘增量计算。" : "开启 LocalFS 后显示当前落盘增量计算。");
  if (!disk) return;

  const {fixedIndex} = localFs;
  for (const [prefix, group] of [["shared", disk.shared], ["backend", disk.backendOnly]]) {
    for (const [i, service] of ["meta", "local"].entries()) {
      const {rates, bytes} = group.costs[i];
      renderKeyBytesEquation("equation-" + prefix + "-" + service, group.keys, rates, bytes);
    }
    const indexRates = files.filter((_, i) => !group.keys || group.counts[i]).map(file => file.index);
    const indexBytes = BigInt(localFs.indexBytes(files, group.counts)) - fixedIndex;
    renderKeyBytesEquation("equation-" + prefix + "-index", group.keys, indexRates, indexBytes);
  }
  part("fs-increment-fixed-row").hidden = fixedIndex === 0n;
  budgetBytes("fs-increment-fixed", fixedIndex);
  for (const [name, bytes] of Object.entries({meta: disk.extraMeta, local: disk.extraLocal, index: disk.index, total: subtotal})) {
    budgetBytes("fs-increment-" + name, bytes);
  }
}

function showLocalFsCapacity(total, {files, logicalLimit, diskBytes, notice}) {
  part("fs-capacity-breakdown").hidden = !total;
  part("fs-capacity-note").hidden = Boolean(total);
  part("fs-capacity-mixed-note").hidden = !total || files.length < 2;
  output("fs-capacity-note", total ? "" : notice);
  if (!total) return;

  for (const name of ["logical", "blocks"]) {
    const sizes = files.filter((_, i) => !total.keys || total.counts[i]).map(file => file[name]);
    renderKeyBytesEquation("fs-capacity-" + name, total.keys, sizes, total[name]);
  }
  budgetBytes("fs-capacity-logical-limit", logicalLimit, localFs.hasWatermark ? "逻辑高水位上限 " : "配置容量上限 ");
  budgetBytes("fs-capacity-directory", total.directory);
  budgetBytes("fs-capacity-total", BigInt(total.blocks) + BigInt(total.directory));
  budgetBytes("fs-capacity-disk-limit", diskBytes, localFs.capacityLabel + " ");
}

const donutPathLength = 100;
const donutSegmentGap = 1.2;
const donutTooltipMargin = 12;
const donutComposition = part("overview").querySelector(".mc-composition");
const donutTooltip = part("donut-tooltip");
const overviewServices = ["meta", "local", "ubsio"].map(id => {
  const arc = part("arc-" + id);
  return {id, name:arc.getAttribute("aria-label"), arc, legend:part("legend-" + id)};
});
let hoveredBudgetTarget, focusedBudgetTarget;

function positionDonutTooltip() {
  if (donutTooltip.hidden) return;
  const target = hoveredBudgetTarget ?? focusedBudgetTarget;
  const anchor = (target.closest(".mc-donut") ?? target).getBoundingClientRect();
  const composition = donutComposition.getBoundingClientRect();
  const {width, height} = donutTooltip.getBoundingClientRect();
  const {clientWidth, clientHeight} = document.documentElement;
  const margin = donutTooltipMargin;
  let left = composition.left - width - margin;
  let top = (anchor.top + anchor.bottom - height) / 2;
  if (left < margin) {
    left = composition.right + margin;
    if (left + width + margin > clientWidth) {
      left = (composition.left + composition.right - width) / 2;
      const spaceBelow = clientHeight - composition.bottom;
      top = spaceBelow >= height + margin * 2 || spaceBelow > composition.top
        ? composition.bottom + margin : composition.top - height - margin;
    }
  }
  donutTooltip.style.left = Math.max(margin, Math.min(left, clientWidth - width - margin)) + "px";
  donutTooltip.style.top = Math.max(margin, Math.min(top, clientHeight - height - margin)) + "px";
}

function renderDonutTooltip() {
  const target = hoveredBudgetTarget ?? focusedBudgetTarget;
  const selected = overviewServices.find(({arc, legend}) => target === arc || target === legend);
  for (const service of overviewServices) {
    for (const trigger of [service.arc, service.legend]) {
      trigger.classList.toggle("is-highlighted", service === selected);
      if (trigger === target) trigger.setAttribute("aria-describedby", donutTooltip.id);
      else trigger.removeAttribute("aria-describedby");
    }
  }
  donutComposition.toggleAttribute("data-inspecting", Boolean(selected));
  donutTooltip.hidden = !selected;
  if (!selected) return;

  const {id, name, label, rows} = selected;
  donutTooltip.className = "mc-donut-tooltip mc-service-" + id;
  output("donut-tooltip-service", name);
  output("donut-tooltip-total", label);
  part("donut-tooltip-rows").replaceChildren(...rows.map(({label, value, exact}) => {
    const row = document.createElement("div");
    const term = document.createElement("dt");
    const detail = document.createElement("dd");
    term.textContent = label;
    detail.className = "mc-number";
    detail.textContent = value;
    if (exact && exact !== value) {
      const bytes = document.createElement("small");
      bytes.textContent = exact;
      detail.append(bytes);
    }
    row.append(term, detail);
    return row;
  }));
  positionDonutTooltip();
}

for (const {arc, legend} of overviewServices) {
  for (const trigger of [arc, legend]) {
    trigger.addEventListener("pointerenter", () => {
      if (!trigger.hasAttribute("data-active")) return;
      hoveredBudgetTarget = trigger;
      renderDonutTooltip();
    });
    trigger.addEventListener("pointerleave", () => {
      if (hoveredBudgetTarget !== trigger) return;
      hoveredBudgetTarget = null;
      renderDonutTooltip();
    });
    trigger.addEventListener("focus", () => {
      if (!trigger.hasAttribute("data-active") || !trigger.matches(":focus-visible")) return;
      focusedBudgetTarget = trigger;
      renderDonutTooltip();
    });
    trigger.addEventListener("blur", () => {
      if (focusedBudgetTarget !== trigger) return;
      focusedBudgetTarget = null;
      renderDonutTooltip();
    });
  }
}
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || donutTooltip.hidden) return;
  hoveredBudgetTarget = focusedBudgetTarget = null;
  renderDonutTooltip();
});
window.addEventListener("resize", positionDonutTooltip);
window.addEventListener("scroll", positionDonutTooltip, {passive:true});

function renderOverviewBudget(host, total, services, ram, wc) {
  budgetBytes("host-ram", host);
  budgetBytes("budget-total", total);
  budgetBytes("donut-total", total);
  const pools = "DRAM " + mem(ram) + (wc === 0n ? "" : " + WCache " + mem(wc));
  output("host-pools", pools);
  const ratio = host > 0n ? budgetPercent.format(Number(total) / Number(host)) : "—";
  output("metadata-ratio", "占总内存 " + ratio);

  const gap = total > 0n && Object.values(services).filter(({bytes}) => bytes > 0n).length > 1 ? donutSegmentGap : 0;
  let offset = 0;
  for (const service of overviewServices) {
    const {id, arc, legend} = service;
    const {bytes, rows} = services[id];
    const share = total > 0n && bytes !== null ? Number(bytes) / Number(total) : 0;
    const length = share * donutPathLength;
    const trim = Math.min(gap, length / 2);
    arc.setAttribute("stroke-dasharray", `${length - trim} ${donutPathLength}`);
    arc.setAttribute("stroke-dashoffset", -(offset + trim / 2));
    offset += length;
    const percent = total === null || bytes === null ? "—" : sharePercent.format(share);
    budgetBytes("total-" + id, bytes);
    part("share-" + id).style.width = length + "%";
    output("percent-" + id, percent);
    service.label = mem(bytes) + " · " + percent;
    service.rows = rows;
    const active = length > 0;
    arc.setAttribute("aria-hidden", String(!active));
    for (const trigger of [arc, legend]) {
      trigger.toggleAttribute("data-active", active);
      if (active) trigger.tabIndex = 0;
      else trigger.removeAttribute("tabindex");
    }
  }
  if (!hoveredBudgetTarget?.hasAttribute("data-active")) hoveredBudgetTarget = null;
  if (!focusedBudgetTarget?.hasAttribute("data-active")) focusedBudgetTarget = null;
  renderDonutTooltip();
}

const donutMemoryRow = (label, bytes) => ({label, value:mem(bytes), exact:fmt(bytes) + " B"});
function serviceDonutRows(dramBytes, lowerBytes, diskBytes) {
  const rows = [donutMemoryRow("DRAM 驻留", dramBytes)];
  if (diskBytes !== undefined) rows.push(donutMemoryRow("LocalFS 落盘新增", diskBytes));
  const wcBytes = BigInt(lowerBytes) - BigInt(diskBytes ?? 0);
  if (wcBytes > 0n) rows.push(donutMemoryRow("WCache 新增", wcBytes));
  return rows;
}

function renderOverviewWatermark(id, used, capacity) {
  const known = used !== null && capacity > 0n;
  const percent = known ? Number(used) / Number(capacity) * 100 : 0;
  output("utilization-" + id, known ? mem(used) + " / " + mem(capacity) + " (" + fmt(Math.round(percent)) + "%)"
    : "— / " + mem(capacity));
  part("utilization-" + id + "-fill").style.width = Math.min(100, percent) + "%";
}

function renderBudget({high:dram, full:dramFull}, files, disk, wc, settings, message = "") {
  const hasFs = settings.fs.enabled, hasWc = settings.wc.enabled;
  const storageReady = files.length===0 || ((!hasFs || disk) && (!hasWc || wc));
  const ready = Boolean(dram && storageReady && !message);
  const landed = Boolean(dram && disk);
  let lower = null;
  if (ready) {
    const counts = files.map((_, i) => (disk?.counts[i] ?? 0) + (wc?.selected.counts[i] ?? 0));
    lower = memCache.landing(files, counts);
  }
  const meta = ready ? BigInt(dram.meta) + BigInt(lower.extraMeta) : null;
  const local = ready ? BigInt(dram.local) + BigInt(lower.extraLocal) : null;
  const fsIndex = disk ? BigInt(disk.index) : ready && hasFs ? 0n : null;
  const total = ready ? meta + local + (fsIndex ?? 0n) : null;
  budgetBytes("dram-subtotal",dram ? BigInt(dram.meta) + BigInt(dram.local) : null);
  budgetBytes("disk-meta",landed ? disk.extraMeta : null);
  budgetBytes("disk-local",landed ? disk.extraLocal : null);
  const landingSubtotal = landed ? BigInt(disk.extraMeta) + BigInt(disk.extraLocal) + fsIndex : null;
  budgetBytes("disk-subtotal", landingSubtotal);
  renderLocalFsIncrements(files, landed ? disk : null, landingSubtotal, hasFs);
  const ram=settings.dram?.bytes ?? null;
  const fsBytes=settings.fs.bytes;
  const wcBytes=settings.wc.bytes;
  const host = total !== null && ram !== null && wcBytes !== null ? ram + wcBytes + total : null;
  const indexRates = disk ? files.filter((_, i) => !disk.keys || disk.counts[i]).map(file => file.index) : [];
  renderOverviewBudget(host, total, {
    meta:{bytes:meta, rows:ready ? serviceDonutRows(dram.meta, lower.extraMeta, disk?.extraMeta) : []},
    local:{bytes:local, rows:ready ? serviceDonutRows(dram.local, lower.extraLocal, disk?.extraLocal) : []},
    ubsio:{bytes:fsIndex, rows:disk ? [
      {label:"高水位落盘 Key", value:fmt(disk.keys) + " Key"},
      {label:"单文件索引", value:rangeLabel(indexRates, fmt) + " B/Key"},
      donutMemoryRow("文件索引合计", fsIndex)
    ] : []}
  }, ram, wcBytes);
  const dBlob=dram ? files.reduce((n,f)=>n+BigInt(f.dramKeys)*BigInt(f.value),0n) : null;
  const fBlob=disk ? files.reduce((n,f,i)=>n+BigInt(disk.counts[i])*BigInt(f.value),0n) : ready && hasFs ? 0n : null;
  renderOverviewWatermark("dram", dBlob, ram);
  renderOverviewWatermark("fs", fBlob, fsBytes);
  const table=[
    ["dram",ram,dram ? percentOf(ram, fields.high.valueAsNumber) : null,dram?.keys,dramFull?.keys,dBlob],
    ["fs",fsBytes,fsBytes===null ? null : localFs.limits(fsBytes).high,disk?.keys ?? (fBlob===0n?0:null),disk?.quotaKeys ?? (fBlob===0n?0:null),fBlob]
  ];
  for(const [id,cap,water,count,fullCount,blob] of table) {
    budgetBytes("cap-"+id+"-configured",cap);
    budgetBytes("cap-"+id+"-water",water??null);
    output("cap-"+id+"-keys",count==null ? "—" : fmt(count));
    output("cap-"+id+"-full-keys",fullCount==null ? "—" : fmt(fullCount));
    budgetBytes("cap-"+id+"-blob",blob);
  }
}

function clearLocalFs(reason) {
  for (const id of ["fs-keys", "fs-unit"]) output(id, "—");
  budgetBytes("fs-index", null);
  showLocalFsCapacity(null, {notice: reason || "LocalFS 未启用。WCache 和 LocalFS 容量均须大于 0。"});
  output("fs-limits", "");
  output("fs-file-note", reason);
  part("fs-error").hidden = true;
  part("fs-files").replaceChildren();
  showLocalFsRows({});
}

function readStorageSettings() {
  const wcBytes = readCapacity(fields.wcCapacity, {integer: true})?.bytes ?? null;
  const wc = {enabled: wcBytes > 0n, bytes: wcBytes};
  fields.wcCapacity.setAttribute("aria-invalid", String(wc.bytes === null));
  const fsInput = fields.fsCapacity;
  fsInput.disabled = !wc.enabled;
  let fs = {enabled: false, bytes: 0n};
  if (wc.enabled) {
    const capacity = readCapacity(fsInput);
    fs = {enabled: capacity?.gib !== "0", bytes: capacity?.bytes ?? null};
    fsInput.setAttribute("aria-invalid", String(fs.bytes === null));
  } else {
    if (wcBytes === 0n) fsInput.value = "0";
    fsInput.removeAttribute("aria-invalid");
  }
  const message = wc.bytes === null ? "WCache 池容量范围为 0～1,000 PiB（1,048,576,000 GiB），以整 GiB 计，可输入 100T 或 100P。"
    : fs.bytes === null ? "LocalFS " + localFs.capacityLabel + "范围为 0～1,000 PiB（1,048,576,000 GiB），可输入 100T 或 100P。" : "";
  output("storage-error", message);
  part("storage-error").hidden = !message;
  if (part("localfs").hidden === fs.enabled) {
    root.querySelectorAll("[data-fs-only]").forEach(el => el.toggleAttribute("hidden", !fs.enabled));
    if (!fs.enabled) clearLocalFs("");
  }
  return {fs,wc,message};
}

function renderLocalFs(files, diskBytes, hasDataset) {
  const err = part("fs-error");
  err.hidden = true;
  try {
    const results = {sequence: hasDataset ? localFs.totals(files, files.map(file => file.datasetKeys)) : null};
    const body = part("fs-files");
    const headers = Array.from(body.parentElement.tHead.rows[0].cells, cell => cell.textContent);
    body.replaceChildren();
    for (const file of files) {
      const row = body.insertRow();
      const sizes = [file.value, file.footer, file.logical, file.blocks];
      sizes.forEach((bytes, i) => {
        const cell = row.insertCell();
        cell.textContent = mem(bytes);
        cell.dataset.label = headers[i];
        cell.title = fmt(bytes) + " B";
      });
    }
    output("fs-unit", files.length ? rangeLabel(files.map(f => f.index), fmt) + " B/Key" : "—");
    const noFiles = "当前序列尚无可落盘的完整物理 Key。";
    let fileNote = "";
    if (files.length === 0) {
      fileNote = noFiles;
    } else if (files.length > 1) {
      fileNote = "当前配置共有 " + fmt(files.length) + " 种单 Key 文件规格（按 Blob 与 Key 长度去重）。";
    }
    output("fs-file-note", fileNote);
    if (diskBytes !== null) {
      const {quota, high} = localFs.limits(diskBytes);
      results.high = localFs.capacity(files, high, diskBytes);
      results.quota = localFs.hasWatermark ? localFs.capacity(files, quota, diskBytes) : results.high;
      output("fs-limits", localFs.capacityLabel + " " + mem(diskBytes) + (localFs.hasWatermark ?
        " · 单 slot 逻辑配额 " + mem(quota) + " · 逻辑高水位 " + mem(high) :
        " · LocalSystem 无内置淘汰水位，按盘满估算。"));
      showLocalFsCapacity(results.high, {files, logicalLimit: high, diskBytes, notice: noFiles});
    } else {
      const notice = "请在参数区填写有效的文件系统容量。";
      output("fs-limits", notice);
      showLocalFsCapacity(null, {notice});
    }
    output("fs-keys", results.high ? fmt(results.high.keys) : "—");
    budgetBytes("fs-index", results.high?.index ?? null);
    showLocalFsRows(results);
    return results.high ? {...results.high, quotaKeys:results.quota?.keys,
      ...memCache.landing(files, results.high.counts, {breakdown: true})} : null;
  } catch (error) {
    clearLocalFs(error.message);
    err.hidden = false;
    err.textContent = error.message;
    output("fs-file-note", "");
    return null;
  }
}

function renderStorage(groups, dramScenarios, settings, dramIssue) {
  const files = storageShapes(groups, dramScenarios.high, settings.fs.enabled, settings.datasetBlocks);
  let backendIssue = "";
  if (settings.wc.enabled) {
    const {maxKeyBytes} = localFs.model.abi.profile;
    if (files.some(f=>!Number.isSafeInteger(f.value)||f.value<1||f.value>0xffffffff)) backendIssue="本组 Blob 超出 UBSIO 支持的 1～4,294,967,295 B。";
    else if (files.some(f=>f.length<1||f.length>maxKeyBytes)) backendIssue="本组物理 Key 超出此版 UBSIO 支持的 1～"+maxKeyBytes+" B。";
  }
  let wc = null, disk = null;
  if (settings.fs.enabled) {
    if (backendIssue) clearLocalFs(backendIssue);
    else disk = renderLocalFs(files, settings.fs.bytes, settings.datasetBlocks !== null);
  }
  if (settings.wc.enabled && !backendIssue && files.length) {
    wc = wcache.estimate(files, settings.wc.bytes, settings.fs.enabled, disk?.keys ?? 0);
  }
  const fsIssue = settings.fs.enabled && !part("fs-error").hidden ? part("fs-error").textContent : "";
  const issue = backendIssue || fsIssue;
  renderBudget(dramScenarios,files,disk,wc,settings,dramIssue || settings.message || issue);
  return issue;
}

function clearPool(reason, settings){
  part("state-formula").hidden=part("dataset-totals").hidden=true;
  output("effective","");
  renderBudget({}, [], null, null, settings, reason);
  if (!part("localfs").hidden) clearLocalFs(reason);
  for (const id of ["key-value", "key-size", "sequence-value", "sequence-allocation",
    "all-sequences-value", "all-sequences-allocation"]) budgetBytes(id, null);
  activeGroups=[];for(const id of ["top-keys","top-meta","top-local","meta","local","key-length","dram-high-keys","basis-example","sequence-keys","kv-keys","sequence-allocation-keys"])output(id,"—");
  output("chunk-keys","");
  root.querySelectorAll("[data-scenario] td").forEach(td=>td.textContent="—");
  part("groups").replaceChildren();part("group-empty").hidden=false;output("group-empty",reason);
  part("summary-notice").hidden=false;output("summary-notice",reason);
  part("key-sample-group").replaceChildren();part("key-sample-choice").hidden=true;showKeySample();
  output("announce",reason);
}
function readDataset() {
  const requestCount = fields.requestCount.valueAsNumber;
  const reuseInterval = fields.reuseInterval.valueAsNumber;
  const prefixPercent = fields.prefixPercent.valueAsNumber;
  const positiveInteger = n => Number.isSafeInteger(n) && n > 0;
  const validCount = positiveInteger(requestCount);
  const validInterval = positiveInteger(reuseInterval);
  const validPercent = Number.isInteger(prefixPercent) && prefixPercent >= 0 && prefixPercent <= maxPrefixPercent;
  fields.requestCount.setAttribute("aria-invalid", String(!validCount));
  fields.reuseInterval.setAttribute("aria-invalid", String(!validInterval));
  fields.prefixPercent.setAttribute("aria-invalid", String(!validPercent));
  const label = validCount ? fmt(requestCount) : "—";
  output("overview-sequence-count", label);
  output("kv-sequence-count", label);
  const errors = [];
  if (!validCount) errors.push("请求总数须为大于 0 的安全整数。");
  if (!validInterval) errors.push("复用间隔须为大于 0 的安全整数。");
  if (!validPercent) errors.push("前缀复用率须为 0～100 的整数。");
  output("dataset-error", errors.join(" "));
  part("dataset-error").hidden = !errors.length;
  return errors.length ? null : {requestCount, reuseInterval, prefixPercent};
}
function render(){
  const dram = readCapacity(fields.dram, {allowZero: false});
  const dataset = readDataset();
  const settings = {dram, datasetBlocks:null, ...readStorageSettings()};
  const p=profiles.get(fields.model.value),t=topo();
  const groupContext=p.name+" · TP "+t.tp+" · PP "+t.pp+" · PCP "+t.pcp+" · DCP "+t.dcp;
  output("group-context",groupContext);
  const measured=lookupMeasure(p,t);
  const actual=measured && t.T===32768;
  part("glm-dcp-source").hidden=p.kind!=="sfa";
  part("estimated-source").href=p.source;part("config-source").href=p.source;part("guide-source").href=p.guide;
  output("basis-model",p.name);
  const architecture=p.kind==="gqa"?attentionType(p):kinds[p.kind];
  output("count-formula","各物理 Key 单独 4 KiB 对齐，按"+(isV4(p)||stateful(p)||t.draft?.window?"数据集去重后":"参考序列")+"各组的 Key 比例分配池容量。");
  const basis=actual&&measured?.basis?measured.basis:"mc-estimated-basis";
  for(const item of root.querySelectorAll("[data-model-layout]"))item.hidden=item.id!==basis;
  const ref=stateful(p)?"按单请求独占 Prefill 批次、无淘汰、成功写入估算。调度中的动态抢占与批间竞争会改变分段。":"";
  const draftNote=t.kvpp && t.method==="mtp"
    ? "KVPP 按层分配主模型缓存。末 stage 的 "+t.kvpp+" 个 rank 各写入一份 MTP，未分到主模型层的 rank 只写 MTP。"
    : t.draft?"草稿缓存按实际层数计入末 stage，合并存储时标在对应组内。":"";
  output("estimated-description","模型架构为 "+architecture+"。组名列出当前 stage 或 owner 实际存储的数据。"+draftNote+ref);
  [ "low","high" ].forEach(k=>{const x=fields[k].valueAsNumber,v=Number.isFinite(x)?Math.max(0,Math.min(100,x)):0;part(k+"-fill").style.width=v+"%";part(k+"-tick").style.left=v+"%";output(k+"-label",(k==="low"?"低水位 ":"高水位 ")+v+"%");});
  fields.dram.setAttribute("aria-invalid", String(dram === null));
  output("pool-label", dram ? (dram.bytes >= TiB ? mem(dram.bytes) : fmt(Number(dram.gib)) + " GiB") : "—");
  const validLength = Number.isSafeInteger(t.T) && t.T > 0 && t.T <= 16777216;
  fields.sequence.setAttribute("aria-invalid", String(!validLength));
  const err=part("errors");err.hidden=true;
  try{
    const requested=fields.block.valueAsNumber;
    const blockError=blockInputError(p,t,requested);
    fields.block.setAttribute("aria-invalid",String(Boolean(blockError)));
    if(blockError) throw Error(blockError);
    output("group-context",groupContext+" · "+fmt(t.block)+" token/块");
    if(!validLength)throw Error("序列长度须为 1～16,777,216 个整 token，可输入 32K。");
    const low=fields.low.valueAsNumber,high=fields.high.valueAsNumber;
    const dramValid = dram && Number.isInteger(low) && Number.isInteger(high) &&
      low >= 0 && low < high && high <= 100;
    if (!dramValid) {
      err.hidden = false;
      err.textContent = "DRAM 池容量须大于 0，最大为 1,000 PiB（1,048,576,000 GiB），可输入 100T 或 100P。水位应满足 0 ≤ 低水位 < 高水位 ≤ 100。";
    }
    if(t.kvpp && stateful(p))throw Error("KVPP 需要单个完整 MLA/SFA 组。");
    if(!fields.interval.disabled && !(t.retentionInterval>0))throw Error("请填写正整数保留间隔，单位为 token。");
    const raw=makeGroups(p,t);
    addExternalDraft(p,t,raw);
    describeWindows(raw,t);
    const groups=priceGroups(layouts[p.name]?.model || p.name,t,raw);activeGroups=groups;
    if(!groups.length){clearPool("本组参数没有有效的物理缓存组。", settings);return;}
    const priced=groups.filter(g=>g.count>0);
    const examples=priced.length ? priced : groups.filter(g=>g.cacheable!==false);
    const samples=examples.flatMap(g=>g.variants);
    const total=groups.reduce((s,g)=>s+g.count,0);
    if (dataset) {
      settings.datasetBlocks = datasetBlocksPerShard(groups, t.T, dataset);
      if (!settings.datasetBlocks) {
        fields.requestCount.setAttribute("aria-invalid", "true");
        output("dataset-error", "数据集去重后的 Key 总数超出精确计算范围。");
        part("dataset-error").hidden = false;
      }
    }
    const keySelect=part("key-sample-group"),which=keySelect.value;
    values(keySelect,examples.map(g=>groups.indexOf(g)),which,i=>groupTitle(groups[i]));
    part("key-sample-choice").hidden=examples.length<2;showKeySample();
    renderBasisGroups(basis,groups);
    output("meta",rangeLabel(samples.map(v=>v.meta),fmt));output("local",rangeLabel(samples.map(v=>v.local),fmt));
    output("key-length",rangeLabel(samples.map(v=>v.length),fmt)+" B");
    output("basis-example","Meta "+part("meta").value+" B/Key · Local "+part("local").value+" B/Key，哈希桶按 "+metaCosts.scenario("dram").allowance+" B/Key。");
    for (const [id, bytes] of [["key-value", "net"], ["key-size", "alloc"]]) {
      const sizes = examples.map(group => group[bytes]);
      output(id, keySizeLabel(sizes));
      part(id).title = rangeLabel(sizes, value => fmt(value) + " B");
    }
    output("chunk-keys",stateful(p)||isV4(p)||t.draft?.window?priced.length+" 个入池组":"每个逻辑块对应 "+fmt(groups.reduce((n,g)=>n+g.variants.length,0))+" 个物理 Key");
    const keysPerSequence = fmt(total);
    output("sequence-keys",keysPerSequence);
    output("kv-keys",keysPerSequence);
    output("sequence-allocation-keys",keysPerSequence);
    for (const [name, size] of [["value", "net"], ["allocation", "alloc"]]) {
      const bytes = groups.reduce((sum, group) => sum + BigInt(group.count) * BigInt(group[size]), 0n);
      budgetBytes("sequence-" + name, bytes);
      const datasetBytes = settings.datasetBlocks?.reduce((sum, blocks, i) =>
        sum + BigInt(blocks) * BigInt(groups[i].variants.length) * BigInt(groups[i][size]), 0n);
      budgetBytes("all-sequences-" + name, datasetBytes ?? null);
    }
    const weights = settings.datasetBlocks && groups.some(g=>g.store||g.schedule)
      ? groups.map((g,i)=>settings.datasetBlocks[i]*g.variants.length) : undefined;
    renderStateSummary(p,t,groups,dataset,settings.datasetBlocks);
    const scenarios = dramValid ? [low,high,100].map(w=>scalePool(groups,percentOf(dram.bytes,w),weights)) : [null,null,null];
    const v = scenarios[1];
    const storageIssue = renderStorage(groups, {high:v, full:scenarios[2]}, settings, dramValid ? "" : err.textContent);
    ["low","high","full"].forEach((name,i)=>{
      const v=scenarios[i];const data=v?[fmt(v.keys),scenarioMem(v.used,GiB),scenarioMem(v.meta),scenarioMem(v.local)]:["—","—","—","—"];
      root.querySelectorAll('[data-scenario="'+name+'"] td').forEach((c,j)=>c.textContent=data[j]);
    });
    const highKeys = v ? fmt(v.keys) : "—";
    output("top-keys",highKeys);output("dram-high-keys",highKeys);
    output("top-meta",v?scenarioMem(v.meta):"—");output("top-local",v?scenarioMem(v.local):"—");
    const noBlocks = dramValid && !total ? "参考序列还没有可写入的完整块。"+(raw[0].store?"联合对齐 "+fmt(raw[0].store.alignment)+" token，哈希前瞻 "+raw[0].store.lookahead+" token。":"") : "";
    const notice = storageIssue || noBlocks;
    part("summary-notice").hidden = !notice;
    output("summary-notice",notice);
    const tbody=part("groups");tbody.replaceChildren();part("group-empty").hidden=true;
    groups.forEach((g,i)=>{
      const label=groupTitle(g)+(g.cacheable===false?"（回放重建）":"");
      const row=tableRow(tbody,[label,fmt(g.span)+" token","","",v?fmt(v.nums[i]):"—"]);
      row.dataset.sequenceKeys=g.count;
    });
    renderGroupSizes();
    output("announce",notice || (v?"高水位 "+fmt(v.keys)+" 个物理 Key。":err.textContent));
    if (dramValid && settings.datasetBlocks && !settings.message) rememberConfiguration();
  }catch(e){clearPool(e.message, settings);err.hidden=false;err.textContent=e.message;}
}
for(const family of ["Qwen","GLM","DeepSeek","Kimi","MiniMax"]){
  const node=document.createElement("optgroup");node.label=family;
  for(const p of catalog.filter(p=>p.family===family))node.append(new Option(p.name,p.name));
  if(node.childElementCount) fields.model.appendChild(node);
}
const savedVersion=initializeModel();
const requestedVersion = new URLSearchParams(location.search).get("v");
selectVersion(versions.find(version => version.id === savedVersion)
  ?? versions.find(version => version.id === requestedVersion || version.label === requestedVersion)
  ?? versions.find(version => version.id === defaultVersionId));
form.addEventListener("change", event => {
  const name = event.target.name, p = profiles.get(fields.model.value);
  if(name==="retention" && fields.retention.value==="interval" && !fields.interval.value){
    fields.interval.value=fields.interval.min;
  }
  if (name === "model") configureModel(p);
  else if (event.target.matches("select") || name==="speculative") optionsFor(p,{},name);
  render();
});
form.addEventListener("input", event => {
  if (event.target.matches('input:not([type="checkbox"])')) render();
});
form.addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.isComposing || !event.target.matches("input[data-quantity]")) return;
  event.preventDefault();
  normalizeQuantity(event.target);
  render();
});
form.addEventListener("focusout", event => {
  const input=event.target;
  if (!input.matches("input[data-quantity]")) return;
  const previous=input.value;
  normalizeQuantity(input);
  if (input.value!==previous) render();
});
form.addEventListener("submit",event=>event.preventDefault());
part("key-sample-group").addEventListener("change",showKeySample);

const formulaTabs = [...part("formulas").querySelectorAll('[role="tab"]')];
const formulaPanels = formulaTabs.map(tab => document.getElementById(tab.getAttribute("aria-controls")));

function selectFormulaTab(activeIndex) {
  formulaTabs.forEach((tab, index) => {
    const active = index === activeIndex;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    formulaPanels[index].hidden = !active;
  });
}

formulaTabs.forEach((tab, index) => {
  tab.addEventListener("click", () => selectFormulaTab(index));
  tab.addEventListener("keydown", event => {
    const count = formulaTabs.length;
    let next;
    switch (event.key) {
      case "ArrowLeft": next = (index + count - 1) % count; break;
      case "ArrowRight": next = (index + 1) % count; break;
      case "Home": next = 0; break;
      case "End": next = count - 1; break;
      default: return;
    }
    event.preventDefault();
    selectFormulaTab(next);
    formulaTabs[next].focus();
  });
});

function revealSection(hash) {
  const target = document.getElementById(hash.slice(1));
  if (!target) return;
  const panel = target.closest("#mc-formulas .mc-formula-panel");
  if (panel) selectFormulaTab(formulaPanels.indexOf(panel));
  const visibleTarget = target.closest("[hidden]") ? panel : target;
  if (!visibleTarget) return;
  for (let node = visibleTarget; node && node !== root; node = node.parentElement) {
    if (node.tagName === "DETAILS") node.open = true;
  }
  return visibleTarget;
}
root.addEventListener("click", event => {
  const link = event.target.closest("a[href^='#mc-']");
  if (!link || event.defaultPrevented || link.target || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const target = revealSection(link.hash);
  if (!target?.closest("#mc-formulas")) return;
  event.preventDefault();
  if (location.hash !== link.hash) history.pushState(history.state, "", link.hash);
  target.focus({preventScroll: true});
  target.scrollIntoView();
});
function openLinkedSection() {
  if (location.hash.startsWith("#mc-")) revealSection(location.hash)?.scrollIntoView();
}
window.addEventListener("hashchange", () => {
  openLinkedSection();
  render();
});
openLinkedSection();

})();
