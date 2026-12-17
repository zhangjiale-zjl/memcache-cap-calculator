// Local, CPU-only. Both upstream trees are read through their pinned Git objects.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {stateSchedule} from "../src/kv-cache/state.mjs";
import baseline from "./fixtures/group-sizes.json" with {type:"json"};
import {glm,layout} from "./state-helpers.mjs";

const root=process.argv[2]??"../vllm";
const script=fileURLToPath(new URL("./state-source.py",import.meta.url));
const maxBuffer=32*1024*1024;
function probe(input,args=[]){
  const p=spawnSync("python",["-B",script,root,...args],{
    input:JSON.stringify(input),encoding:"utf8",windowsHide:true,maxBuffer
  });
  assert.equal(p.status,0,p.error?.message??p.stderr);
  return JSON.parse(p.stdout);
}
const K=1024, regular=8*K, prompt=32*K, glmBlock=640, small=128;
const cases=[];
const geometries=[
  {block:glmBlock,lookahead:1},
  {block:384,lookahead:1},
  {block:1152,lookahead:1},
  {block:896,lookahead:1},
  {block:K},
  {block:K,hashBlock:512,partial:true},
  {block:K,hashBlock:small,partial:true,grid:small},
  {block:768,grid:small,alignment:12288,hashBlock:small,partial:true},
  {block:1536,grid:small,alignment:12288,hashBlock:small,partial:true},
  {block:K,grid:K,alignment:4*K,hashBlock:K,partial:true},
  {block:K,hashBlock:small,partial:true,internalAlignment:64},
];
for(const g of geometries){
  const lengths=[g.block-1,g.block,g.block+1,6657,regular,16384,25602,prompt,prompt+1];
  for(const length of lengths)for(const budget of [g.block-1,4096,regular,16384,24576,prompt])
    for(const interval of [0,null])for(const layerwise of [false,true]){
      cases.push({...g,length,budget,interval,layerwise});
    }
}
for(const start of [0,4*K])for(const junction of [0,6*K,6656])for(const sharedCheckpoint of [false,true]){
  cases.push({length:16384,budget:regular,block:K,partial:true,hashBlock:512,sharedCheckpoint,start,junction});
}
const reference=probe(cases);
const failures=[];
for(const [i,c] of cases.entries()){
  const actual=stateSchedule(c);
  const ends=actual.runs.flatMap(r=>Array.from({length:r.count},(_,i)=>r.first+r.step*i));
  const expected=reference[i];
  for(const [field,values] of Object.entries({ends,stored:actual.stored,retained:actual.retained})){
    if(JSON.stringify(values)!==JSON.stringify(expected[field]))failures.push({c,field,actual:values,expected:expected[field]});
  }
}
if(failures.length)console.error(failures.slice(0,5));
assert.equal(failures.length,0,"Scheduler, retention and PUT mismatch");
const {layouts,profiles}=probe([],["--layouts"]);
for(const [preset,expected] of profiles.entries()){
  const {p,t,states,plan}=layout(glm,{preset});
  const {conv,temporal}=states[0].state;
  assert.deepEqual([t.block,p.ratio+t.k,states[0].variants.length,[conv,temporal],plan.stored],expected);
}
for(const [name,ref] of Object.entries(layouts))assert.deepEqual(ref,baseline[name],name);
console.log("Verified "+cases.length+" scheduler/state traces and "+Object.keys(layouts).length+" hybrid model layout pairs.");
