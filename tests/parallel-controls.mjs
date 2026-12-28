// Executed inside the built page by the offline Chrome regression.
export function exerciseParallelControls() {
  const element = id => document.getElementById("mc-" + id);
  const fields = element("form").elements;
  const profiles = JSON.parse(element("catalog").textContent);
  const failures = [];
  let selections = 0;
  function check(condition, detail) {
    if (!condition) failures.push(fields.model.value + " · " + detail);
  }
  function checkGroupNames() {
    const rows = Array.from(element("groups").rows);
    check(rows.every(row=>row.cells.length===5), "Stage 只展示五列");
    const stored = rows.filter(row => Number(row.dataset.sequenceKeys)>0);
    const titles = (stored.length ? stored : rows.filter(row => row.cells[2].title !== "0 B"))
      .map(row => row.cells[0].textContent);
    const choices = element("key-sample-group");
    check(titles.length > 0 && titles.length === choices.length &&
      titles.every((title,i) => title === choices.options[i].text), "Stage 表与 Key 分组名称");
    check(element("value-formula").textContent.includes(titles[choices.selectedIndex]), "Key 示例与公式名称");
    for (const node of document.querySelectorAll("[data-model-layout]:not([hidden]) [data-basis-group]")) {
      const stage = node.dataset.basisStage ?? 0;
      check(titles.includes("PP" + stage + " · 组" + node.dataset.basisGroup + " " + node.textContent), "推算口径与分组名称");
    }
    if (!fields.speculative.checked) {
      check(!titles.some(title => /MTP|草稿|DSpark|EAGLE3|DFlash/.test(title)), "关闭投机后无草稿");
    }
  }
  function choose(field, value) {
    const input = fields[field];
    input.value = String(value);
    input.dispatchEvent(new Event("change", {bubbles:true}));
    check(input.value === String(value), field + "=" + value);
    check(element("errors").hidden, element("errors").textContent);
    checkGroupNames();
    selections++;
  }
  const degrees = name => Array.from(fields[name].options, option => Number(option.value));
  const layout = () => ["sequence-keys","sequence-value","budget-total"].map(id => element(id).textContent).join("|");
  const listed = new Set(Array.from(fields.model.options, option => option.value));
  for (const model of profiles) {
    if (!listed.has(model.name)) continue;
    choose("model", model.name);
    check(!fields.preset && !element("advanced").querySelector(
      '#mc-preset, .mc-state-toolbar, [aria-label="载入模型配置"]'
    ), "模型与并行参数标题旁无机型配置选择器");
    if(model.kernel){
      const initial=model.poolProfiles[0];
      check(!fields.tp.title.includes(initial.label),"TP 提示不展示机型配置名称");
      check(!fields.maxNumBatchedTokens.hasAttribute("list"),"调度上限为纯输入框");
      check(!fields.maxNumBatchedTokens.disabled && fields.maxNumBatchedTokens.value===String(initial.budget),"默认调度上限");
      const defaults={tp:initial.tp,pp:initial.pp??1,pcp:initial.pcp??1,dcp:initial.dcp??1,
        lw:initial.lw??0,dtype:initial.dtype??"bf16",idx:initial.idx,ssm:initial.ssm??model.stateBytes,
        block:initial.block??128,draftTokens:initial.tokens};
      for(const [name,value] of Object.entries(defaults)){
        if(value!=null) check(fields[name].value===String(value),name+" 采用模型默认配置");
      }
      check(fields.retention.querySelector('[value="interval"]').disabled,"拒绝周期性保留");
    }else check(fields.maxNumBatchedTokens.disabled,"无状态时隐藏分段上限");
    const standaloneDcp = ["mla","sfa","kimi","kimiSfa"].includes(model.kind);
    const kvpp = ["mla","sfa"].includes(model.kind);
    const hasPcp = ["mla","sfa","kimi","kimiSfa","glmHybrid","qsa"].includes(model.kind);
    const qwenSmall = ["Qwen3.5-2B","Qwen3.5-4B","Qwen3.5-9B"].includes(model.name);
    check(!fields.tp.disabled && degrees("tp").every(n => n <= 16 && model.q % n === 0), "TP");
    check(fields.pp.disabled === qwenSmall && degrees("pp").every(n => n <= model.L), "PP");
    if (!fields.pp.disabled) choose("pp", 2);
    choose("model", model.name);
    if(model.kernel){
      if(degrees("lw").includes(0))choose("lw",0);
      choose("pcp",1);
      choose("dcp",1);
      choose("pp",1);
    }
    choose("tp", 2);
    check(fields.dcp.disabled !== standaloneDcp, "独立 DCP");
    if (standaloneDcp) choose("dcp", 2);
    choose("dcp", 1);
    check(fields.kvpp.disabled !== kvpp, "KVPP");
    if (kvpp) {
      choose("kvpp", 1);
      check(fields.dcp.disabled && fields.lw.disabled, "KVPP 组合");
      choose("kvpp", 0);
    }
    choose("tp", 1);
    check(fields.pcp.disabled !== hasPcp, "PCP");
    if (!hasPcp) {
      check(degrees("pcp").join() === "1" && +fields.pcp.value === 1, "PCP 固定为关闭");
      if (model.kind === "v41") {
        choose("dtype", "packed");
        check(fields.tp.disabled && +fields.tp.value === 1 && fields.pcp.disabled, "packed 格式 TP / PCP");
      }
      continue;
    }
    const before = layout();
    const choices = degrees("pcp");
    check(choices.join() === "1,2,4,8,16", "TP1 的 PCP 选项");
    for (const n of choices) {
      choose("pcp", n);
      if (n > 1){
        const cpGva=["glmHybrid","kimiSfa"].includes(model.kind);
        check(fields.lw.disabled!==cpGva && +fields.lw.value===0,"PCP 和 GVA 联动");
      }
      check(element("cap-dram-keys").textContent !== "—", "PCP" + n + " 容量");
      if (kvpp) {
        check(layout() === before, "PCP" + n + " 完整 KV 块");
      }
    }
    choose("tp", 2);
    if (model.kernel) {
      check(degrees("pcp").every(n => model.kh % (2*n) === 0 && model.vh % (2*n) === 0), "状态头整除");
      fields.block.value = "8192";
      fields.block.dispatchEvent(new Event("input", {bubbles:true}));
      const stateRowBytes = () => {
        const row = [...element("groups").rows].find(row => / (KDA|GDN) ·/.test(row.cells[0].textContent));
        return row && Number(row.cells[2].title.replace(/[^0-9]/g,""));
      };
      choose("pcp", 1);
      const state1 = stateRowBytes();
      choose("pcp", 2);
      check(state1 > 0 && stateRowBytes() * 2 === state1, "循环状态按 PCP 分片");
    } else {
      choose("pcp", 2);
    }
    if (kvpp || model.kind === "kimiSfa") {
      check(degrees("dcp").join() === "1,2,4", "TP2 / PCP2 联合 DCP");
      choose("dcp", 4);
    } else {
      check(fields.dcp.disabled, "PCP2 使用 DCP1");
    }
  }
  const kvppRanks = 16, pipelineStages = 8, blockTokens = 1024;
  const targetLayers = 78, draftOnly = kvppRanks - Math.floor(targetLayers / pipelineStages);
  for (const name of ["GLM-5.2", "GLM-5.3"]) {
    choose("model", name);
    choose("tp", kvppRanks);
    choose("pp", pipelineStages);
    choose("kvpp", 1);
    choose("block", blockTokens);
    const rows = element("groups").rows;
    check(rows.length === targetLayers, "KVPP 空分片不写入");
    fields.speculative.click();
    checkGroupNames();
    const draftRows = [...rows].filter(row => row.cells[0].textContent.includes("MTP"));
    check(draftRows.length === kvppRanks && rows.length === targetLayers + draftOnly, "末段 MTP 副本");
    check(draftRows.slice(-draftOnly).every(row => row.cells[0].textContent.includes("MTP · 1 层（MLA + Indexer）") &&
      row.cells[2].title === "1,441,792 B"), "仅存 MTP 的分片");
    check(element("sequence-keys").textContent === "2,720" &&
      element("sequence-value").title === "3,858,759,680 B", "32K 序列的 KVPP + MTP 容量");
    fields.speculative.click();
    checkGroupNames();
    check(rows.length === targetLayers, "关闭 MTP 移除草稿分片");
  }
  for (const name of ["DeepSeek-V4-Flash", "DeepSeek-V4-Flash-0731"]) {
    choose("model", name);
    fields.speculative.checked = true;
    fields.speculative.dispatchEvent(new Event("change", {bubbles:true}));
    check(fields.speculative.checked, "配套投机草稿");
    check(fields.pcp.disabled && fields.dcp.disabled && +fields.pcp.value === 1, "投机草稿按完整 KV 块入池");
    choose("lw", 1);
    check(fields.pcp.disabled && +fields.pcp.value === 1, "GVA Layerwise 使用 PCP1");
    choose("lw", 0);
    check(fields.pcp.disabled && +fields.pcp.value === 1, "恢复非 Layerwise 后 PCP 仍为 1");
  }
  choose("model", "Qwen3-32B");
  return {models:listed.size, selections, failures};
}
