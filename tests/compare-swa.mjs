// Optional source cross-check. Requires both pinned Git objects, no Python packages or NPU.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {storedBlocks,storePlan} from "../src/kv-cache/retention.mjs";

const cases=[];
function add(length, span, window, alignment, interval, lookahead, bounded, draft, step, gva, prefix, hashBlock) {
  const args = [length,span,window,alignment,interval,lookahead,bounded,draft,step,gva,prefix];
  if (hashBlock) args.push(hashBlock);
  cases.push(args);
}
for (const b of [32,64,128]) {
  const a=b*128;
  for (const length of [8192,16384,32768,65536,131072,32769]) {
    for (const l of [0,1]) for (const r of [0,null,a*3]) {
      for (const [span,w] of [[b*4,0],[a,0],[b,128],[b/16,8],[b/4,128],[b/8,128]]) {
        add(length,span,w,a,r,l,false,0,8192,false,Math.floor(length/2));
      }
    }
  }
  for (const length of [16384,32768,65536,131072]) {
    for (const r of [0,null,b*7]) for (const bounded of [false,true]) {
      add(length,b,128,b,r,0,bounded,0,8192,true,Math.floor(length*0.9));
    }
  }
}
for (const length of [31,128,129,2047,2048,4096,8191,8192,16384,17003,32768]) {
  for (const gva of [false,true]) for (const r of [0,null]) {
    for (const a of [128,768,1024,4096]) {
      const step = Math.floor(8192/a)*a;
      const fine = !gva && a>128 ? 128 : undefined;
      add(length,128,2048,a,r,0,false,3,step,gva,Math.floor(length*0.9),fine);
      add(length,a,0,a,r,0,false,0,step,gva,Math.floor(length*0.9),fine);
    }
    for (const step of [2048,8192,32768]) {
      add(length,1024,4096,2048,r,0,false,7,step,gva,Math.floor(length/2));
    }
    add(length,128,257,512,r,0,false,0,1024,gva,length);
  }
}
const python = spawnSync("python", ["-B", fileURLToPath(new URL("./swa-source.py",import.meta.url)), process.argv[2] ?? "../vllm"], {
  input:JSON.stringify(cases), encoding:"utf8", maxBuffer:32*1024*1024, windowsHide:true
});
assert.equal(python.status,0,python.error?.message ?? python.stderr);
const oracle=JSON.parse(python.stdout);
assert.equal(oracle.length,cases.length);
for (const [i,args] of cases.entries()) {
  const [length,span,window,alignment,interval,lookahead,bounded,draft,prefillStep,layerwise,prefix,hashBlock]=args;
  const plan=storePlan({length,span,window,alignment,interval,lookahead,cacheable:!bounded,
    draftTail:draft ? window+draft*2 : 0,prefillStep,layerwise,hashBlock});
  const [keys,shared]=oracle[i];
  const endpoints=[];
  for(let token=span;token<=length;token+=span){
    if(storedBlocks(plan,token+lookahead)>storedBlocks(plan,token+lookahead-1)) endpoints.push(token);
  }
  if(plan.partialHash) endpoints.push(plan.partialHash);
  assert.deepEqual(endpoints.sort((a,b)=>a-b),keys,JSON.stringify(args));
  assert.equal(storedBlocks(plan,prefix),shared,JSON.stringify(args));
  assert.equal(storedBlocks(plan,length),keys.length,JSON.stringify(args));
}
console.log("Verified "+cases.length+" upstream PUT sets, hash boundaries and shared prefix counts.");
