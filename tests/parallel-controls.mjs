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
  function choose(field, value) {
    const input = fields[field];
    input.value = String(value);
    input.dispatchEvent(new Event("change", {bubbles:true}));
    check(input.value === String(value), field + "=" + value);
    check(element("errors").hidden, element("errors").textContent);
    selections++;
  }
  const degrees = name => Array.from(fields[name].options, option => Number(option.value));
  const layout = () => ["sequence-keys","sequence-value","budget-total"].map(id => element(id).textContent).join("|");
  const listed = new Set(Array.from(fields.model.options, option => option.value));
  for (const model of profiles) {
    if (!listed.has(model.name)) continue;
    choose("model", model.name);
    const standaloneDcp = ["mla","sfa","kimi","kimiSfa"].includes(model.kind);
    const kvpp = ["mla","sfa"].includes(model.kind);
    const hasPcp = ["mla","sfa","kimi","kimiSfa","glmHybrid","qsa"].includes(model.kind);
    const qwenSmall = ["Qwen3.5-2B","Qwen3.5-4B","Qwen3.5-9B"].includes(model.name);
    check(!fields.tp.disabled && degrees("tp").every(n => n <= 16 && model.q % n === 0), "TP");
    check(fields.pp.disabled === qwenSmall && degrees("pp").every(n => n <= model.L), "PP");
    if (!fields.pp.disabled) choose("pp", 2);
    choose("model", model.name);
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
      if (n > 1) check(fields.lw.disabled && +fields.lw.value === 0, "非 Layerwise");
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
        const row = [...element("groups").rows].find(row => row.cells[0].textContent.includes("循环状态"));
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
