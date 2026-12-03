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
function exercisePage(testLargeCapacities) {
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
  if (testLargeCapacities) {
    const pools = [["dram", "dram"], ["wcCapacity", "wc"], ["fsCapacity", "fs"]];
    const report = id => ({label:q(id).textContent, bytes:q(id).title.replace(/[^\d]/g, "")});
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
assert.match(reference.hint, /1T = 1024 GiB，1P = 1024T/);
const GiB = 2n ** 30n;
for (const [i, [input, gib, label]] of [["100T", 102400n, "100 TiB"], ["100P", 104857600n, "100 PiB"],
  ["1000P", 1048576000n, "1,000 PiB"]].entries()) {
  const {memoryOnly, input:typed, enter, focusout} = reference.large[i];
  const capacity = gib * GiB;
  assert.deepEqual(typed.values, Array(3).fill(input));
  assert.deepEqual(enter.values, Array(3).fill(String(gib)));
  assert.deepEqual(focusout, enter);
  assert.deepEqual(typed.capacity, enter.capacity);
  const {summaries, errors, invalid, ram, host, metadata, unique} = typed.capacity;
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
}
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
console.log("Passed file:// baseline, three storage pools through 1000 PiB, and five single-component mutations.");
