import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {appendFile, cp, mkdir, mkdtemp, writeFile} from "node:fs/promises";
import {join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {assembleV2} from "../scripts/build-v2.mjs";
import {versions, defaultVersionId} from "../src/metadata/index.mjs";
import {exerciseParallelControls} from "./parallel-controls.mjs";

const [browser, scratch] = process.argv.slice(2);
if (!browser || !scratch) throw new Error("node tests/offline-v2.mjs CHROME_EXECUTABLE SCRATCH_DIRECTORY");
const project = fileURLToPath(new URL("../", import.meta.url));
const latest = versions.find(version => version.id === defaultVersionId);
const releaseId = "1.3.1";
const {ubsioProfile} = latest;
await mkdir(scratch, {recursive:true});
const work = await mkdtemp(join(resolve(scratch), "offline-"));

// This module runs after the real calculator boot in a file:// document.
function exercisePage(testLargeCapacities, parallel) {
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
    fsKeys:count("cap-fs-keys"), dramFullKeys:count("cap-dram-full-keys"), fsFullKeys:count("cap-fs-full-keys"),
    kv:[q("key-value").title, q("sequence-value").title, q("sequence-keys").textContent]
  });
  const visible = element => element.getClientRects().length > 0;
  const overviewStorage = () => ({
    pools:q("host-pools").textContent, ratio:q("metadata-ratio").textContent, total:report("donut-total"),
    services:["meta", "local", "ubsio"].map(name => {
      const arc = q("arc-" + name), fill = q("share-" + name), track = fill.parentElement;
      return {name:track.parentElement.querySelector("dt").textContent, visible:visible(track),
        arcVisible:visible(arc), size:report("total-" + name), percent:q("percent-" + name).textContent,
        length:parseFloat(arc.getAttribute("stroke-dasharray")), offset:Number(arc.getAttribute("stroke-dashoffset")),
        fill:parseFloat(fill.style.width), height:getComputedStyle(track).height};
    }),
    utilization:["dram", "fs"].map(name => {
      const output = q("utilization-" + name), fill = q("utilization-" + name + "-fill");
      return {name:q("utilization-" + name + "-label").textContent, visible:visible(output),
        value:output.value, fill:parseFloat(fill.style.width), height:getComputedStyle(fill.parentElement).height,
        blob:report("cap-" + name + "-blob"), capacity:report("cap-" + name + "-configured")};
    })
  });
  const result = {parallel, normal:budgets(), ubsioIndex:report("total-ubsio"), fsIndex:report("fs-index"),
    overviewStorage:overviewStorage(),
    ubsioShare:parseFloat(q("share-ubsio").style.width), metaEquation:q("equation-meta").textContent,
    localEquation:q("equation-local").textContent,
    shared:["meta","local"].map(service => q("equation-shared-" + service).firstElementChild.title),
    fsFormula:q("fs-index-formula").textContent, fsHistory:q("fs-observation").textContent,
    memHistory:q("mem-observation").textContent,
    metaRows:q("meta-structures").rows.length, localRows:q("local-structures").rows.length,
    hasLease:!!q("structure-lease-holders"), localTable:q("local-structures").textContent};
  if (testLargeCapacities) {
    const selected = fields.model.value;
    const listed = new Set(Array.from(fields.model.options, option => option.value));
    const catalog = JSON.parse(q("catalog").textContent);
    result.hiddenModels = catalog.filter(model => !listed.has(model.name)).map(model => model.name).sort();
    result.emptyPoolResults = [];
    const choose = (field, value) => {
      field.value = value;
      field.dispatchEvent(new Event("change", {bubbles:true}));
    };
    for (const name of listed) {
      choose(fields.model, name);
      for (const path of Array.from(fields.lw.options, option => option.value)) {
        choose(fields.lw, path);
        for (const id of ["sequence-keys", "key-value", "cap-dram-keys", "cap-fs-keys", "budget-total"]) {
          if (!/[1-9]/.test(q(id).textContent)) result.emptyPoolResults.push({name, path, id});
        }
      }
    }
    choose(fields.model, selected);
  }
  const datasetInputs = [...q("dataset-label").parentElement.querySelectorAll("input")];
  result.datasetForm = {
    labels:datasetInputs.map(input => input.labels[0].firstChild.textContent),
    columns:new Set(datasetInputs.map(input => input.getBoundingClientRect().left)).size
  };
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
  const capacityTable = q("capacity").querySelector("table");
  const stageButton = q("group-trigger"), stageDialog = q("group-detail");
  const tableWrap = capacityTable.parentElement;
  const capHead = q("capacity-heading").parentElement, buttonRect = stageButton.getBoundingClientRect();
  const rightAligned = stageButton.parentElement === capHead && capHead.nextElementSibling === tableWrap &&
    buttonRect.left > q("capacity-heading").getBoundingClientRect().right &&
    Math.abs(buttonRect.right - capHead.getBoundingClientRect().right) < 1;
  const stageStyle = getComputedStyle(stageButton);
  const stageCells = () => [...q("groups").rows].map(row => [2, 3].map(i =>
    ({label:row.cells[i].textContent, title:row.cells[i].title})));
  stageButton.click();
  const stagesOpen = stageDialog.matches(":popover-open");
  result.stageGroups = stageCells();
  const autoUnit = q("group-auto"), byteUnit = q("group-bytes");
  const unitState = () => [...q("group-units").querySelectorAll('button[aria-pressed="true"]')].map(b => b.textContent);
  const initialUnit = unitState(), initialBudget = budgets();
  byteUnit.click();
  result.stageBytes = {
    initialUnit, pressed:unitState(), sizes:stageCells(),
    visible:visible(autoUnit) && visible(byteUnit) && stageDialog.matches(":popover-open"),
    fits:stageDialog.scrollWidth <= stageDialog.clientWidth,
    sameBudget:JSON.stringify(initialBudget) === JSON.stringify(budgets())
  };
  byteUnit.click();
  result.stageBytes.reselected = unitState();
  autoUnit.click();
  result.stageBytes.restored = {pressed:unitState(), sizes:stageCells()};
  autoUnit.focus();
  result.stageBytes.arrows = ["ArrowRight", "ArrowLeft"].map(key => {
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", {key, bubbles:true, cancelable:true}));
    return {pressed:unitState(), focus:document.activeElement.id};
  });
  stageDialog.querySelector('[popovertargetaction="hide"]').click();
  result.stageAction = {rightAligned, background:stageStyle.backgroundColor, outline:stageStyle.borderTopWidth,
    opened:stagesOpen, closed:!stageDialog.matches(":popover-open")};
  const dcp = fields.dcp, dcpLabel = dcp.selectedOptions[0].text;
  const intrinsicDcp = dcp.cloneNode();
  intrinsicDcp.removeAttribute("id");
  intrinsicDcp.removeAttribute("name");
  intrinsicDcp.append(new Option(dcpLabel));
  const {font, paddingInlineStart, paddingInlineEnd} = getComputedStyle(dcp);
  Object.assign(intrinsicDcp.style, {position:"absolute", visibility:"hidden", width:"max-content",
    font, paddingInlineStart, paddingInlineEnd});
  dcp.after(intrinsicDcp);
  result.dcp = {label:dcpLabel, width:dcp.offsetWidth, requiredWidth:intrinsicDcp.offsetWidth};
  intrinsicDcp.remove();
  const rowKeyCount = row => Number(row.cells[1].textContent.replaceAll(",", ""));
  result.fullDetailKeys = [rowKeyCount(dramDetail.querySelector('[data-scenario="full"]')),
    rowKeyCount(q("fs-rows").querySelector('[data-fs-scenario="quota"]') ?? q("fs-rows").querySelector('[data-fs-scenario="high"]'))];
  const originalHigh = fields.high.value;
  setCapacity("high", "85");
  result.adjustedDramKeys = [count("dram-high-keys"), count("cap-dram-keys"), count("cap-dram-full-keys")];
  setCapacity("high", originalHigh);
  function setCapacity(name, value, commit = false) {
    const field = fields[name];
    field.value = value;
    field.dispatchEvent(new Event("input", {bubbles:true}));
    if (commit) field.dispatchEvent(new KeyboardEvent("keydown", {key:"Enter", bubbles:true, cancelable:true}));
  }
  if (testLargeCapacities) {
    const landingKeys = () => document.querySelector('[data-fs-scenario="sequence"]').cells[1].textContent;
    const overview = q("overview"), overviewStyle = getComputedStyle(overview);
    const overviewRect = overview.getBoundingClientRect(), controlsRect = q("controls").getBoundingClientRect();
    const kvSummary = q("kv-heading").closest("section"), donut = q("donut-total").closest("figure").querySelector("svg");
    const kvColumns = [...kvSummary.querySelectorAll(".mc-kv-stage")];
    const kvState = () => ({pill:kvSummary.querySelector(".mc-kv-caption").textContent,
      single:report("sequence-value"), total:report("all-sequences-value"),
      allocation:report("sequence-allocation"), totalAllocation:report("all-sequences-allocation")});
    result.capacitySections = [...q("capacity").children].map(el => el.tagName);
    result.overviewLayout = {
      bands:[...overview.children].map(el => [el.className, getComputedStyle(el).borderTopWidth]),
      stretched:overviewStyle.alignSelf === "stretch" && overviewStyle.justifyContent === "space-between" &&
        Math.abs(overviewRect.top - controlsRect.top) < 1 && Math.abs(overviewRect.bottom - controlsRect.bottom) < 1,
      background:overviewStyle.backgroundColor, headings:kvColumns.map(column => column.firstElementChild.textContent),
      equalColumns:kvColumns.every(column => column.offsetWidth === kvColumns[0].offsetWidth),
      hiddenMetrics:["sequence-keys", "key-size", "sequence-allocation-keys", "sequence-allocation", "all-sequences-allocation"]
        .every(id => !visible(q(id))), donut:[donut.namespaceURI, donut.clientWidth, donut.clientHeight]
    };
    result.capacityColumns = [...capacityTable.tHead.rows[0].cells].map(cell => cell.textContent);
    result.capacityMedia = [...capacityTable.querySelectorAll('tbody th[scope="row"]')].map(cell => cell.textContent);
    result.adaptiveGroupSizes = ["1", "128", "8192"].map(value => {
      setCapacity("block", value);
      return stageCells();
    });
    setCapacity("block", fields.block.defaultValue);
    result.defaultSequence = {count:fields.requestCount.value, landingKeys:landingKeys()};
    result.singleSequenceOverview = kvState();
    setCapacity("requestCount", "10");
    result.tenSequences = {budget:budgets(), landingKeys:landingKeys(), overview:kvState()};
    const prefixGroups = 2;
    setCapacity("reuseInterval", String(prefixGroups));
    result.sharedDataset = {landing:landingKeys(), total:kvState().total, single:kvState().single, budget:budgets()};
    setCapacity("prefixPercent", "100");
    result.fullReuse = landingKeys();
    setCapacity("reuseInterval", "0");
    result.invalidInterval = [fields.reuseInterval.getAttribute("aria-invalid"), landingKeys(), kvState().total.label];
    setCapacity("reuseInterval", fields.reuseInterval.defaultValue);
    setCapacity("prefixPercent", "101");
    result.invalidPercent = [fields.prefixPercent.getAttribute("aria-invalid"), landingKeys(), kvState().total.label];
    setCapacity("prefixPercent", "0");
    setCapacity("block", "192");
    const largeCount = Math.floor(Number.MAX_SAFE_INTEGER / count("sequence-keys")) - 17;
    setCapacity("requestCount", String(largeCount));
    result.largeSequenceBatch = {count:largeCount, overview:kvState()};
    setCapacity("requestCount", String(Number.MAX_SAFE_INTEGER));
    result.overflowSequence = {error:q("dataset-error").textContent, overview:kvState()};
    setCapacity("block", fields.block.defaultValue);
    setCapacity("sequence", "16K", true);
    const sameLengthBudget = budgets();
    setCapacity("requestCount", "3");
    result.sequenceBatch = {length:fields.sequence.value,
      singleKeys:count("sequence-keys"), landingKeys:landingKeys(), budget:budgets(), sameLengthBudget};
    result.invalidSequenceCounts = ["", "0", "1.5", "-1"].map(value => {
      setCapacity("requestCount", value);
      return [fields.requestCount.getAttribute("aria-invalid"), q("dataset-error").textContent, landingKeys(), budgets(), kvState().total];
    });
    setCapacity("requestCount", "1");
    setCapacity("sequence", "32768");
    result.restoredLandingKeys = landingKeys();
  }
  function storageState() {
    const capacityMedia = [...capacityTable.querySelectorAll('tbody:not([hidden]) th[scope="row"]')]
      .map(cell => cell.textContent);
    return {wc:fields.wcCapacity.value, fs:fields.fsCapacity.value, fsDisabled:fields.fsCapacity.disabled,
      fsInvalid:fields.fsCapacity.getAttribute("aria-invalid"),
      error:q("storage-error").textContent, capacityMedia,
      overview:overviewStorage(),
      diskHidden:q("localfs").hidden, ubsioHidden:q("total-ubsio").closest("[data-fs-only]").hidden,
      fileRows:q("fs-files").rows.length, detailDiskKeys:count("fs-keys"),
      fileBreakdownHidden:q("fs-files").closest("[data-fs-only]").hidden,
      incrementHidden:q("fs-increments").hidden, capacityBreakdownHidden:q("fs-capacity-breakdown").hidden,
      dramMetadata:bytes("dram-subtotal"), diskMetadata:bytes("disk-subtotal")};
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
    const reportedPools = ["dram", "fs"];
    const fieldsState = () => pools.map(([name]) => fields[name].value);
    const capacityState = () => ({
      summaries:Object.fromEntries(reportedPools.map(id => [id, {
        configured:report("cap-" + id + "-configured"),
        water:report("cap-" + id + "-water"),
        keys:count("cap-" + id + "-keys"),
        fullKeys:count("cap-" + id + "-full-keys"),
        blob:report("cap-" + id + "-blob")
      }])),
      host:report("host-ram"), metadata:report("budget-total"),
      localFs:fsBreakdown(),
      invalid:pools.map(([name]) => fields[name].getAttribute("aria-invalid")),
      errors:["errors", "storage-error", "fs-error"].filter(id => !q(id).hidden).map(id => q(id).textContent)
    });
    const commit = (name, method) => {
      const event = method === "enter" ? new KeyboardEvent("keydown", {key:"Enter", bubbles:true, cancelable:true})
        : new FocusEvent("focusout", {bubbles:true});
      fields[name].dispatchEvent(event);
    };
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
    result.invalidCapacities = pools.map(([name, id], index) => ["1001P", "1000.000000000000000001P"].map(value => {
      setCapacity(name, value, true);
      const invalid = capacityState();
      setCapacity(name, "1000P");
      return {invalid:invalid.invalid[index], configured:invalid.summaries[id]?.configured ?? null, errors:invalid.errors};
    }));
    const fractional = "999.999999999999999P";
    result.fractional = pools.map(([name, id], index) => {
      setCapacity(name, fractional, true);
      const state = capacityState();
      const observed = {value:fields[name].value, invalid:state.invalid[index], summary:state.summaries[id] ?? null};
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
  // Exercise real controls after the existing scenarios have captured their results.
  const trigger = q("version-trigger"), panel = q("version-popover");
  const buttons = [...panel.querySelectorAll("button")];
  const isOpen = () => !panel.hidden && trigger.getAttribute("aria-expanded") === "true";
  const isClosed = () => panel.hidden && trigger.getAttribute("aria-expanded") === "false";
  const boot = trigger.dataset.version;
  const modelChange = (name, value) => {
    fields[name].value = value;
    fields[name].dispatchEvent(new Event("change", {bubbles:true}));
  };
  if (testLargeCapacities) {
    const stageCounts=()=>Array.from(q("groups").rows,row=>Number(row.dataset.sequenceKeys));
    const sliding=()=>stageCounts().at(-1);
    modelChange("model","DeepSeek-V4-Flash");
    modelChange("sequence","32768");
    modelChange("requestCount","2");
    modelChange("reuseInterval","1");
    modelChange("prefixPercent","50");
    const swa=result.swa={mtp:stageCounts(), single:bytes("sequence-value"),batch:bytes("all-sequences-value"),
      rule:q("swa-description").textContent, error:q("errors").hidden ? "" : q("errors").textContent};
    modelChange("sequence","8192");
    swa.short=[count("sequence-keys"),bytes("sequence-value"),count("cap-dram-keys"),count("cap-fs-keys"),q("errors").hidden];
    fields.speculative.click();
    modelChange("sequence","131072");
    swa.sparse=stageCounts()[2];
    modelChange("retention","none");
    swa.dense=stageCounts()[2];
    modelChange("retention","interval");
    modelChange("interval","2048");
    swa.invalid=q("errors").textContent;
    modelChange("interval","65536");
    swa.periodic=stageCounts()[2];
    stageButton.click();
    byteUnit.click();
    swa.byteCells=stageCells()[2].map(cell=>cell.label);
    autoUnit.click();
    stageDialog.querySelector('[popovertargetaction="hide"]').click();
    modelChange("model","DeepSeek-V4.1-Flash");
    modelChange("sequence","32768");
    swa.bounded=[count("sequence-keys"),sliding(),fields.retention.disabled,q("key-sample-group").options.length];
    modelChange("boundedReplay","off");
    swa.unbounded=[count("sequence-keys"),sliding(),fields.retention.disabled];
    modelChange("model","MiniMax-M3.1-Flash");
    swa.draftOff=q("swa-options").hidden;
    fields.speculative.click();
    modelChange("block","1024");
    modelChange("sequence","16384");
    swa.mini=stageCounts();
    swa.dedupBudget=budgets();
    modelChange("prefixPercent","0");
    swa.independentBudget=budgets();
    modelChange("prefixPercent","50");
    modelChange("retention","none");
    modelChange("prefill","2048");
    swa.prefill=[sliding(),fields.prefill.disabled];
    modelChange("model","Kimi-K3.1-Pro");
    const state=result.state={};
    const topology=()=>["tp","pp","pcp","dcp","lw","draftTokens","maxNumBatchedTokens"].map(n=>Number(fields[n].value));
    state.k31A=topology();
    modelChange("pcp","8");
    modelChange("dcp","8");
    modelChange("block","1536");
    modelChange("dtype","fp8");
    modelChange("idx","fp8");
    modelChange("maxNumBatchedTokens","24576");
    state.k31B=topology();
    modelChange("lw","0");
    modelChange("pcp","1");
    modelChange("dcp","1");
    modelChange("pp","1");
    modelChange("dtype","bf16");
    modelChange("idx","bf16");
    modelChange("tp","8");
    modelChange("sequence","32768");
    modelChange("block","1024");
    modelChange("maxNumBatchedTokens","8192");
    swa.kimi=stageCounts();
    modelChange("lw","1");
    swa.gva=stageCounts();
    modelChange("model","GLM-5.3-Flash");
    state.a3=[topology(),stageCounts(),Array.from(fields.idx.options,o=>o.value),fields.ssm.value];
    state.headers=Array.from(stageDialog.querySelectorAll("thead th"),cell=>cell.textContent);
    state.compact=!stageDialog.querySelector("details, #mc-state-summary, #mc-state-description") &&
      ["state-summary","state-positions","state-description"].every(id=>q("formula-core").contains(q(id)));
    state.highKeys=Array.from(q("groups").rows,row=>Number(row.cells[4].textContent.replaceAll(",","")))
      .reduce((sum,n)=>sum+n,0)===count("cap-dram-keys");
    modelChange("retention","none");
    state.dense=[count("sequence-keys"),bytes("sequence-allocation")];
    modelChange("retention","0");
    modelChange("pcp","8");
    modelChange("dtype","fp8");
    modelChange("idx","fp8");
    modelChange("ssm","4");
    modelChange("lw","1");
    modelChange("draftTokens","5");
    modelChange("maxNumBatchedTokens","32768");
    state.a5=[topology(),stageCounts(),fields.idx.value,fields.dtype.value,q("recovery").textContent];
    modelChange("lw","0");
    modelChange("pcp","1");
    modelChange("tp","8");
    modelChange("dtype","bf16");
    modelChange("idx","bf16");
    modelChange("draftTokens","3");
    modelChange("retention","none");
    modelChange("maxNumBatchedTokens","8192");
    state.tp8=[count("sequence-keys"),bytes("sequence-allocation"),q("groups").rows[0].cells[0].textContent];
    const before=budgets();
    setCapacity("maxNumBatchedTokens","16K",true);
    state.batch=[fields.maxNumBatchedTokens.value,count("sequence-keys"),bytes("sequence-allocation"),budgets().metadata!==before.metadata];
    setCapacity("maxNumBatchedTokens","8K",true);
    modelChange("sequence","25602");
    modelChange("prefixPercent","25");
    state.counter=[bytes("all-sequences-allocation"),q("dataset-totals").textContent,
      document.querySelector('[data-fs-scenario="sequence"]').cells[1].textContent,q("state-summary").textContent];
    const mixed=budgets();
    modelChange("prefixPercent","0");
    const cold=budgets();
    state.mix=["dramKeys","fsKeys","metadata"].map(k=>cold[k]!==mixed[k]);
    modelChange("idx","int8");
    state.indexInt=stageCells()[0][0].title;
    modelChange("idx","fp8");
    state.indexFp=stageCells()[0][0].title;
    modelChange("draftTokens","5");
    state.k5=stageCells()[1][0].title;
    fields.speculative.click();
    state.noDraft=[stageCells()[1][0].title,fields.draftTokens.hidden];
    modelChange("maxNumBatchedTokens","0");
    state.invalid=!q("errors").hidden;
    modelChange("model","Qwen3.8-Flash-Next");
    state.qsa=Array.from(q("groups").rows,r=>r.cells[0].textContent);
    modelChange("prefixPercent","50");
    modelChange("sequence","32768");
    state.ple=q("state-positions").textContent;
    modelChange("requestCount","1");
    modelChange("reuseInterval","10");
    modelChange("model", "Kimi-K3");
    modelChange("pp","1");
    fields.speculative.click();
    modelChange("tp", "8");
    setCapacity("block", "1024");
    stageButton.click();
    byteUnit.click();
    const groupSizes = () => stageCells().map(([value]) => value.label);
    const groupTitles = () => Array.from(q("groups").rows, row => row.cells[0].textContent);
    const sample = q("key-sample-group");
    const titles = groupTitles(), fp32 = groupSizes();
    sample.selectedIndex = 1;
    sample.dispatchEvent(new Event("change", {bubbles:true}));
    const example = q("value-formula").textContent;
    modelChange("ssm", "2");
    result.kimi = {titles, fp32, example, bf16:groupSizes(), stateTitles:groupTitles(),
      block:q("group-context").textContent, groupOptions:Array.from(sample.options, option=>option.text)};
    autoUnit.click();
    stageDialog.querySelector('[popovertargetaction="hide"]').click();
  }
  modelChange("model", "GLM-5.1");
  modelChange("tp", "4");
  modelChange("pp", "2");
  if (testLargeCapacities) {
    stageButton.click();
    byteUnit.click();
    setCapacity("block", "1");
    result.stageBytesAfterResize = stageCells();
    autoUnit.click();
    stageDialog.querySelector('[popovertargetaction="hide"]').click();
  }
  for (const [name, value] of Object.entries({dram:"112", wcCapacity:"48", fsCapacity:"120", low:"66",
    high:"88", block:"256", sequence:"16K", requestCount:"7", reuseInterval:"3", prefixPercent:"48"})) {
    setCapacity(name, value);
  }
  function snapshot() {
    return {
      id:trigger.dataset.version, label:q("version-current").textContent,
      pressed:buttons.filter(b => b.getAttribute("aria-pressed") === "true").map(b => b.dataset.version),
      form:[...fields].filter(el => el.name).map(el => [el.name, el.value, el.checked, el.disabled]),
      budget:budgets(), equation:q("equation-meta").textContent,
      metaTypes:[...q("meta-structures").rows].map(row => row.querySelector("code").textContent),
      localTypes:[...q("local-structures").rows].map(row => row.querySelector("code").textContent),
      logicalHeading:q("fs-logical-heading").textContent,
      fsFormula:q("fs-index-formula").textContent, fsQuota:q("fs-quota-formula").textContent,
      fsCapacityLabel:q("fs-capacity-label").textContent, configLink:q("fs-config-source").getAttribute("href"),
      footerHeading:q("fs-footer-heading").textContent,
      blobSize:q("structure-mem-blob").closest("th").querySelector(".mc-basis-fields").textContent,
      donut:bytes("donut-total"), metaArc:q("arc-meta").getAttribute("stroke-dasharray"),
      memHistory:q("mem-observation").textContent, fsHistory:q("fs-observation").textContent
    };
  }
  const before = snapshot(), initialClosed = isClosed();
  trigger.click();
  const opened = isOpen(), above = panel.getBoundingClientRect().bottom <= trigger.getBoundingClientRect().top;
  trigger.click();
  const toggleClosed = isClosed();
  trigger.click();
  buttons[0].focus();
  buttons[0].dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true, cancelable:true}));
  const escapeClosed = isClosed() && document.activeElement === trigger;
  trigger.click();
  q("capacity-heading").click();
  const outsideClosed = isClosed();
  trigger.click();
  buttons.find(button => button.dataset.version !== boot).click();
  const other = snapshot(), selectedClosed = isClosed() && document.activeElement === trigger;
  trigger.click();
  buttons.find(button => button.dataset.version === boot).click();
  const style = getComputedStyle(q("version-switcher"));
  result.switcher = {before, other, restored:snapshot(), initialClosed, opened, above, toggleClosed,
    escapeClosed, outsideClosed, selectedClosed, finalClosed:isClosed(), options:buttons.map(b => b.textContent),
    inset:[style.right, style.bottom], position:style.position, padding:parseFloat(getComputedStyle(q("app")).paddingBottom)};
  const record = document.createElement("pre");
  record.id = "v2-budget-test-result";
  record.textContent = JSON.stringify(result);
  document.body.append(record);
}

// Exercise a real document reload. The test keeps its own DOM snapshot
// outside of the calculator's history entry for an independent comparison.
async function exerciseReload() {
  const q=id=>document.getElementById("mc-"+id);
  const fields=q("form").elements;
  const snapshot=()=>({
    version:q("version-trigger").dataset.version,
    values:Object.fromEntries([...fields].filter(el=>el.name).map(el=>
      [el.name,el.type==="checkbox" ? el.checked : el.value])),
    disabled:[...fields].filter(el=>el.disabled).map(el=>el.name),
    keys:q("sequence-keys").textContent,
    bytes:["sequence-allocation","all-sequences-allocation","budget-total","host-ram"].map(id=>q(id).title),
    valid:["errors","storage-error","dataset-error"].every(id=>q(id).hidden)
  });
  const key="test-before-refresh";
  if (performance.getEntriesByType("navigation")[0].type==="reload") {
    const record=document.createElement("pre");
    record.id="v2-budget-test-result";
    record.textContent=JSON.stringify({before:JSON.parse(sessionStorage.getItem(key)),after:snapshot()});
    document.body.append(record);
    return;
  }
  const change=(name,value)=>{
    fields[name].value=value;
    fields[name].dispatchEvent(new Event("change",{bubbles:true}));
  };
  change("model","GLM-5.3-Flash");
  for (const [name,value] of Object.entries({
    dram:"256",low:"65",high:"85",wcCapacity:"80",fsCapacity:"1024",pcp:"1",tp:"8",pp:"2",
    dtype:"bf16",idx:"int8",ssm:"4",block:"256",sequence:"16384",requestCount:"11",
    reuseInterval:"3",prefixPercent:"75",retention:"none",prefixMatchUnit:"64",fork:"shared"
  })) change(name,value);
  fields.speculative.click();
  q("version-trigger").click();
  document.querySelector('.mc-version-option[data-version="1.3.1"]').click();
  fields.maxNumBatchedTokens.value="8192";
  fields.maxNumBatchedTokens.dispatchEvent(new Event("input",{bubbles:true}));
  sessionStorage.setItem(key,JSON.stringify(snapshot()));
  await Promise.resolve();
  location.reload();
}

async function variant(name, module, edit, version = defaultVersionId, query = "") {
  const root = join(work,name);
  await cp(join(project,"src"),join(root,"src"),{recursive:true});
  await cp(join(project,"licenses"),join(root,"licenses"),{recursive:true});
  if (edit) await appendFile(join(root,"src/metadata/versions",version,module+".mjs"),"\n"+edit+"\n");
  const html = await assembleV2(root);
  const parallel = ["reference","release"].includes(name) ? "(" + exerciseParallelControls.toString() + ")()" : "null";
  const scenario = name === "refresh" ? "await (" + exerciseReload.toString() + ")()" :
    "(" + exercisePage.toString() + ")(" + (name === "reference") + "," + parallel + ")";
  const run = "<script type=\"module\">" + scenario + ";</script>";
  const file = join(root,"calculator.html");
  await writeFile(file,html.replace("</body>",()=>run+"\n</body>"));
  const initialHash = name === "grow-pending" ? "#mc-fs-observation" : "";
  const windowSize = initialHash ? "500,900" : name === "grow-blob" ? "768,900" : "1280,900";
  const child = spawnSync(browser, ["--headless", "--disable-gpu", "--disable-background-networking",
    "--disable-component-update", "--no-first-run", "--no-default-browser-check", "--enable-logging=stderr",
    "--window-size=" + windowSize, "--user-data-dir=" + join(work,"browser-profile"), "--dump-dom", pathToFileURL(file).href + query + initialHash],
    {encoding:"utf8",maxBuffer:8*1024*1024,timeout:45000,windowsHide:true});
  if (child.error) throw child.error;
  assert.equal(child.status,0,child.stderr);
  const match=child.stdout.match(/<pre id="v2-budget-test-result">([^<]*)<\/pre>/);
  assert.ok(match,"Calculator failed to finish in offline Chrome: "+name+"\n"+child.stderr);
  return JSON.parse(match[1].replaceAll("&lt;","<").replaceAll("&gt;",">").replaceAll("&amp;","&"));
}

const refresh=await variant("refresh");
assert.ok(refresh.before.valid && refresh.before.bytes.every(value=>value.includes(" B")));
assert.equal(refresh.before.values.model,"GLM-5.3-Flash");
assert.equal(refresh.before.values.speculative,false);
assert.equal(refresh.before.values.fork,"shared");
assert.equal(refresh.before.version,releaseId);
assert.deepEqual(refresh.after,refresh.before);
console.log("Verified reload restores model, controls, version, keys and budgets.");

const reference=await variant("reference");
assert.equal(reference.switcher.before.label, latest.label);
assert.ok(reference.switcher.before.metaTypes.includes("MmcLeaseHolders"));
assert.ok(reference.switcher.before.metaTypes.includes("ValueLruItem"));
assert.ok(reference.switcher.before.metaTypes.includes("IntrusiveLink"));
assert.ok(!reference.switcher.other.metaTypes.includes("IntrusiveLink"));
assert.match(reference.metaEquation,/448 \+ S \+ H$/);
assert.match(reference.memHistory,/637\.16 B\/Key.*652 和 336 B\/Key/);
assert.ok(reference.switcher.before.metaTypes.includes("ReadWaitState"));
assert.ok(reference.switcher.before.localTypes.includes("LocalBlobBackup"));
assert.ok(!reference.switcher.other.metaTypes.includes("MmcLeaseHolders"));
assert.ok(!reference.switcher.other.localTypes.includes("LocalBlobBackup"));
assert.equal(reference.switcher.before.fsCapacityLabel,"LocalFS 可用容量");
assert.equal(reference.switcher.other.fsCapacityLabel,"LocalFS 总容量");
assert.ok(reference.switcher.before.configLink.includes(ubsioProfile.revision));
assert.equal(reference.switcher.other.configLink,null);
assert.match(reference.switcher.before.logicalHeading, /512 B/);
assert.doesNotMatch(reference.switcher.other.logicalHeading, /512 B/);
assert.deepEqual(reference.hiddenModels, ["Qwen3.5-27B", "Qwen3.5-397B-A17B", "Qwen3.6-27B", "Qwen3.6-35B-A3B"]);
assert.deepEqual(reference.emptyPoolResults, []);
const swa=reference.swa;
assert.equal(swa.error,"");
assert.deepEqual(swa.mtp,[32,1,1,1,1,4]);
assert.equal(swa.single,119857152);
assert.equal(swa.batch,33*3101952+2*(2621440+2*2883584+1720320)+5*2621440);
assert.match(swa.rule,/16,384 token.*哈希前瞻 1/);
assert.deepEqual(swa.short,[0,0,0,0,true]);
assert.deepEqual([swa.sparse,swa.dense,swa.periodic],[2,8,3]);
assert.match(swa.invalid,/16384/);
assert.deepEqual(swa.byteCells,["2,883,584 B","2,883,584 B"]);
assert.deepEqual(swa.bounded,[256,0,true,1]);
assert.deepEqual(swa.unbounded,[278,2,false]);
assert.equal(swa.draftOff,true);
assert.deepEqual(swa.mini,[32,64,16]);
assert.notEqual(swa.dedupBudget.dramKeys,swa.independentBudget.dramKeys);
assert.notEqual(swa.dedupBudget.fsKeys,swa.independentBudget.fsKeys);
assert.notEqual(swa.dedupBudget.metadata,swa.independentBudget.metadata);
assert.deepEqual(swa.prefill,[64,false]);
assert.deepEqual(swa.kimi,[33,16,16,16,16]);
assert.deepEqual(swa.gva,[32,32,32,32,16]);
const state=reference.state;
assert.deepEqual(state.headers,["分组","块跨度","KV Value / Key","池分配 / Key","高水位 Key"]);
assert.ok(state.compact && state.highKeys);
assert.deepEqual(state.k31A,[1,4,16,16,1,3,8192]);
assert.deepEqual(state.k31B,[1,4,8,8,1,3,24576]);
assert.deepEqual(state.a3,[[1,1,16,1,0,3,16384],[85,16,16,16],["bf16","int8","fp8"],"2"]);
assert.deepEqual(state.dense,[229,454.0078125*1024**2]);
assert.deepEqual(state.a5,[[1,1,8,1,1,5,32768],[28,8,8,8],"fp8","fp8","ReplaySSM · 持久状态同形"]);
assert.deepEqual(state.tp8,[171,1134.21875*1024**2,"PP0 · 组0 MLA + KPool Indexer + MTP · 1 层"]);
assert.deepEqual(state.batch,["16384",123,843.09375*1024**2,true]);
assert.equal(state.counter[0],1730.28125*1024**2);
assert.match(state.counter[1],/263 个物理 Key/);
assert.equal(state.counter[2],"263");
assert.match(state.counter[3],/可共享 0 份.*192 个 KDA Key/);
assert.deepEqual(state.mix,[true,true,true]);
assert.notEqual(state.indexInt,state.indexFp);
assert.notEqual(state.k5,state.noDraft[0]);
assert.ok(state.noDraft[1]&&state.invalid);
assert.ok(state.qsa.some(s=>s.includes("PLE 卷积状态")));
assert.ok(state.qsa.some(s=>s.includes("QSA（GQA + Indexer）")));
assert.match(state.ple,/PLE 卷积状态入池位置 32,256 · 每份 2 Key · 480 KiB · 去重后 4 Key/);
assert.deepEqual(reference.datasetForm,{labels:["序列长度","复用间隔","前缀复用率","请求总数"], columns:4});
assert.deepEqual(reference.parallel.failures,[]);
const kimiTitles = ["PP0 · 组0 MLA", "PP0 · 组1 KDA · 23 层", "PP0 · 组2 KDA · 23 层", "PP0 · 组3 KDA · 23 层"];
assert.deepEqual(reference.kimi.titles,kimiTitles);
assert.deepEqual(reference.kimi.stateTitles,kimiTitles);
assert.deepEqual(reference.kimi.groupOptions,kimiTitles);
assert.ok(reference.kimi.example.includes(kimiTitles[1]));
assert.match(reference.kimi.block,/TP 8 · PP 1 · PCP 1 · DCP 1 · 1,024 token/);
assert.deepEqual(reference.kimi.fp32,["28,311,552 B","18,723,840 B","18,723,840 B","18,723,840 B"]);
assert.deepEqual(reference.kimi.bf16,["28,311,552 B","9,679,872 B","9,679,872 B","9,679,872 B"]);
console.log("Verified parallel controls for " + reference.parallel.models + " models with " + reference.parallel.selections + " selections.");
assert.deepEqual(reference.ubsioIndex,{label:"1.747 MiB", bytes:"1831362"});
assert.deepEqual(reference.ubsioIndex,reference.fsIndex);
assert.equal(reference.normal.fsKeys,5759);
assert.equal(reference.normal.metadata,8387446);
assert.equal(reference.normal.host,122414955382);
assert.equal(reference.normal.metadata,reference.normal.meta + reference.normal.local + reference.normal.ubsio);
assert.ok(Math.abs(reference.ubsioShare - 100 * reference.normal.ubsio / reference.normal.metadata) < 0.0001);
assert.deepEqual(reference.capacitySections,["DIV", "DIV"]);
assert.deepEqual(reference.overviewLayout, {
  bands:[["mc-console-totals", "0px"], ["mc-kv-summary", "1px"], ["mc-service-split", "1px"], ["mc-utilization", "1px"]],
  stretched:true, background:"rgb(255, 255, 255)", headings:["单 Key", "单序列", "总序列"],
  equalColumns:true, donut:["http://www.w3.org/2000/svg", 108, 108], hiddenMetrics:true
});
assert.deepEqual(reference.capacityColumns,["存储层", "介质", "配置容量", "淘汰高水位", "高水位物理 Key", "池满物理 Key", "高水位 KV Blob"]);
assert.deepEqual(reference.capacityMedia,["DRAM", "LocalFS"]);
assert.deepEqual(reference.stageAction,{rightAligned:true, background:"rgb(237, 244, 249)", outline:"1px", opened:true, closed:true});
function assertDcp({label, width, requiredWidth}) {
  assert.equal(label,"1（关闭）");
  assert.ok(width >= requiredWidth, `DCP select is ${width}px wide and needs ${requiredWidth}px`);
}
assertDcp(reference.dcp);
const groupSizes = [["128 KiB", "131,072 B"], ["16 MiB", "16,777,216 B"], ["1 GiB", "1,073,741,824 B"]];
assert.deepEqual(reference.adaptiveGroupSizes, groupSizes.map(([label, title]) => [[{label, title}, {label, title}]]));
assert.deepEqual(reference.stageGroups, reference.adaptiveGroupSizes[1]);
const exactSize = {label:"16,777,216 B", title:"16,777,216 B"};
assert.deepEqual(reference.stageBytes, {
  initialUnit:["自动"], pressed:["字节"], sizes:[[exactSize, exactSize]], visible:true, fits:true, sameBudget:true,
  reselected:["字节"], restored:{pressed:["自动"], sizes:reference.stageGroups},
  arrows:[{pressed:["字节"], focus:"mc-group-bytes"}, {pressed:["自动"], focus:"mc-group-auto"}]
});
assert.equal(reference.stageBytesAfterResize.length, 2);
assert.ok(reference.stageBytesAfterResize.some(([value, allocation]) => value.label !== allocation.label));
for (const cell of reference.stageBytesAfterResize.flat()) {
  assert.match(cell.label, /^[\d,]+ B$/);
  assert.equal(cell.label, cell.title);
}
assert.deepEqual(reference.fullDetailKeys,[4096,6396]);
assert.deepEqual([reference.normal.dramFullKeys,reference.normal.fsFullKeys],reference.fullDetailKeys);
assert.deepEqual(reference.defaultSequence,{count:"1", landingKeys:"512"});
const single = reference.singleSequenceOverview;
const ten = reference.tenSequences;
assert.equal(single.pill,"单序列 512 Key · 1 条请求");
assert.deepEqual(single.total,single.single);
assert.deepEqual(single.totalAllocation,single.allocation);
assert.deepEqual(ten.budget,reference.normal);
assert.equal(ten.landingKeys,"5,120");
assert.deepEqual(reference.sharedDataset,{landing:"3,072",total:{label:"48 GiB", bytes:String(48n * 2n ** 30n)},
  single:single.single, budget:reference.normal});
assert.equal(reference.fullReuse,"1,024");
assert.deepEqual(reference.invalidInterval,["true","—","—"]);
assert.deepEqual(reference.invalidPercent,["true","—","—"]);
assert.equal(ten.overview.pill,"单序列 512 Key · 10 条请求");
assert.deepEqual(ten.overview.single,single.single);
assert.deepEqual(ten.overview.allocation,single.allocation);
assert.deepEqual(ten.overview.total,{label:"80 GiB", bytes:String(BigInt(single.single.bytes) * 10n)});
assert.deepEqual(ten.overview.totalAllocation,{label:"80 GiB", bytes:String(BigInt(single.allocation.bytes) * 10n)});
const largeBatch = reference.largeSequenceBatch;
for (const [single, total] of [["single", "total"], ["allocation", "totalAllocation"]]) {
  const exact = BigInt(largeBatch.overview[single].bytes) * BigInt(largeBatch.count);
  assert.ok(exact > BigInt(Number.MAX_SAFE_INTEGER));
  assert.equal(largeBatch.overview[total].bytes,String(exact));
  assert.match(largeBatch.overview[total].label,/ PiB$/);
  assert.deepEqual(reference.overflowSequence.overview[total],{label:"—", bytes:""});
}
assert.match(reference.overflowSequence.error,/Key 总数超出精确计算范围/);
const {budget: batchBudget, sameLengthBudget, ...sequenceBatch} = reference.sequenceBatch;
assert.deepEqual(sequenceBatch,{length:"16384", singleKeys:256, landingKeys:"768"});
assert.deepEqual(batchBudget,sameLengthBudget);
for (const state of reference.invalidSequenceCounts) {
  assert.deepEqual(state,["true","请求总数须为大于 0 的安全整数。","—",sameLengthBudget,{label:"—",bytes:""}]);
}
assert.equal(reference.restoredLandingKeys,"512");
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
assert.equal(reference.fsStructure.commitUrl, ubsioProfile.source + "/commit/" + ubsioProfile.revision);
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
assert.match(fileRecord,/FileRecord\(\) = default;[\s\S]*std::string leaf;\s*uint32_t valueSize\{0\};\s*uint16_t extraBytes\{0\};/);
assert.match(evictionNode,/^struct FileEvictionNode \{[\s\S]*FileEvictionNode \*previous\{ nullptr \};/);
assert.deepEqual(reference.fsStructure.popovers.map(({source})=>new URL(source).hash),["#L66","#L59","#L29","#L49"]);
assert.deepEqual(reference.fsFile.headers, ["KV Blob（V）","文件尾（L + 11 B）","逻辑文件（512 B 对齐）","磁盘块占用（4 KiB 对齐）"]);
assert.equal(reference.fsFile.rowLayout, "table-row");
assert.ok(reference.fsFile.fitsPanel);
assert.equal(reference.fsFile.rows.length, 1);
const singleFile = reference.fsFile.rows[0];
assert.equal(singleFile.length, 4);
assert.ok(singleFile.every((cell, i) => cell.type === "TD" && cell.align === "left" && cell.mobileLabel === reference.fsFile.headers[i]));
const [blob, footer, logicalFile, fileBlocks] = singleFile.map(cell => BigInt(cell.bytes));
assert.equal(footer, 167n);
const writeAlignment = 512n;
assert.equal(logicalFile, (blob + footer + writeAlignment - 1n) / writeAlignment * writeAlignment);
assert.equal(fileBlocks, (logicalFile + 4095n) / 4096n * 4096n);
assert.match(reference.fsFile.fileFormula, /文件尾 = \(L \+ 11\) B.*逻辑文件 = align512\(V \+ 文件尾\).*align4096/);
assert.match(reference.fsFile.quotaFormula, /自动配额 = 启动时可用容量.*配额 × 90%.*小于可用容量的 99%/);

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
    [[160n,48n,318n].map(rate => rate * common), [652n,384n,318n].map(rate => rate * backendOnly)]);
  assert.ok(groups.flat().every(({label}) => / Key × .*\/Key = [\d,.]+ (?:[KMGTP]iB|B)$/.test(label)));
  assert.deepEqual(totals.slice(0,3).map(({bytes}) => BigInt(bytes)),
    groups[0].map((cell, i) => BigInt(cell.bytes) + BigInt(groups[1][i].bytes)));
  assert.deepEqual(totals[3], subtotal);
  assert.equal(BigInt(subtotal.bytes), totals.slice(0,3).reduce((sum, cell) => sum + BigInt(cell.bytes), 0n));
  assert.deepEqual(totals[2], slotIndex);
  assert.equal(slotIndex.bytes, highRow[3].bytes);

  assert.equal(breakdown.diskLimit.bytes, String(diskLimit));
  assert.equal(logicalLimit.bytes, String(diskLimit * 90n / 100n));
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
  meta:652, local:336, keyLength:"156 B", highKeys:reference.normal.dramKeys,
  diskKeys:reference.normal.fsKeys, diskIndex:"318 B/Key", dramColumns:[5,5,5,5],
  stageOpeners:["mc-group-trigger"]
});
assert.equal(reference.adjustedDramKeys[0],reference.adjustedDramKeys[1]);
assert.ok(reference.adjustedDramKeys[0]<reference.normal.dramKeys);
assert.equal(reference.adjustedDramKeys[2],reference.normal.dramFullKeys);
function assertOverviewStorage(overview, budget, pools, hasLocalFs) {
  assert.equal(overview.pools,pools);
  const budgetFormat = new Intl.NumberFormat("zh-CN", {style:"percent", maximumFractionDigits:3});
  const shareFormat = new Intl.NumberFormat("zh-CN", {style:"percent", minimumFractionDigits:1, maximumFractionDigits:1});
  assert.equal(overview.ratio,"占总内存 " + budgetFormat.format(budget.metadata / budget.host));
  assert.equal(overview.total.bytes,String(budget.metadata));
  assert.deepEqual(overview.services.map(service => service.name),["MetaService", "LocalService", "UBSIO"]);
  const pathLength = 100, segmentGap = 1.2, tolerance = 0.0001;
  const gap = [budget.meta, budget.local, budget.ubsio].filter(bytes => bytes > 0).length > 1 ? segmentGap : 0;
  let offset = 0;
  for (const [index, name] of ["meta", "local", "ubsio"].entries()) {
    const service = overview.services[index];
    const shown = index < 2 || hasLocalFs;
    const ratio = budget[name] / budget.metadata;
    assert.equal(service.visible,shown);
    assert.equal(service.arcVisible,shown);
    assert.equal(service.size.bytes,shown ? String(budget[name]) : "");
    assert.equal(service.percent,shown ? shareFormat.format(ratio) : "—");
    if (shown) assert.equal(service.height,"3px");
    const length = ratio * pathLength;
    const trim = Math.min(gap, length / 2);
    assert.ok(Math.abs(service.length - (length - trim)) < tolerance);
    assert.ok(Math.abs(service.fill - length) < tolerance);
    assert.ok(Math.abs(service.offset + offset + trim / 2) < tolerance);
    offset += length;
  }
  assert.ok(Math.abs(offset - pathLength) < tolerance);
  assert.deepEqual(overview.utilization.map(pool => pool.name),["DRAM 池", "LocalFS"]);
  for (const [index, pool] of overview.utilization.entries()) {
    const shown = index === 0 || hasLocalFs;
    assert.equal(pool.visible,shown);
    if (shown) {
      const percent = Number(pool.blob.bytes) / Number(pool.capacity.bytes) * 100;
      assert.ok(percent > 0 && percent <= 100);
      assert.equal(pool.value,`${pool.blob.label} / ${pool.capacity.label} (${Math.round(percent)}%)`);
      assert.equal(pool.height,"6px");
      assert.ok(Math.abs(pool.fill - percent) < 0.0001);
    } else {
      assert.equal(pool.fill,0);
    }
  }
}
assertOverviewStorage(reference.overviewStorage,reference.normal,"DRAM 64 GiB + WCache 50 GiB",true);
assert.equal(reference.incompleteWCache.fs,"100");
assert.ok(reference.incompleteWCache.fsDisabled);
assert.match(reference.incompleteWCache.error,/WCache 池容量/);
assert.deepEqual(reference.recovered,reference.normal);
const off=reference.off;
assert.equal(off.state.wc,"0");
assert.equal(off.state.fs,"0");
assert.equal(off.state.fsInvalid,null);
assert.equal(off.state.error,"");
assert.ok(off.state.fsDisabled && off.state.diskHidden && off.state.ubsioHidden);
assert.deepEqual(off.state.capacityMedia,["DRAM"]);
assert.equal(off.state.detailDiskKeys,null);
assert.ok(off.state.fileBreakdownHidden);
assert.ok(off.state.incrementHidden && off.state.capacityBreakdownHidden);
assert.equal(off.state.fileRows,0);
assert.equal(off.state.diskMetadata,0);
assert.equal(off.budget.ubsio,0);
assert.equal(off.budget.metadata,off.state.dramMetadata);
assert.equal(off.budget.metadata,off.budget.meta+off.budget.local);
assert.equal(off.budget.host,64*2**30+off.budget.metadata);
assert.equal(off.budget.fsKeys,null);
assert.equal(off.budget.fsFullKeys,null);
assertOverviewStorage(off.state.overview,off.budget,"DRAM 64 GiB",false);
assert.deepEqual(reference.attemptedLocalFs,off);
assert.equal(reference.memoryState.fs,"0");
assert.ok(!reference.memoryState.fsDisabled && reference.memoryState.diskHidden);
assert.deepEqual(reference.memoryState.capacityMedia,["DRAM"]);
assert.equal(reference.memoryOnly.fsKeys,null);
assert.ok(reference.memoryOnly.meta>off.budget.meta);
assert.ok(reference.memoryState.ubsioHidden);
assert.equal(reference.memoryOnly.ubsio,0);
assert.equal(reference.memoryOnly.host,65*2**30+reference.memoryOnly.metadata);
assertOverviewStorage(reference.memoryState.overview,reference.memoryOnly,"DRAM 64 GiB + WCache 1 GiB",false);
assert.equal(reference.reenabled.state.fs,"128");
assert.deepEqual(reference.reenabled.state.capacityMedia,["DRAM", "LocalFS"]);
assert.ok(!reference.reenabled.state.diskHidden && reference.reenabled.budget.fsKeys>0);
assert.ok(!reference.reenabled.state.ubsioHidden);
assert.ok(!reference.reenabled.state.fileBreakdownHidden);
assert.ok(!reference.reenabled.state.incrementHidden && !reference.reenabled.state.capacityBreakdownHidden);
assert.equal(reference.reenabled.state.detailDiskKeys,reference.reenabled.budget.fsKeys);
assertOverviewStorage(reference.reenabled.state.overview,reference.reenabled.budget,"DRAM 64 GiB + WCache 1 GiB",true);
for (const [i, [input, gib, label]] of [["100T", 102400n, "100 TiB"], ["100P", 104857600n, "100 PiB"],
  ["1000P", 1048576000n, "1,000 PiB"]].entries()) {
  const {memoryOnly, input:typed, enter, focusout} = reference.large[i];
  const capacity = gib * GiB;
  assert.deepEqual(typed.values, Array(3).fill(input));
  assert.deepEqual(enter.values, Array(3).fill(String(gib)));
  assert.deepEqual(focusout, enter);
  assert.deepEqual(typed.capacity, enter.capacity);
  const {summaries, errors, invalid, host, metadata, localFs} = typed.capacity;
  assert.deepEqual(errors, []);
  assert.deepEqual(invalid, Array(3).fill("false"));
  assert.equal(BigInt(host.bytes), capacity * 2n + BigInt(metadata.bytes));
  for (const pool of Object.values(summaries)) assert.deepEqual(pool.configured, {label, bytes:String(capacity)});
  assert.equal(summaries.dram.water.bytes, String(capacity * 90n / 100n));
  assert.equal(summaries.fs.water.bytes, String(capacity * 90n / 100n));
  for (const pool of Object.values(summaries)) {
    assert.ok(Number.isSafeInteger(pool.keys) && pool.keys > 0);
    assert.ok(Number.isSafeInteger(pool.fullKeys) && pool.fullKeys >= pool.keys);
    assert.ok(BigInt(pool.blob.bytes) > 0n && BigInt(pool.blob.bytes) <= BigInt(pool.water.bytes));
    assert.match(pool.blob.label, / (TiB|PiB)$/);
  }
  assert.deepEqual(memoryOnly.errors, []);
  assert.equal(BigInt(memoryOnly.host.bytes), capacity * 2n + BigInt(memoryOnly.metadata.bytes));
  assertLocalFsBreakdown(localFs, summaries.dram.keys, summaries.fs.keys, capacity);
  assert.match(localFs.disk[3].label, / (TiB|PiB)$/);
  assert.ok(memoryOnly.localFs.incrementHidden && memoryOnly.localFs.capacityHidden);
}
const largeBackendOnly = reference.largeBackendOnly;
assert.deepEqual(largeBackendOnly.errors, []);
assert.ok(largeBackendOnly.summaries.fs.keys > largeBackendOnly.summaries.dram.keys);
assertLocalFsBreakdown(largeBackendOnly.localFs, largeBackendOnly.summaries.dram.keys,
  largeBackendOnly.summaries.fs.keys, 1000n * 2n ** 50n);
for (const [i, pool] of ["DRAM", "WCache", "LocalFS"].entries()) {
  for (const entry of reference.invalidCapacities[i]) {
    assert.equal(entry.invalid, "true");
    assert.deepEqual(entry.configured, i === 1 ? null : {label:"—", bytes:""});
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
  if (i === 1) {
    assert.equal(fractional.summary,null);
  } else {
    assert.equal(fractional.summary.configured.bytes,String(fractionalBytes));
    const water = ninetyPercent(fractionalBytes);
    assert.equal(fractional.summary.water.bytes,String(water));
  }
}
assert.match(reference.shared[0],/MmcMemBlob 256 − 128/);
assert.match(reference.shared[1],/LocalBlobBackup 112 − 64/);
const released = await variant("release", undefined, undefined, releaseId, "?v=v1.3.1");
assert.deepEqual(released.parallel,reference.parallel);
assert.equal(released.switcher.before.label, "v1.3.1");
assert.equal(released.detailMetrics.meta, 924);
assert.equal(released.detailMetrics.local, 320);
assert.equal(released.normal.ubsio, 0);
assert.equal(released.normal.fsFullKeys, released.normal.fsKeys);
assert.ok(released.normal.fsFullKeys > reference.normal.fsFullKeys);
assert.deepEqual(released.fsStructure.costs, []);
const grow=await variant("grow-blob","meta-service",'metaServiceLayout.types["mem-blob"].size += 8;',
  releaseId, "?v=" + releaseId);
const n=reference.normal;
assertDcp(grow.dcp);
assert.equal(grow.normal.meta-released.normal.meta,16*(released.normal.dramKeys+released.normal.fsKeys));
assert.equal(grow.normal.local,released.normal.local);
assert.match(grow.metaEquation,/544 \+ 2×S \+ H$/);
assert.match(grow.shared[0],/MetaService 192 B/);
assert.match(grow.shared[0],/MmcMemBlob 320 − 160/);
assert.match(grow.memHistory,/独立实测待采集/);

const add=await variant("add-local","local-service",`
localServiceLayout.types.tag = {name:"TestTag",size:24,align:8};
localServiceLayout.allocations.push({type:"tag",owners:{dram:1,shared:1,backend:1}});`);
assert.equal(add.normal.local-n.local,32*Math.max(n.dramKeys,n.fsKeys));
assert.equal(add.normal.meta,n.meta);
assert.equal(add.localRows,reference.localRows+1);
assert.match(add.localTable,/TestTag/);
assert.match(add.localEquation,/176 \+ S$/);

const remove=await variant("remove-blob-node","meta-service",`
metaServiceLayout.allocations = metaServiceLayout.allocations.filter(a=>a.type!=="blobs-list");
delete metaServiceLayout.types["blobs-list"];`);
assert.equal(remove.normal.meta-n.meta,-32*(n.dramKeys+n.fsKeys));
assert.ok(reference.hasLease && remove.hasLease);
assert.ok(!released.hasLease);
assert.equal(remove.metaRows,reference.metaRows-1);
assert.match(remove.metaEquation,/416 \+ S \+ H$/);

const embedded=await variant("grow-file-record","localfs",
  'localFsLayout.types.FileRecord.members.push({name:"stamp",type:"u64"});');
assert.equal(embedded.normal.ubsio-n.ubsio,16*n.fsKeys);
assert.equal(embedded.normal.meta,n.meta);
assert.match(embedded.fsStructure.sizes[0],/sizeof 128 B/);
assert.match(embedded.fsStructure.sizes[2],/sizeof 48 B/);
assert.equal(embedded.fsStructure.popovers[2].declaration,fileRecord);
assert.equal(embedded.fsStructure.costs[0],"144 + S + H");
assert.equal(embedded.fsFormula,"索引 = (144 + S + H) B/Key");
assert.match(embedded.fsHistory,/316\.848～317\.845.*334 B\/Key/);

const pending=await variant("grow-pending","wcache",'wcacheLayout.types.sliceRef.size += 16;',
  defaultVersionId, "?v=unknown-version");
assert.equal(pending.datasetForm.columns,2);
assert.deepEqual(pending.formulaBoot, tabState(2));
assert.deepEqual(pending.stageAction,reference.stageAction);
assert.deepEqual(pending.stageBytes,reference.stageBytes);
assert.equal(pending.metaLayout.columns, 1);
assert.equal(pending.metaLayout.tabColumns, 2);
assert.equal(pending.fsFile.rowLayout, "grid");
assert.ok(pending.fsFile.fitsPanel);
assert.equal(pending.normal.ubsio,n.ubsio);
assert.deepEqual(pending.memoryOnly,reference.memoryOnly);
for (const v of [grow,add,remove,embedded,pending]) assert.deepEqual(v.normal.kv,n.kv);
for (const [run, initial, inset] of [[reference, defaultVersionId, "20px"], [grow, releaseId, "20px"],
  [pending, defaultVersionId, "12px"]]) {
  const sw = run.switcher;
  assert.deepEqual(sw.options, versions.map(version => version.label));
  assert.equal(sw.before.id, initial);
  for (const key of ["initialClosed", "opened", "above", "toggleClosed", "escapeClosed", "outsideClosed",
    "selectedClosed", "finalClosed"]) assert.equal(sw[key], true, key);
  assert.equal(sw.position, "fixed");
  assert.deepEqual(sw.inset, [inset, inset]);
  assert.ok(sw.padding >= 64);
  assert.notEqual(sw.other.id, initial);
  assert.deepEqual(sw.other.form, sw.before.form);
  assert.deepEqual(sw.restored, sw.before);
  for (const state of [sw.before, sw.other]) {
    assert.deepEqual(state.pressed, [state.id]);
    assert.equal(state.label, versions.find(v => v.id === state.id).label);
    assert.equal(state.donut, state.budget.metadata);
  }
}
const {before:modified, other:control} = grow.switcher;
assert.deepEqual(control, reference.switcher.before);
assert.deepEqual(modified.form, control.form);
assert.deepEqual(modified.budget.kv, control.budget.kv);
const original = released.switcher.before;
const growth = 16 * (original.budget.dramKeys + original.budget.fsKeys);
assert.ok(growth > 0);
assert.equal(modified.budget.metadata - original.budget.metadata, growth);
assert.equal(modified.budget.host - original.budget.host, growth);
assert.notEqual(modified.metaArc, original.metaArc);
assert.notEqual(modified.equation, original.equation);
assert.match(modified.blobSize, /sizeof 144 B/);
assert.match(control.blobSize, /sizeof 120 B/);
assert.match(control.memHistory, /容器堆增量/);
assert.match(modified.fsHistory, /BuildFilePath/);
const policy=await variant("release-fs-quota","localfs",`
localFsLayout.disk.highPercent = 60;
localFsLayout.disk.footerFixed += 8;`, releaseId, "?v=" + releaseId);
assert.deepEqual(policy.switcher.other, reference.switcher.before);
assert.deepEqual(policy.switcher.before, policy.switcher.restored);
assert.deepEqual(policy.switcher.before.form, reference.switcher.other.form);
assert.match(policy.switcher.before.fsQuota, /60%/);
assert.notEqual(policy.switcher.before.footerHeading, reference.switcher.other.footerHeading);
assert.ok(policy.switcher.before.budget.fsKeys < reference.switcher.other.budget.fsKeys);
assert.ok(policy.switcher.before.budget.fsFullKeys < reference.switcher.other.budget.fsFullKeys);
assert.equal(embedded.switcher.other.fsFormula, reference.switcher.other.fsFormula);
assert.notEqual(embedded.switcher.before.fsFormula, reference.switcher.before.fsFormula);
assert.deepEqual(embedded.switcher.before, embedded.switcher.restored);
console.log("Passed desktop/mobile version controls, file:// query initialization, retained form inputs and isolated live budget recalculation.");
console.log("Passed file:// overview telemetry, adaptive Stage group units, formula tabs, LocalFS breakdowns, three storage pools through 1000 PiB, and five single-component mutations.");
