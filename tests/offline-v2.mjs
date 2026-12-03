import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {appendFile, cp, mkdir, mkdtemp, writeFile} from "node:fs/promises";
import {join, resolve} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {assembleV2} from "../scripts/build-v2.mjs";

const [browser, scratch] = process.argv.slice(2);
if (!browser || !scratch) throw new Error("node tests/offline-v2.mjs CHROME_EXECUTABLE SCRATCH_DIRECTORY");
const project = fileURLToPath(new URL("../", import.meta.url));
await mkdir(scratch, {recursive:true});
const work = await mkdtemp(join(resolve(scratch), "offline-"));

// This module runs after the real calculator boot in a file:// document.
function exercisePage() {
  const q = id => document.getElementById("mc-" + id), fields = q("form").elements;
  const bytes = id => Number(q(id).title.replace(/[^\d]/g, ""));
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
    localEquation:q("equation-local").textContent, shared:q("equation-shared").textContent,
    fsFormula:q("fs-index-formula").textContent, fsHistory:q("fs-observation").textContent,
    memHistory:q("mem-observation").textContent,
    metaRows:q("meta-structures").rows.length, localRows:q("local-structures").rows.length,
    hasLease:!!q("structure-lease-clients"), localTable:q("local-structures").textContent};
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
      fileRows:q("fs-files").rows.length, projectedHidden:[...document.querySelectorAll("[data-fs-projected]")].every(el=>el.hidden),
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
  const run = "<script type=\"module\">(" + exercisePage.toString() + ")();</script>";
  const file = join(root,"calculator.html");
  await writeFile(file,html.replace("</body>",()=>run+"\n</body>"));
  const child = spawnSync(browser, ["--headless", "--disable-gpu", "--disable-background-networking",
    "--disable-component-update", "--no-first-run", "--no-default-browser-check",
    "--user-data-dir=" + join(work,"browser-profile"), "--dump-dom", pathToFileURL(file).href],
    {encoding:"utf8",maxBuffer:8*1024*1024,timeout:45000,windowsHide:true});
  if (child.error) throw child.error;
  assert.equal(child.status,0,child.stderr);
  const match=child.stdout.match(/<pre id="v2-budget-test-result">([^<]*)<\/pre>/);
  assert.ok(match,"Calculator failed to finish in offline Chrome: "+name);
  return JSON.parse(match[1].replaceAll("&amp;","&"));
}

const reference=await variant("reference");
assert.equal(reference.normal.metadata,11280990);
assert.equal(reference.normal.host,122417848926);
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
  off.state.ubsioHidden && off.state.commonHidden && off.state.projectedHidden);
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
assert.match(reference.shared,/MmcMemBlob 288 − 144/);
assert.match(reference.shared,/MmcMemBlobDesc 96 − 48/);
const grow=await variant("grow-blob","memcache/meta-service",'metaServiceLayout.types["mem-blob"].size += 8;');
const n=reference.normal;
assert.equal(grow.normal.meta-n.meta,16*(n.dramKeys+n.fsKeys));
assert.equal(grow.normal.local,n.local);
assert.match(grow.metaEquation,/576 \+ 2×S \+ H$/);
assert.match(grow.shared,/MetaService 192 B/);
assert.match(grow.shared,/MmcMemBlob 320 − 160/);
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
assert.match(embedded.fsFormula,/144 B/);
assert.match(embedded.fsHistory,/317\.285～317\.873.*334 B\/Key/);

const pending=await variant("grow-pending","ubsio/wcache",'wcacheLayout.types.sliceRef.size += 16;');
assert.equal(pending.normal.ubsio,n.ubsio);
assert.ok(reference.memoryOnly.wcKeys>0);
assert.equal(pending.memoryOnly.ubsio-reference.memoryOnly.ubsio,16*reference.memoryOnly.wcKeys);
assert.equal(pending.memoryOnly.host-reference.memoryOnly.host,16*reference.memoryOnly.wcKeys);
for (const v of [grow,add,remove,embedded,pending]) assert.deepEqual(v.normal.kv,n.kv);
console.log("Passed file:// baseline, UBSIO capacity controls and five single-component mutations.");
