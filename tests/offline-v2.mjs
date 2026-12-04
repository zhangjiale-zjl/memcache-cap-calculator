import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {appendFile, cp, mkdir, mkdtemp, writeFile} from "node:fs/promises";
import {join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {assembleV2} from "../scripts/build-v2.mjs";
import {ubsioProfile} from "../src/metadata/abi.mjs";

const [browser, scratch] = process.argv.slice(2);
if (!browser || !scratch) throw new Error("node tests/offline-v2.mjs CHROME_EXECUTABLE SCRATCH_DIRECTORY");
const project = fileURLToPath(new URL("../", import.meta.url));
await mkdir(scratch, {recursive:true});
const work = await mkdtemp(join(resolve(scratch), "offline-"));

// This module runs after the real calculator boot in a file:// document.
function exercisePage(testLargeCapacities) {
  const q = id => document.getElementById("mc-" + id), fields = q("form").elements;
  const reportCell = element => ({label:element.textContent, bytes:element.title.replace(/[^\d]/g, "")});
  const report = id => reportCell(q(id));
  const bytes = id => Number(report(id).bytes);
  const count = id => {
    const value = q(id).textContent;
    return value === "—" ? null : Number(value.replaceAll(",", ""));
  };
  const budgets = () => ({
    meta:bytes("total-meta"), local:bytes("total-local"), ubsio:bytes("total-ubsio"),
    metadata:bytes("budget-total"), host:bytes("host-ram"), dramKeys:count("cap-dram-keys"),
    fsKeys:count("cap-fs-keys"), wcKeys:count("cap-wc-keys"), distinct:count("unique-keys"),
    kv:[q("key-value").title, q("sequence-value").title, q("sequence-keys").textContent]
  });
  const result = {normal:budgets(), metaEquation:q("equation-meta").textContent,
    localEquation:q("equation-local").textContent,
    shared:["meta","local"].map(service => q("equation-shared-" + service).firstElementChild.title),
    fsFormula:q("fs-index-formula").textContent, fsHistory:q("fs-observation").textContent,
    memHistory:q("mem-observation").textContent,
    metaRows:q("meta-structures").rows.length, localRows:q("local-structures").rows.length,
    hasLease:!!q("structure-lease-clients"), localTable:q("local-structures").textContent};
  const dramDetail = q("dram-detail");
  const formulas = q("formulas"), fsBasis = q("fs-basis"), fsStructures = q("fs-structures");
  const tabs = [...formulas.querySelectorAll('[role="tab"]')];
  const panels = tabs.map(tab => document.getElementById(tab.getAttribute("aria-controls")));
  const tabState = () => ({
    open:formulas.open, selected:tabs.filter(tab => tab.getAttribute("aria-selected") === "true").map(tab => tab.id),
    focusable:tabs.filter(tab => tab.tabIndex === 0).map(tab => tab.id),
    visible:panels.filter(panel => !panel.hidden).map(panel => panel.id)
  });
  result.formulaBoot = tabState();
  result.formulaTabs = tabs.map((tab, i) => [tab.textContent, panels[i].id, panels[i].getAttribute("aria-labelledby")]);
  formulas.open = true;
  tabs[0].click();
  tabs[0].focus();
  result.formulaKeyboard = ["ArrowLeft", "ArrowRight", "ArrowRight", "End", "Home", "ArrowRight"].map(key => {
    const event = new KeyboardEvent("keydown", {key, bubbles:true, cancelable:true});
    document.activeElement.dispatchEvent(event);
    return {key, handled:event.defaultPrevented, focus:document.activeElement.id, state:tabState()};
  });
  function jump(link) {
    link.click();
    return {hash:location.hash, focus:document.activeElement.id, state:tabState()};
  }
  formulas.open = false;
  const metaJump = jump(document.querySelector('a[href="#mc-meta-basis"]'));
  const serviceSections = [...q("meta-basis").querySelectorAll(".mc-service-tables > section")];
  result.metaLayout = {
    columns:getComputedStyle(serviceSections[0].parentElement).gridTemplateColumns.split(" ").length,
    tabColumns:getComputedStyle(tabs[0].parentElement).gridTemplateColumns.split(" ").length,
    sideBySide:serviceSections[0].offsetTop === serviceSections[1].offsetTop &&
      serviceSections[0].offsetLeft < serviceSections[1].offsetLeft,
    budgetHeaders:serviceSections.map(section => {
      const header = section.querySelector("thead th:last-child"), style = getComputedStyle(header);
      return [header.textContent, style.textAlign, style.whiteSpace];
    }),
    maxProseWidth:q("meta-profile").getBoundingClientRect().width,
    fullTabWidth:q("meta-basis").getBoundingClientRect().width,
    sourceRadius:getComputedStyle(q("metadata-commit")).borderTopLeftRadius
  };
  tabs[0].click();
  const fsJump = jump(q("formula-core").querySelector('a[href="#mc-fs-observation"]'));
  const fsPanel = q("formula-localfs"), fileTable = q("fs-files").closest("table");
  const metaFromFs = jump(fsBasis.querySelector('a[href="#mc-meta-basis"]'));
  result.formulaJumps = {metaJump, fsJump, metaFromFs};
  tabs[2].click();
  result.fsStructure = {
    sharedTitle:q("meta-basis").querySelector("h3").textContent,
    title:fsPanel.querySelector("h3").textContent,
    commit:q("fs-commit").querySelector("code").textContent, commitUrl:q("fs-commit").href,
    abi:q("fs-abi-note").textContent,
    headings:[...fsPanel.querySelectorAll(":scope > section > h3")].map(heading => heading.textContent),
    symbols:[...fsPanel.querySelectorAll(".mc-basis-terms dt")].map(term => term.textContent),
    inFormula:formulas.contains(fsPanel) && fsPanel.contains(fsBasis) && fsPanel.contains(fsStructures),
    inCapacity:q("localfs").contains(fsBasis),
    costs:[...fsStructures.rows].map(row=>row.cells[1].textContent),
    sizes:[...fsStructures.querySelectorAll(".mc-basis-fields")].map(note=>note.textContent),
    popovers:[...fsStructures.querySelectorAll("button[popovertarget]")].map(button => {
      const id = button.getAttribute("popovertarget"), panel = document.getElementById(id);
      button.click();
      const opened = panel.matches(":popover-open");
      if (opened) panel.hidePopover();
      return {id, opened, declaration:panel.querySelector("pre").textContent,
        source:panel.querySelector(".mc-source-links a").href};
    })
  };
  result.fsFile = {
    headers:[...fileTable.tHead.rows[0].cells].map(cell => cell.textContent),
    rowLayout:getComputedStyle(q("fs-files").rows[0]).display,
    fitsPanel:fsPanel.scrollWidth <= fsPanel.clientWidth,
    rows:[...q("fs-files").rows].map(row => [...row.cells].map(cell => ({
      ...reportCell(cell), type:cell.tagName, align:getComputedStyle(cell).textAlign, mobileLabel:cell.dataset.label
    }))),
    fileFormula:q("fs-file-formula").textContent, quotaFormula:q("fs-quota-formula").textContent
  };
  function fsBreakdown() {
    const increments = q("fs-increments"), capacity = q("fs-capacity-breakdown");
    return {
      incrementHidden:increments.hidden,
      incrementHeaders:[...increments.tHead.rows[0].cells].slice(1).map(cell => cell.textContent),
      incrementRows:[...increments.rows].slice(1).filter(row => !row.hidden).map(row => row.cells[0].textContent),
      groups:["shared","backend"].map(group => ["meta","local","index"].map(service => report("equation-" + group + "-" + service))),
      totals:["meta","local","index","total"].map(name => report("fs-increment-" + name)),
      subtotal:report("disk-subtotal"), slotIndex:report("fs-index"),
      capacityHidden:capacity.hidden,
      capacityRows:[...capacity.rows].slice(1).map(row => row.cells[0].textContent),
      disk:["logical","blocks","directory","total"].map(name => report("fs-capacity-" + name)),
      logicalLimit:report("fs-capacity-logical-limit"), diskLimit:report("fs-capacity-disk-limit"),
      highRow:[...q("fs-rows").querySelector('[data-fs-scenario="high"]').cells].slice(2).map(reportCell)
    };
  }
  result.fsBreakdown = fsBreakdown();
  formulas.open = false;
  result.detailMetrics = {
    meta:count("meta"), local:count("local"), keyLength:q("key-length").textContent,
    highKeys:count("dram-high-keys"), diskKeys:count("fs-keys"), diskIndex:q("fs-unit").textContent,
    dramColumns:[...dramDetail.querySelector("table").rows].map(row=>row.cells.length),
    stageOpeners:[...document.querySelectorAll('button[popovertarget="mc-group-detail"]:not([popovertargetaction])')].map(button=>button.id)
  };
  const originalHigh = fields.high.value;
  setCapacity("high", "85");
  result.adjustedDramKeys = [count("dram-high-keys"), count("cap-dram-keys")];
  setCapacity("high", originalHigh);
  function setCapacity(name, value, commit = false) {
    const field = fields[name];
    field.value = value;
    field.dispatchEvent(new Event("input", {bubbles:true}));
    if (commit) field.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true, cancelable:true}));
  }
  function storageState() {
    return {wc:fields.wcCapacity.value, fs:fields.fsCapacity.value, fsDisabled:fields.fsCapacity.disabled,
      fsInvalid:fields.fsCapacity.getAttribute("aria-invalid"),
      error:q("storage-error").textContent, capacityHidden:q("ubsio-cap-group").closest("tbody").hidden,
      diskHidden:q("localfs").hidden, ubsioHidden:q("total-ubsio").closest("[data-ubsio-only]").hidden,
      commonHidden:q("common-line").hidden, rowSpan:q("ubsio-cap-group").rowSpan,
      fileRows:q("fs-files").rows.length, detailDiskKeys:count("fs-keys"),
      fileBreakdownHidden:q("fs-files").closest("[data-fs-only]").hidden,
      incrementHidden:q("fs-increments").hidden, capacityBreakdownHidden:q("fs-capacity-breakdown").hidden,
      pool:bytes("configured-ram"), dramMetadata:bytes("dram-subtotal"), diskMetadata:bytes("disk-subtotal")};
  }
  setCapacity("wcCapacity", "");
  result.incompleteWCache = storageState();
  setCapacity("wcCapacity", "50");
  result.recovered = budgets();
  setCapacity("wcCapacity", "0T", true);
  result.off = {state:storageState(), budget:budgets()};
  setCapacity("fsCapacity", "200");
  result.attemptedLocalFs = {state:storageState(), budget:budgets()};
  setCapacity("wcCapacity", "1");
  result.memoryState = storageState();
  result.memoryOnly = budgets();
  setCapacity("fsCapacity", "0.125T", true);
  result.reenabled = {state:storageState(), budget:budgets()};
  if (testLargeCapacities) {
    const pools = [["dram", "dram"], ["wcCapacity", "wc"], ["fsCapacity", "fs"]];
    const fieldsState = () => pools.map(([name]) => fields[name].value);
    const capacityState = () => ({
      summaries:pools.map(([, id]) => ({
        configured:report("cap-" + id + "-configured"),
        water:report("cap-" + id + "-water"),
        keys:count("cap-" + id + "-keys"),
        blob:report("cap-" + id + "-blob")
      })),
      ram:report("configured-ram"), host:report("host-ram"),
      metadata:report("budget-total"), unique:report("unique-bytes"),
      localFs:fsBreakdown(),
      invalid:pools.map(([name]) => fields[name].getAttribute("aria-invalid")),
      errors:["errors", "storage-error", "fs-error"].filter(id => !q(id).hidden).map(id => q(id).textContent)
    });
    const commit = (name, method) => {
      const event = method === "enter" ? new KeyboardEvent("keydown", {key:"Enter", bubbles:true, cancelable:true})
        : new FocusEvent("focusout", {bubbles:true});
      fields[name].dispatchEvent(event);
    };
    result.hint = q("capacity-hint").textContent;
    result.large = ["100T", "100P", "1000P"].map(value => {
      setCapacity("fsCapacity", "0");
      setCapacity("dram", value);
      setCapacity("wcCapacity", value);
      const memoryOnly = capacityState();
      setCapacity("fsCapacity", value);
      const input = {values:fieldsState(), capacity:capacityState()};
      for (const [name] of pools) commit(name, "enter");
      const enter = {values:fieldsState(), capacity:capacityState()};
      for (const [name] of pools) setCapacity(name, value);
      for (const [name] of pools) commit(name, "focusout");
      const focusout = {values:fieldsState(), capacity:capacityState()};
      return {memoryOnly, input, enter, focusout};
    });
    result.invalidCapacities = pools.map(([name], index) => ["1001P", "1000.000000000000000001P"].map(value => {
      setCapacity(name, value, true);
      const invalid = capacityState();
      setCapacity(name, "1000P");
      return {invalid:invalid.invalid[index], configured:invalid.summaries[index].configured, errors:invalid.errors};
    }));
    const fractional = "999.999999999999999P";
    result.fractional = pools.map(([name], index) => {
      setCapacity(name, fractional, true);
      const state = capacityState();
      const {configured, water} = state.summaries[index];
      const observed = {value:fields[name].value, invalid:state.invalid[index], cap:configured, water};
      setCapacity(name, "1000P");
      return observed;
    });
    const aliases = ["2g", "2Gb", "2GiB", "2t", "2Tb", "2TiB", "2p", "2Pb", "2PiB"];
    result.aliases = pools.map(([name]) => aliases.map(value => {
      setCapacity(name, value, true);
      return fields[name].value;
    }));
    setCapacity("dram", "64");
    setCapacity("fsCapacity", "1000P");
    result.largeBackendOnly = capacityState();
  }
  const record = document.createElement("pre");
  record.id = "v2-budget-test-result";
  record.textContent = JSON.stringify(result);
  document.body.append(record);
}

async function variant(name, module, edit) {
  const root = join(work,name);
  await cp(join(project,"src"),join(root,"src"),{recursive:true});
  await cp(join(project,"evidence"),join(root,"evidence"),{recursive:true});
  await cp(join(project,"licenses"),join(root,"licenses"),{recursive:true});
  if (edit) await appendFile(join(root,"src/metadata",module+".mjs"),"\n"+edit+"\n");
  const html = await assembleV2(root);
  const run = "<script type=\"module\">(" + exercisePage.toString() + ")(" + (name === "reference") + ");</script>";
  const file = join(root,"calculator.html");
  await writeFile(file,html.replace("</body>",()=>run+"\n</body>"));
  const initialHash = name === "grow-pending" ? "#mc-fs-observation" : "";
  const windowSize = initialHash ? "500,900" : "1280,900";
  const child = spawnSync(browser, ["--headless", "--disable-gpu", "--disable-background-networking",
    "--disable-component-update", "--no-first-run", "--no-default-browser-check", "--enable-logging=stderr",
    "--window-size=" + windowSize, "--user-data-dir=" + join(work,"browser-profile"), "--dump-dom", pathToFileURL(file).href + initialHash],
    {encoding:"utf8",maxBuffer:8*1024*1024,timeout:45000,windowsHide:true});
  if (child.error) throw child.error;
  assert.equal(child.status,0,child.stderr);
  const match=child.stdout.match(/<pre id="v2-budget-test-result">([^<]*)<\/pre>/);
  assert.ok(match,"Calculator failed to finish in offline Chrome: "+name+"\n"+child.stderr);
  return JSON.parse(match[1].replaceAll("&lt;","<").replaceAll("&gt;",">").replaceAll("&amp;","&"));
}

const reference=await variant("reference");
assert.equal(reference.normal.metadata,11280990);
assert.equal(reference.normal.host,122417848926);
const tabIds = ["core", "meta", "fs", "layout"].map(name => "mc-formula-tab-" + name);
const panelIds = ["mc-formula-core", "mc-meta-basis", "mc-formula-localfs", "mc-formula-layout"];
const tabState = (index, open = true) => ({
  open, selected:[tabIds[index]], focusable:[tabIds[index]], visible:[panelIds[index]]
});
assert.deepEqual(reference.formulaBoot, tabState(0, false));
assert.deepEqual(reference.formulaTabs, ["核心公式","MemCache 元数据","UBSIO LocalFS","推算口径"].map((label, i) =>
  [label, panelIds[i], tabIds[i]]));
assert.deepEqual(reference.formulaKeyboard, [
  ["ArrowLeft",3], ["ArrowRight",0], ["ArrowRight",1], ["End",3], ["Home",0], ["ArrowRight",1]
].map(([key, i]) => ({key, handled:true, focus:tabIds[i], state:tabState(i)})));
const metaAnchor = {hash:"#mc-meta-basis", focus:"mc-meta-basis", state:tabState(1)};
assert.deepEqual(reference.formulaJumps, {
  metaJump:metaAnchor,
  fsJump:{hash:"#mc-fs-observation", focus:"mc-fs-observation", state:tabState(2)},
  metaFromFs:metaAnchor
});
const {columns, sideBySide, budgetHeaders, maxProseWidth, fullTabWidth, sourceRadius} = reference.metaLayout;
assert.equal(columns, 2);
assert.equal(reference.metaLayout.tabColumns, 4);
assert.ok(sideBySide);
assert.deepEqual(budgetHeaders, Array(2).fill(["堆块预算（B/Key）","right","nowrap"]));
assert.ok(maxProseWidth > 0 && maxProseWidth < fullTabWidth);
assert.equal(sourceRadius, "999px");
assert.equal(reference.fsStructure.sharedTitle,"单 Key 元数据结构");
assert.equal(reference.fsStructure.title,"单 Key 索引结构");
assert.equal(reference.fsStructure.commit, ubsioProfile.revision);
assert.equal(reference.fsStructure.commitUrl, ubsioProfile.source + "/commit/" + ubsioProfile.sourceRevision);
assert.ok(reference.fsStructure.abi.startsWith(ubsioProfile.abi));
assert.deepEqual(reference.fsStructure.headings, ["公式符号","LocalFS 常驻索引","新增 Key 元数据大小","新增 Key 磁盘占用"]);
assert.deepEqual(reference.fsStructure.symbols, ["L","V","S","H"]);
assert.ok(reference.fsStructure.inFormula && !reference.fsStructure.inCapacity);
const fileTypes = ["FileIndexNode","IndexedFile","FileRecord","FileEvictionNode"];
assert.deepEqual(reference.fsStructure.popovers.map(({id})=>id), fileTypes.map(id=>"mc-structure-"+id));
assert.ok(reference.fsStructure.popovers.every(({opened})=>opened));
assert.deepEqual(reference.fsStructure.costs,["128 + S + H","计入外层","计入外层","计入外层"]);
const [fileIndex, indexedFile, fileRecord, evictionNode] = reference.fsStructure.popovers.map(({declaration})=>declaration);
assert.equal(fileIndex,"using FileIndex = std::unordered_map<std::string, IndexedFile>;");
assert.match(indexedFile,/^struct IndexedFile \{[\s\S]*std::atomic<uint32_t> references\{0\};/);
assert.equal(fileRecord,"struct FileRecord {\n    std::string leaf;\n    uint64_t sizeBytes;\n};");
assert.match(evictionNode,/^struct FileEvictionNode \{[\s\S]*FileEvictionNode \*previous\{ nullptr \};/);
assert.deepEqual(reference.fsStructure.popovers.map(({source})=>new URL(source).hash),["#L51","#L44","#L29","#L34"]);
assert.deepEqual(reference.fsFile.headers, ["KV Blob（V）","文件尾（L + 11 B）","逻辑文件（V + 文件尾）","磁盘块占用（4 KiB 对齐）"]);
assert.equal(reference.fsFile.rowLayout, "table-row");
assert.ok(reference.fsFile.fitsPanel);
assert.equal(reference.fsFile.rows.length, 1);
const singleFile = reference.fsFile.rows[0];
assert.equal(singleFile.length, 4);
assert.ok(singleFile.every((cell, i) => cell.type === "TD" && cell.align === "left" && cell.mobileLabel === reference.fsFile.headers[i]));
const [blob, footer, logicalFile, fileBlocks] = singleFile.map(cell => BigInt(cell.bytes));
assert.equal(footer, 167n);
assert.equal(logicalFile, blob + footer);
assert.equal(fileBlocks, (logicalFile + 4095n) / 4096n * 4096n);
assert.match(reference.fsFile.fileFormula, /文件尾 = \(L \+ 11\) B.*逻辑文件 = V \+ 文件尾.*align4096/);
assert.match(reference.fsFile.quotaFormula, /文件系统总容量 × 90%.*配额 × 90%/);

function assertLocalFsBreakdown(breakdown, dramKeys, fsKeys, diskLimit) {
  const {incrementHidden, incrementHeaders, incrementRows, groups, totals, subtotal, slotIndex,
    capacityHidden, capacityRows, disk, logicalLimit, highRow} = breakdown;
  assert.equal(incrementHidden, false);
  assert.equal(capacityHidden, false);
  assert.deepEqual(incrementHeaders, ["MetaService 落盘新增","LocalService 落盘新增","LocalFS 文件索引"]);
  assert.deepEqual(incrementRows, ["共有 Key 新增","仅后端 Key","合计"]);
  assert.deepEqual(capacityRows, ["逻辑文件占用","文件数据块占用","两级目录估算","磁盘占用合计（数据块 + 目录）"]);

  const common = BigInt(Math.min(dramKeys, fsKeys)), backendOnly = BigInt(fsKeys) - common;
  assert.deepEqual(groups.map(row => row.map(({bytes}) => BigInt(bytes))),
    [[176n,48n,318n].map(rate => rate * common), [620n,368n,318n].map(rate => rate * backendOnly)]);
  assert.ok(groups.flat().every(({label}) => / Key × .*\/Key = [\d,.]+ (?:[KMGTP]iB|B)$/.test(label)));
  assert.deepEqual(totals.slice(0,3).map(({bytes}) => BigInt(bytes)),
    groups[0].map((cell, i) => BigInt(cell.bytes) + BigInt(groups[1][i].bytes)));
  assert.deepEqual(totals[3], subtotal);
  assert.equal(BigInt(subtotal.bytes), totals.slice(0,3).reduce((sum, cell) => sum + BigInt(cell.bytes), 0n));
  assert.deepEqual(totals[2], slotIndex);
  assert.equal(slotIndex.bytes, highRow[3].bytes);

  assert.equal(breakdown.diskLimit.bytes, String(diskLimit));
  assert.equal(logicalLimit.bytes, String(diskLimit * 90n / 100n * 90n / 100n));
  const [logical, blocks, directory, total] = disk.map(cell => BigInt(cell.bytes));
  assert.deepEqual(disk.slice(0,3).map(cell => cell.bytes), highRow.slice(0,3).map(cell => cell.bytes));
  assert.equal(logical, BigInt(fsKeys) * logicalFile);
  assert.equal(blocks, BigInt(fsKeys) * fileBlocks);
  assert.equal(total, blocks + directory);
  assert.ok(logical <= BigInt(logicalLimit.bytes) && total <= diskLimit);
}
const GiB = 2n ** 30n;
assertLocalFsBreakdown(reference.fsBreakdown, reference.normal.dramKeys, reference.normal.fsKeys, 100n * GiB);
assert.deepEqual(reference.detailMetrics, {
  meta:956, local:320, keyLength:"156 B", highKeys:reference.normal.dramKeys,
  diskKeys:reference.normal.fsKeys, diskIndex:"318 B/Key", dramColumns:[5,5,5,5],
  stageOpeners:["mc-group-trigger"]
});
assert.equal(reference.adjustedDramKeys[0],reference.adjustedDramKeys[1]);
assert.ok(reference.adjustedDramKeys[0]<reference.normal.dramKeys);
assert.equal(reference.incompleteWCache.fs,"100");
assert.ok(reference.incompleteWCache.fsDisabled);
assert.match(reference.incompleteWCache.error,/WCache 池容量/);
assert.deepEqual(reference.recovered,reference.normal);
const off=reference.off;
assert.equal(off.state.wc,"0");
assert.equal(off.state.fs,"0");
assert.equal(off.state.fsInvalid,null);
assert.equal(off.state.error,"");
assert.ok(off.state.fsDisabled && off.state.capacityHidden && off.state.diskHidden &&
  off.state.ubsioHidden && off.state.commonHidden);
assert.equal(off.state.detailDiskKeys,null);
assert.ok(off.state.fileBreakdownHidden);
assert.ok(off.state.incrementHidden && off.state.capacityBreakdownHidden);
assert.equal(off.state.fileRows,0);
assert.equal(off.state.pool,64*2**30);
assert.equal(off.state.diskMetadata,0);
assert.equal(off.budget.ubsio,0);
assert.equal(off.budget.metadata,off.state.dramMetadata);
assert.equal(off.budget.metadata,off.budget.meta+off.budget.local);
assert.equal(off.budget.host,off.state.pool+off.budget.metadata);
assert.equal(off.budget.distinct,off.budget.dramKeys);
assert.equal(off.budget.fsKeys,null);
assert.equal(off.budget.wcKeys,null);
assert.deepEqual(reference.attemptedLocalFs,off);
assert.equal(reference.memoryState.fs,"0");
assert.equal(reference.memoryState.rowSpan,1);
assert.ok(!reference.memoryState.fsDisabled && !reference.memoryState.capacityHidden && reference.memoryState.diskHidden);
assert.equal(reference.memoryOnly.fsKeys,null);
assert.ok(reference.memoryOnly.wcKeys>0);
assert.equal(reference.reenabled.state.fs,"128");
assert.equal(reference.reenabled.state.rowSpan,2);
assert.ok(!reference.reenabled.state.diskHidden && reference.reenabled.budget.fsKeys>0);
assert.ok(!reference.reenabled.state.fileBreakdownHidden);
assert.ok(!reference.reenabled.state.incrementHidden && !reference.reenabled.state.capacityBreakdownHidden);
assert.equal(reference.reenabled.state.detailDiskKeys,reference.reenabled.budget.fsKeys);
assert.match(reference.hint, /1T = 1024 GiB，1P = 1024T/);
for (const [i, [input, gib, label]] of [["100T", 102400n, "100 TiB"], ["100P", 104857600n, "100 PiB"],
  ["1000P", 1048576000n, "1,000 PiB"]].entries()) {
  const {memoryOnly, input:typed, enter, focusout} = reference.large[i];
  const capacity = gib * GiB;
  assert.deepEqual(typed.values, Array(3).fill(input));
  assert.deepEqual(enter.values, Array(3).fill(String(gib)));
  assert.deepEqual(focusout, enter);
  assert.deepEqual(typed.capacity, enter.capacity);
  const {summaries, errors, invalid, ram, host, metadata, unique, localFs} = typed.capacity;
  assert.deepEqual(errors, []);
  assert.deepEqual(invalid, Array(3).fill("false"));
  assert.equal(ram.bytes, String(capacity * 2n));
  assert.equal(BigInt(host.bytes), BigInt(ram.bytes) + BigInt(metadata.bytes));
  assert.ok(BigInt(unique.bytes) > 0n);
  for (const pool of summaries) assert.deepEqual(pool.configured, {label, bytes:String(capacity)});
  assert.equal(summaries[0].water.bytes, String(capacity * 90n / 100n));
  assert.equal(summaries[2].water.bytes, String(capacity * 81n / 100n));
  for (const pool of [summaries[0], summaries[2], memoryOnly.summaries[1]]) {
    assert.ok(Number.isSafeInteger(pool.keys) && pool.keys > 0);
    assert.ok(BigInt(pool.blob.bytes) > 0n && BigInt(pool.blob.bytes) <= BigInt(pool.water.bytes));
    assert.match(pool.blob.label, / (TiB|PiB)$/);
  }
  assert.deepEqual(memoryOnly.errors, []);
  assert.equal(memoryOnly.summaries[1].water.bytes, String(capacity * 83n / 100n));
  assert.equal(summaries[1].keys, 0);
  assertLocalFsBreakdown(localFs, summaries[0].keys, summaries[2].keys, capacity);
  assert.match(localFs.disk[3].label, / (TiB|PiB)$/);
  assert.ok(memoryOnly.localFs.incrementHidden && memoryOnly.localFs.capacityHidden);
}
const largeBackendOnly = reference.largeBackendOnly;
assert.deepEqual(largeBackendOnly.errors, []);
assert.ok(largeBackendOnly.summaries[2].keys > largeBackendOnly.summaries[0].keys);
assertLocalFsBreakdown(largeBackendOnly.localFs, largeBackendOnly.summaries[0].keys,
  largeBackendOnly.summaries[2].keys, 1000n * 2n ** 50n);
for (const [i, pool] of ["DRAM", "WCache", "LocalFS"].entries()) {
  for (const entry of reference.invalidCapacities[i]) {
    assert.equal(entry.invalid, "true");
    assert.deepEqual(entry.configured, {label:"—", bytes:""});
    assert.equal(entry.errors.length, 1);
    assert.ok(entry.errors[0].startsWith(pool));
    assert.match(entry.errors[0], /1,000 PiB（1,048,576,000 GiB）.*100T.*100P/);
  }
  assert.deepEqual(reference.aliases[i], ["2", "2", "2", "2048", "2048", "2048", "2097152", "2097152", "2097152"]);
  const fractional = reference.fractional[i];
  const fractionalBytes = 1000n * 2n ** 50n - 2n;
  const ninetyPercent = bytes => bytes * 90n / 100n;
  assert.equal(fractional.value, "1048575999.999999998951424");
  assert.equal(fractional.invalid, i === 1 ? "true" : "false");
  assert.equal(fractional.cap.bytes, i === 1 ? "" : String(fractionalBytes));
  assert.equal(fractional.water.bytes, [String(ninetyPercent(fractionalBytes)), "",
    String(ninetyPercent(ninetyPercent(fractionalBytes)))][i]);
}
assert.match(reference.shared[0],/MmcMemBlob 288 − 144/);
assert.match(reference.shared[1],/MmcMemBlobDesc 96 − 48/);
const grow=await variant("grow-blob","memcache/meta-service",'metaServiceLayout.types["mem-blob"].size += 8;');
const n=reference.normal;
assert.equal(grow.normal.meta-n.meta,16*(n.dramKeys+n.fsKeys));
assert.equal(grow.normal.local,n.local);
assert.match(grow.metaEquation,/576 \+ 2×S \+ H$/);
assert.match(grow.shared[0],/MetaService 192 B/);
assert.match(grow.shared[0],/MmcMemBlob 320 − 160/);
assert.match(grow.memHistory,/973\.09.*323\.08.*972 和 320/);

const add=await variant("add-local","memcache/local-service",`
localServiceLayout.types.tag = {name:"TestTag",size:24,align:8};
localServiceLayout.allocations.push({type:"tag",owners:{dram:1,shared:1,backend:1}});`);
assert.equal(add.normal.local-n.local,32*n.distinct);
assert.equal(add.normal.meta,n.meta);
assert.equal(add.localRows,reference.localRows+1);
assert.match(add.localTable,/TestTag/);
assert.match(add.localEquation,/160 \+ S$/);

const remove=await variant("remove-buckets","memcache/meta-service",`
metaServiceLayout.allocations = metaServiceLayout.allocations.filter(a=>a.type!=="lease-clients");
delete metaServiceLayout.types["lease-clients"];`);
assert.equal(remove.normal.meta-n.meta,-112*n.dramKeys);
assert.equal(remove.hasLease,false);
assert.equal(remove.metaRows,reference.metaRows-1);
assert.match(remove.metaEquation,/448 \+ 2×S \+ H$/);

const embedded=await variant("grow-file-record","ubsio/localfs",
  'localFsLayout.types.FileRecord.members.push({name:"stamp",type:"u64"});');
assert.equal(embedded.normal.ubsio-n.ubsio,16*n.fsKeys);
assert.equal(embedded.normal.meta,n.meta);
assert.match(embedded.fsStructure.sizes[0],/sizeof 128 B/);
assert.match(embedded.fsStructure.sizes[2],/sizeof 48 B/);
assert.equal(embedded.fsStructure.popovers[2].declaration,fileRecord);
assert.equal(embedded.fsStructure.costs[0],"144 + S + H");
assert.equal(embedded.fsFormula,"索引 = (144 + S + H) B/Key");
assert.match(embedded.fsHistory,/317\.285～317\.873.*334 B\/Key/);

const pending=await variant("grow-pending","ubsio/wcache",'wcacheLayout.types.sliceRef.size += 16;');
assert.deepEqual(pending.formulaBoot, tabState(2));
assert.equal(pending.metaLayout.columns, 1);
assert.equal(pending.metaLayout.tabColumns, 2);
assert.equal(pending.fsFile.rowLayout, "grid");
assert.ok(pending.fsFile.fitsPanel);
assert.equal(pending.normal.ubsio,n.ubsio);
assert.ok(reference.memoryOnly.wcKeys>0);
assert.equal(pending.memoryOnly.ubsio-reference.memoryOnly.ubsio,16*reference.memoryOnly.wcKeys);
assert.equal(pending.memoryOnly.host-reference.memoryOnly.host,16*reference.memoryOnly.wcKeys);
for (const v of [grow,add,remove,embedded,pending]) assert.deepEqual(v.normal.kv,n.kv);
console.log("Passed file:// formula tabs, LocalFS breakdowns, three storage pools through 1000 PiB, and five single-component mutations.");
