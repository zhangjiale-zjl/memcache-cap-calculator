import {recurrentShape, pleStateBytes} from "./state.mjs";
import {applyStorePolicy} from "./retention.mjs";

const maxTensorParallelSize = 16;
const maxPrefillContextParallelSize = 16;
const layouts = {
  "Qwen3-32B":{tp:2,model:"Qwen3-32B-W8A8"}, "MiniMax-M2.5":{tp:8,model:"MiniMax-M2.5-w8a8-QuaRot"},
  "GLM-5.1":{tp:8,dcp:8,model:"GLM-5.1-w4a8"}, "GLM-5.2":{tp:8,model:"GLM-5.2-w4a8"},
  "GLM-5.3-Flash":{model:"GLM-5.3-Flash-w8a8"},
  "DeepSeek-V4-Flash":{tp:8,method:"mtp",k:1,model:"DeepSeek-V4-Flash-w8a8-mtp",index:"int8"},
  "DeepSeek-V4.1-Flash":{tp:8,method:"dspark",k:5,model:"DeepSeek-V4.1-Flash-w8a8",index:"int8"}
};
const kinds={gqa:"GQA / MHA",mla:"共享 MLA",sfa:"MLA + Indexer",gdn:"GQA + GDN",qsa:"QSA + GDN + PLE",
  kimi:"MLA + KDA",kimiSfa:"SFA + KDA",glmHybrid:"MLA/KPool + KDA",v4:"压缩 MLA + 滑窗",v41:"共享源层 MLA + 滑窗",msa:"GQA + MSA Indexer"};
const methodLabels={mtp:"MTP",dspark:"DSpark",eagle3:"EAGLE3",dflash:"DFlash"};
const stateLabels={gdn:"GDN",qsa:"GDN",kimi:"KDA",kimiSfa:"KDA",glmHybrid:"KDA"};
const indexLabels={glmHybrid:"KPool Indexer",msa:"MSA Indexer"};
const labelDtype={bf16:"BF16",fp16:"FP16",int8:"INT8",fp8:"FP8",mxfp8:"MXFP8（32 元素/scale）",li4:"FP4（32 元素/scale）",tq:"TurboQuant 4 bit"};
const align = (v,q=4096) => Math.ceil(v/q)*q;
const range = n => Array.from({length:n},(_,i)=>i);
const stateful = p => p.kernel != null;
const isV4 = p => ["v4","v41"].includes(p.kind);
const mla = p => p.latent != null;
function stageRanges(total, pp) {
  const sizes = Array(pp).fill(Math.floor(total/pp));
  // Assign remainder layers from the penultimate stage toward the first.
  for (let i=0; i<total%pp; i++) sizes[pp-2-i]++;
  let start=0;
  return sizes.map((size,stage)=>{
    const entry={start,end:start+size,stage};
    start=entry.end;
    return entry;
  });
}
function modelCapabilities(p,format) {
  const rows = Object.values(p.caps);
  const result = {};
  for (const key of new Set(rows.flatMap(row => Object.keys(row)))) {
    const known = new Set(rows.map(row => row[key]).filter(value => value != null));
    result[key] = known.size === 1 ? [...known][0] : "unknown";
  }
  if(p.kind==="v41"){
    // The packed V4.1 cache is a 950DT layout in this catalog; its TP support differs from A2/A3.
    const matrixRow=p.caps[format==="packed" || format==="flashmla" ? "950DT" : "A3"];
    if(matrixRow) {
      result.tp=matrixRow.tp;
      result.pcp=matrixRow.pcp;
      if(format==="flashmla") result.pp="no";
    }
  }
  return result;
}
function sharedAttention(p) {return p.kind==="mla" || p.kind==="sfa";}
function referenceTp(p) {return Math.min(maxTensorParallelSize,p.poolProfiles?.[0]?.tp ?? layouts[p.name]?.tp ?? p.tutorialTp ?? 1);}
function pcpShardsState(p) {return ["glmHybrid","kimi","kimiSfa","qsa"].includes(p.kind);}
function pcpSizesFor(p, tp, caps, layerwise) {
  if ((layerwise && !["glmHybrid","kimiSfa"].includes(p.kind)) || caps.pcp === "no") return [1];
  const sizes = parallelSizesUpTo(maxPrefillContextParallelSize);
  if (pcpShardsState(p)) {
    return sizes.filter(n => p.kh % (tp * n) === 0 && p.vh % (tp * n) === 0);
  }
  // Shared MLA/SFA uses PCP to form DCP or KVPP groups that change the stored shards.
  if (sharedAttention(p) && (caps.dcp !== "no" || caps.kvpp !== "no")) return sizes;
  return [1];
}
function parallelSizesUpTo(limit) {
  const sizes = [];
  for (let size = 1; size <= limit; size *= 2) sizes.push(size);
  return sizes;
}
function dcpSizesFor(tp,pcp,sparse) {
  if(pcp>1) return [...new Set([1,pcp,tp*pcp])];
  return sparse && tp>1 ? [1,tp] : parallelSizesUpTo(tp);
}
const queryAndKeyRows = (p,t) => 2*Math.max(1,p.h/t.tp)*p.d;
function fullRow(p,t) {
  if (isV4(p)) {
    if(t.dtype==="flashmla")return 288;
    if(t.dtype==="tq")return p.d/2+2;
    if(t.dtype==="packed")return p.kind==="v41"?320:608;
    return p.d*2;
  }
  if (mla(p)) {
    if(t.dtype==="tq")return p.latent/2+2*p.rope+2;
    return ["int8","fp8"].includes(t.dtype)?p.latent+2*p.rope+4*p.latent/128
      :(p.latent+p.rope)*2;
  }
  const count=queryAndKeyRows(p,t);
  return t.dtype==="mxfp8"?count+count/32:count*(["fp8","int8"].includes(t.dtype)?1:2);
}
function indexRow(p,t) {
  if(!p.indexDim) return 0;
  if(t.idx==="li4")return p.indexDim/2+p.indexDim/32;
  if(t.idx==="int8")return p.indexDim+(p.kind==="msa"?0:2);
  if(t.idx==="fp8")return p.indexDim+(p.kind==="msa"?0:4);
  return 2*p.indexDim;
}
function stateShards(p,t) {
  return t.tp*(pcpShardsState(p)?t.pcp:1);
}
const hybridQuantum=128, mxfpQuantum=512, kpoolIndexRows=16;
function effectiveBlock(p,t,requested) {
  if(!stateful(p) || !Number.isSafeInteger(requested) || requested<=0) return requested;
  // PLE has a private bank. Only GDN constrains QSA page alignment.
  const stateBytes=recurrentShape(p,t,stateShards(p,t)).bytes;
  const packed=["int8","fp8"].includes(t.dtype);
  if(p.kind==="glmHybrid"){
    // C8 caps the page at the first aligned size holding a KDA state.
    const minTokens=Math.ceil(stateBytes/fullRow(p,t));
    return align(packed ? minTokens : Math.max(requested,minTokens),Math.max(hybridQuantum,kpoolIndexRows*p.ratio));
  }
  // Generic hybrid sizing precedes the separate packed scale planes.
  let rowBytes=fullRow(p,t);
  if(t.dtype==="mxfp8")rowBytes=queryAndKeyRows(p,t);
  if(p.kind==="kimiSfa" && packed)rowBytes=p.latent+p.rope;
  const minTokens=Math.ceil(stateBytes/rowBytes);
  const kernel=t.dtype==="mxfp8" ? mxfpQuantum : hybridQuantum;
  const page=align(minTokens,Math.max(kernel,requested));
  return align(page,kernel);
}
function blockInputError(p,t,requested) {
  if(!Number.isSafeInteger(requested) || requested<1) return "block_size 请输入正整数（token）。";
  if(isV4(p) && ![32,64,128].includes(requested)) return "该 DeepSeek V4 布局支持的 block_size 为 32、64 或 128 token。";
  if(t.dtype==="flashmla" && requested!==128) return "FlashMLA 的 block_size 须为 128 token。";
  if(t.dtype==="mxfp8" && requested%512!==0) return "MXFP8 KV 的 block_size 需要是 512 的正整数倍，可填写 512。";
  if(!Number.isSafeInteger(t.block)) return "有效块长超出可精确计算的整数范围。";
  return "";
}
function mainFormats(p) {
  if (p.kind === "v41") return ["bf16","packed","flashmla"];
  if (p.kind === "v4") {
    const formats = ["bf16","bf16_state8","packed"];
    if (p.tutorialDtypes.includes("turboquant_4bit_nc")) formats.push("tq");
    return formats;
  }
  const formats = ["bf16","fp16"];
  if (p.tutorialDtypes.includes("mxfp8")) formats.push("mxfp8");
  if (["sfa","glmHybrid","kimiSfa","msa"].includes(p.kind)) {
    for (const dtype of ["int8","fp8"]) if (p.tutorialDtypes.includes(dtype)) formats.push(dtype);
  }
  if (p.kind === "sfa" && p.tutorialDtypes.includes("turboquant_4bit_nc")) formats.push("tq");
  return formats;
}
function formatLabel(p, value) {
  if (p.kind === "v4") {
    if (value === "bf16") return "BF16 · C128 状态 B/4";
    if (value === "bf16_state8") return "BF16 · C128 状态 B/8";
    if (value === "packed") return "FP8 packed · 608 B/行";
  }
  if (p.kind === "v41") {
    if (value === "bf16") return "BF16 · 共享 KV 1024 B/行";
    if (value === "packed") return "长程 FP4 / 滑窗 FP8（含 scale）";
    if (value === "flashmla") return "FlashMLA · 长程 FP4 / 滑窗 FP8";
  }
  return labelDtype[value] || value;
}
function indexFormats(p, format) {
  if (!p.indexDim) return ["none"];
  if (p.kind === "v41") return [format === "bf16" ? "int8" : "li4"];
  if (p.kind === "v4") return [["packed","bf16_state8"].includes(format) ? "fp8" : "int8"];
  if (p.kind === "msa") return [format];
  if (p.kind === "sfa") return ["bf16","fp16","int8","fp8","li4"];
  if (p.kind==="glmHybrid") return ["bf16","int8","fp8"];
  if (p.kind==="kimiSfa") return ["bf16","fp16","int8","fp8"];
  return ["bf16","fp16"];
}
function draftParallelSize(draft, tp) {
  if (draft.q % tp === 0 && (draft.latent || draft.h % tp === 0 || tp % draft.h === 0)) return tp;
  return draft.matchTargetTp ? null : 1;
}
function supportsDraft(draft, tp, caps) {
  if (!draft || caps[draft.method] === "no" || !Number.isSafeInteger(draft.tokens) || draft.tokens < 1 ||
      !Number.isSafeInteger(draft.layers) || draft.layers < 1) return false;
  if (draft.type === "swa" || draft.type === "attention") return true;
  if (!draft.source) return false;
  if (draft.type === "external") {
    const validRow = draft.latent > 0 ? Number.isInteger(draft.rope) && draft.rope >= 0 : draft.h > 0 && draft.d > 0;
    return validRow && Number.isInteger(draft.window) && draft.window >= 0 && draft.q > 0 && draftParallelSize(draft,tp) !== null;
  }
  return draft.h > 0 && draft.d > 0 && (draft.type === "gqa" || (draft.type === "draftWindow" && draft.window > 0));
}
function lookupMeasure(p,t){
  if (isV4(p) || stateful(p) || t.draft?.window) return null;
  const base=layouts[p.name];if(!base||t.dtype!=="bf16"||t.pcp!==1||t.kvpp||t.lw||t.method!==(base.method||"none")||t.k!==(base.k||0)||t.idx!==(base.index||(p.indexDim?"bf16":"none"))||(stateful(p)&&t.ssm!==4))return null;
  const found=[base].find(v=>t.tp===v.tp&&t.pp===(v.pp||1)&&t.dcp===(v.dcp||1)&&t.block===(v.b||128));
  return found||null;
}
// Classify the model's KV heads before TP sharding or replication.
function attentionType(p) {
  if (mla(p)) return "MLA";
  if (p.h === p.q) return "MHA";
  return p.h === 1 ? "MQA" : "GQA";
}
function attentionParts(p, layers, indexBytes) {
  const kv = layers > 0 && attentionType(p);
  const index = indexBytes > 0 && (indexLabels[p.kind] ?? "Indexer");
  if (p.kind === "qsa" && kv && index) return [`QSA（${kv} + ${index}）`];
  return [kv, index];
}
function layeredLabel(name, layers) {
  return `${name} · ${layers} 层`;
}
function draftLabel(draft, layers, windowed = false) {
  const method = draft.display || methodLabels[draft.method] || draft.method;
  const name = draft.method === "mtp" && !windowed ? method : method + " 草稿";
  return layeredLabel(name + (windowed ? "滑动窗口 KV" : ""), layers);
}
function describeGroup(group, components) {
  group.components = components.filter(Boolean);
  const owner = group.owner == null ? "" : " · owner " + group.owner;
  group.label = group.components.join(" + ") + owner;
  return group;
}
function groupTitle(group) {
  return `PP${group.stage} · 组${group.id} ${group.label}`;
}
// Ascend groups the complete layer list before restricting each group to
// the worker's PP stage. Padded pages determine grouping, never PUT bytes.
function compressedGroups(p, t, mainRow, index) {
  const b = t.block, tq = t.dtype === "tq";
  const layers = range(p.L);
  const c4 = layers.filter(i => p.ratios[i] === 4);
  const c128 = layers.filter(i => p.ratios[i] === 128);
  const swa = range(p.L + (t.draft?.layers ?? 0));
  const longRow = tq ? p.d * 2 : mainRow;
  const state4 = b / 16, state128 = b / (["packed","bf16_state8"].includes(t.dtype) ? 8 : 4);
  const page = b * longRow, indexPage = b * index;
  const parts = (ids, bytes, padded = bytes) => ids.map(layer => ({layer, bytes, padded}));
  const pairs = (ids, kv, idx) => ids.flatMap(layer => [kv(layer), idx(layer)]);
  const buckets = [
    {name:"C4 MLA + Indexer", span:4*b, entries:pairs(c4,
      layer => ({layer,bytes:b*mainRow,padded:b*mainRow}), layer => ({layer,bytes:indexPage,padded:indexPage}))},
    {name:"C128 MLA", span:128*b, entries:parts(c128,page)},
    {name:"滑动窗口 KV", span:b, window:p.window, entries:parts(swa,page)},
    {name:"C4 压缩器状态", span:state4, window:8, entries:pairs(c4,
      layer => ({layer,bytes:state4*2048*4,padded:page}), layer => ({layer,bytes:state4*512*4,padded:indexPage}))},
    {name:"C128 压缩器状态", span:state128, window:128, entries:parts(c128,state128*1024*4,page)}
  ];
  const counts = [c4.length,c128.length,swa.length,c4.length,c128.length];
  let width = c4.length, best = Infinity;
  for (let n = width; n <= Math.max(...counts); n++) {
    const pad = counts.reduce((s,k) => s + align(k,n) - k, 0);
    if (pad <= best) { best = pad; width = n; }
  }
  const budget = align(c4.length * b * (mainRow + index), page);
  // Window buckets follow the first layer that registers each spec. A
  // compressor registers its state before the attention layer's SWA cache.
  const order = [0,1,...[3,4,2].sort((i,j) => buckets[i].entries[0].layer - buckets[j].entries[0].layer)];
  return order.flatMap(i => {
    const {entries, ...spec} = buckets[i];
    if (!tq) {
      const n = spec.window ? Math.ceil(counts[i] / width) : 1;
      const tuple = entries.length / counts[i];
      return range(n).map(k => ({...spec, entries:entries.filter((_,j) => Math.floor(j/tuple)%n === k)}));
    }
    const chunks = [];
    let used = 0;
    for (const entry of entries) {
      if (!used || used + entry.padded > budget) {
        chunks.push({...spec, entries:[]});
        used = 0;
      }
      chunks.at(-1).entries.push(entry);
      used += entry.padded;
    }
    return chunks;
  });
}

function draftWindow(draft, t) {
  // DFlash backs the window plus candidates of in-flight batches.
  const inFlight = t.pp + 1;
  return {window:draft.window, draftTail:draft.window + draft.tokens * inFlight, prefillBudget:draft.prefillBudget};
}

function makeGroups(p,t) {
  const list=[], stages=stageRanges(p.L,t.pp);
  const full=p.full??range(p.L), fullSet=new Set(full), recurrent=range(p.L).filter(i=>!fullSet.has(i));
  const draft=t.draft;
  const B=t.block, prefixBlocks=span=>Math.floor(t.T/span);
  const shape=(stage,id,components,bytes,span,heads=1,dcp=1,blocks=prefixBlocks(span),extra={})=>{
    if(bytes<=0||heads<=0)return;
    if(!Number.isSafeInteger(bytes)||!Number.isSafeInteger(span)||span<=0)throw Error("缓存形状应为整数，请核对分片和块长。");
    const group={stage,id,bytes,span,heads,dcp,blocks:Math.max(0,Math.trunc(blocks)),family:"default",...extra};
    list.push(describeGroup(group,components));
  };
  const local=(ids,s)=>ids.filter(i=>i>=s.start&&i<s.end);
  const stripe=(ids,n)=>range(n).map((_,i)=>ids.filter((__,j)=>j%n===i));
  const mainRow=fullRow(p,t),index=indexRow(p,t),hParts=mla(p)||isV4(p)?1:Math.min(t.tp,p.h);
  const dLayers=draft?.layers || 0;
  if(isV4(p)){
    const compressed=p.kind==="v4" ? compressedGroups(p,t,mainRow,index) : null;
    for(const s of stages){
      const ds={...s,end:s.end===p.L?s.end+dLayers:s.end};
      if(p.kind==="v41"){
        const own=new Set(local(p.owners,s));
        for(let layer=s.start;layer<p.L;layer++){
          if(!p.ratios[layer])continue;
          const upstream=p.owners.filter(i=>i<=layer).at(-1);
          if(upstream!=null&&upstream<s.start)own.add(upstream);
        }
        const candidateBytes=t.idx==="li4"&&own.has(p.candidate)?B*index:0;
        const long=[...own].reduce((sum,i)=>sum+B/p.ratios[i]*(mainRow+index),0)+candidateBytes;
        const hasIndex=(own.size>0 && index>0) || candidateBytes>0;
        shape(s.stage,0,["长程 MLA",hasIndex && "压缩索引"],long,B);
        const stacks=Math.ceil(p.L/p.owners.length);
        const swaBytes=B*(t.dtype==="packed"?544:t.dtype==="flashmla"?528:p.d*2);
        const swa={window:p.window,cacheable:t.boundedReplay===false};
        for(let i=0;i<stacks;i++){
          const ids=full.slice(i*p.owners.length,(i+1)*p.owners.length);
          shape(s.stage,i+2,["主模型滑动窗口 KV"],local(ids,s).length*swaBytes,B,1,1,0,swa);
        }
        if(ds.end>p.L)shape(s.stage,2+stacks,[draftLabel(draft,dLayers,true)],dLayers*swaBytes,B,1,1,0,swa);
      }else{
        compressed.forEach(({entries,name,span,window},id)=>{
          const pages=entries.filter(({layer})=>layer>=ds.start && layer<ds.end);
          const draftCount=pages.filter(({layer})=>layer>=p.L).length;
          const hasTarget=pages.length>draftCount;
          const parts=[hasTarget && name,draftCount>0 && draftLabel(draft,draftCount,!hasTarget)];
          shape(s.stage,id,parts,pages.reduce((sum,e)=>sum+e.bytes,0),span,1,1,0,{window});
        });
      }
    }
    return applyStorePolicy(list,t);
  }
  const idx=p.idx||[];
  let rsets=[];
  if(recurrent.length){
    const rwidth=full.length+(p.kind==="kimi"?dLayers:0);
    let ng=Math.ceil(recurrent.length/Math.max(1,rwidth));
    if(p.kind==="glmHybrid"){let run=0;ng=0;for(let i=0;i<p.L;i++){run=fullSet.has(i)?0:run+1;ng=Math.max(ng,run);}}
    rsets=stripe(recurrent,ng);
  }
  for(const s of stages){
    const last=s.stage===t.pp-1,writtenDraft=last?dLayers:0;
    if (p.kind==="msa" && draft?.window) {
      // Layer-outermost layout: the native planner enlarges smaller pages
      // to the full GQA page. Indexer, target and DFlash own separate tables.
      const draftRow=2*Math.max(1,draft.h/t.tp)*draft.d*2;
      const page=Math.max(B*mainRow,B*index,draft.blockSize*draftRow);
      const span=(base,row)=>page% (base*row)===0 ? page/row : base;
      const indexSpan=span(B,index), targetSpan=span(B,mainRow), draftSpan=span(draft.blockSize,draftRow);
      shape(s.stage,0,[indexLabels[p.kind]],local(idx,s).length*indexSpan*index,indexSpan,hParts);
      shape(s.stage,1,[attentionType(p)],local(full,s).length*targetSpan*mainRow,targetSpan,hParts);
      if (last) shape(s.stage,2,[draftLabel(draft,dLayers,true)],dLayers*draftSpan*draftRow,
        draftSpan,Math.min(t.tp,draft.h),1,0,draftWindow(draft,t));
      continue;
    }
    // KVPP partitions only target layers. AscendStore registers the MTP replica
    // on every last-stage rank, including ranks with no target layers.
    const mtpLayers=t.method==="mtp"?writtenDraft:0;
    const width=s.end-s.start, owners=t.kvpp||1;
    let begin=s.start;
    for(let owner=0;owner<owners;owner++){
      const size=Math.floor(width/owners)+Number(owner<width%owners);
      if(!size && !mtpLayers)break;
      const rr={start:begin,end:begin+size};begin+=size;
      const nf=local(full,rr).length, ni=local(idx,rr).length;
      const indexLayers=ni+(idx.length ? mtpLayers : 0);
      // Kimi-K3.1 partitions indexer rows with MLA; standard sparse SFA replicates them across DCP.
      const indexBytesPerToken=indexLayers*index/(p.ratio||1)*(p.kind==="sfa" ? t.dcp : 1);
      let bytes=B*((nf+mtpLayers)*mainRow+indexBytesPerToken);
      const parts=attentionParts(p,nf+mtpLayers,indexBytesPerToken);
      const mergeGqa=draft?.type==="gqa"&&last&&p.kind!=="msa";
      if(mergeGqa)bytes+=B*dLayers*2*Math.max(1,draft.h/t.tp)*draft.d*2;
      const draftPart=(mtpLayers||mergeGqa) && draftLabel(draft,writtenDraft);
      const contents=size ? [...parts,draftPart] : [`${draftPart}（${parts.filter(Boolean).join(" + ")}）`];
      shape(s.stage,0,contents,bytes,B*t.dcp,t.kvpp?1:hParts,t.dcp,prefixBlocks(B*t.dcp),{owner:t.kvpp?owner:undefined});
    }
    const shard=stateful(p)?stateShards(p,t):1;
    const component=stateful(p)?recurrentShape(p,t,shard):null;
    rsets.forEach((set,i)=>{
      const count=local(set,s).length;
      const state={type:stateLabels[p.kind],compression:p.ratio||1,layers:count,...component};
      shape(s.stage,i+(p.kind==="glmHybrid"?2:1),[layeredLabel(state.type,count)],count*state.bytes,B,shard,1,0,{state});
    });
    if(p.kind==="qsa"){
      const count=local(p.ple,s).length;
      const state={type:"PLE",compression:p.ratio,layers:count,conv:pleStateBytes(p,t),temporal:0,replicated:true};
      // PLE is replicated in TP. Align-state keys still carry TP rank.
      shape(s.stage,rsets.length+2,[layeredLabel("PLE 卷积状态",count)],count*state.conv,B,t.tp,1,0,{state});
    }
    if(p.kind==="msa"&&draft&&last){
      shape(s.stage,1,[draftLabel(draft,dLayers)],dLayers*B*Math.max(1,draft.h/t.tp)*draft.d*2*2,B,Math.min(t.tp,draft.h));
    }
  }
  return draft?.type==="external" ? list : applyStorePolicy(list,t);
}
function addExternalDraft(p,t,groups) {
  const draft=t.draft;
  if (draft?.type!=="external") return;
  const tp=draftParallelSize(draft,t.tp);
  const bytes=2; // The bundled external draft uses BF16 KV.
  const span=t.block, stage=t.pp-1;
  const heads=draft.latent ? 1 : Math.min(tp,draft.h);
  const elements=draft.latent ? draft.latent+draft.rope : 2*Math.max(1,draft.h/tp)*draft.d;
  const value=span*draft.layers*elements*bytes;
  const sameLayout=draft.latent
    ? p.latent===draft.latent && p.rope===draft.rope
    : p.kind==="gqa" && p.d===draft.d && Math.min(t.tp,p.h)===heads;
  const fullGroup=sameLayout && t.dtype==="bf16" && t.dcp===1 && !draft.window && !t.kvpp
    ? groups.find(g=>g.stage===stage && g.id===0) : null;
  const component=draftLabel(draft,draft.layers,!!draft.window);
  if (fullGroup) {
    fullGroup.bytes+=value;
    describeGroup(fullGroup,[...fullGroup.components,component]);
    applyStorePolicy(groups,t);
    return;
  }
  // Native Kimi paired SFA keeps the draft backend's 128-token kernel
  // block. AscendStore elects the target MLA write head for attention.
  if (draft.window) {
    const kernel=draft.blockSize;
    groups.push(describeGroup({stage,id:Math.max(...groups.map(g=>g.id))+1,
      bytes:kernel*draft.layers*elements*bytes, heads:mla(p)?1:heads, dcp:t.dcp, span:kernel,
      family:"default",...draftWindow(draft,t)},[component+"（GQA）"]));
    applyStorePolicy(groups,t);
    return;
  }
  groups.push(describeGroup({stage,id:Math.max(-1,...groups.map(g=>g.id))+1,
    bytes:value,heads,dcp:1,span,blocks:Math.floor(t.T/span),family:"default"},
  [p.kind==="kimi" ? component+"（MLA）" : component]));
  applyStorePolicy(groups,t);
}

export {
  maxTensorParallelSize, maxPrefillContextParallelSize, layouts, kinds, labelDtype, align,
  isV4, mla, stateful, modelCapabilities, sharedAttention, referenceTp, pcpShardsState, parallelSizesUpTo,
  pcpSizesFor, dcpSizesFor, effectiveBlock, blockInputError, mainFormats, formatLabel, indexFormats, supportsDraft,
  lookupMeasure, attentionType, makeGroups, addExternalDraft, groupTitle
};
