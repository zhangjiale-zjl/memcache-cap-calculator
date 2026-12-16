const maxTensorParallelSize = 16;
const maxPrefillContextParallelSize = 16;
const layouts = {
  "Qwen3-32B":{tp:2,model:"Qwen3-32B-W8A8"}, "MiniMax-M2.5":{tp:8,model:"MiniMax-M2.5-w8a8-QuaRot"},
  "GLM-5.1":{tp:8,dcp:8,model:"GLM-5.1-w4a8"}, "GLM-5.2":{tp:8,model:"GLM-5.2-w4a8"},
  "GLM-5.3-Flash":{tp:8,method:"mtp",k:3,b:640,model:"GLM-5.3-Flash-w8a8",basis:"mc-glm53-basis"},
  "DeepSeek-V4-Flash":{tp:8,method:"mtp",k:1,model:"DeepSeek-V4-Flash-w8a8-mtp",index:"int8",basis:"mc-deepseek-basis"},
  "DeepSeek-V4.1-Flash":{tp:8,method:"dspark",k:5,model:"DeepSeek-V4.1-Flash-w8a8",index:"int8",basis:"mc-deepseek41-basis"}
};
const pp2={...layouts["GLM-5.3-Flash"],tp:4,pp:2,b:1152,cp:3,basis:"mc-glm53-pp2-basis"};
const kinds={gqa:"GQA / MHA",mla:"共享 MLA",sfa:"MLA + Indexer",gdn:"GQA + GDN",qsa:"QSA + GDN + PLE",
  kimi:"MLA + KDA",kimiSfa:"SFA + KDA",glmHybrid:"MLA/KPool + KDA",v4:"压缩 MLA + 滑窗",v41:"共享源层 MLA + 滑窗",msa:"GQA + MSA Indexer"};
const methodLabels={mtp:"MTP",dspark:"DSpark",eagle3:"EAGLE3",dflash:"DFlash"};
const stateLabels={gdn:"GDN",qsa:"GDN",kimi:"KDA",kimiSfa:"KDA",glmHybrid:"KDA"};
const indexLabels={glmHybrid:"KPool",msa:"MSA Indexer"};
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
    const matrixRow=p.caps[format==="packed" ? "950DT" : "A3"];
    if(matrixRow) {
      result.tp=matrixRow.tp;
      result.pcp=matrixRow.pcp;
    }
  }
  return result;
}
function sharedAttention(p) {return p.kind==="mla" || p.kind==="sfa";}
function referenceTp(p) {return Math.min(maxTensorParallelSize,layouts[p.name]?.tp ?? p.tutorialTp ?? 1);}
function pcpShardsState(p) {return ["glmHybrid","kimi","kimiSfa","qsa"].includes(p.kind);}
function pcpSizesFor(p, tp, caps, layerwise) {
  if (layerwise || caps.pcp === "no") return [1];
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
function fullRow(p,t) {
  if (isV4(p)) {
    if(t.dtype==="tq")return p.d/2+2;
    if(t.dtype==="packed")return p.kind==="v41"?320:608;
    return p.d*2;
  }
  if (mla(p)) {
    if(t.dtype==="tq")return p.latent/2+2*p.rope+2;
    return ["int8","fp8"].includes(t.dtype)?p.latent+2*p.rope+4*p.latent/128
      :(p.latent+p.rope)*2;
  }
  const count=2*Math.max(1,p.h/t.tp)*p.d;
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
function stateSize(p,t) {
  if(!stateful(p)) return 0;
  const slots=p.kernel-1+t.k;
  return (slots*(2*p.kh*p.kd+p.vh*p.vd)*p.convBytes+p.vh*p.kd*p.vd*t.ssm)/stateShards(p,t);
}
function effectiveBlock(p,t,requested) {
  if(!stateful(p) || !Number.isSafeInteger(requested) || requested<=0) return requested;
  const pleBytes=p.kind==="qsa" ? p.pleChannels*((p.pleKernel-1)*p.dilation+t.k)*2 : 0;
  const stateBytes=Math.max(stateSize(p,t),pleBytes);
  // The MXFP8 planner sizes the payload row; the external KV also stores separate scales.
  const rowBytes=t.dtype==="mxfp8" ? 2*Math.max(1,p.h/t.tp)*p.d : fullRow(p,t);
  const minTokens=Math.ceil(stateBytes/rowBytes);
  if(p.kind==="glmHybrid"){
    // Packed KPool uses the smallest aligned page that covers one KDA state.
    const packed=["int8","fp8"].includes(t.dtype);
    return align(packed ? minTokens : Math.max(requested,minTokens),128);
  }
  const kernel=t.dtype==="mxfp8" ? 512 : 128;
  const page=align(minTokens,Math.max(kernel,requested));
  return align(page,kernel);
}
function blockInputError(p,t,requested) {
  if(!Number.isSafeInteger(requested) || requested<1) return "block_size 请输入正整数（token）。";
  if(isV4(p) && ![32,64,128].includes(requested)) return "该 DeepSeek V4 布局支持的 block_size 为 32、64 或 128 token。";
  if(t.dtype==="mxfp8" && requested%512!==0) return "MXFP8 KV 的 block_size 需要是 512 的正整数倍，可填写 512。";
  if(!Number.isSafeInteger(t.block)) return "有效块长超出可精确计算的整数范围。";
  return "";
}
function mainFormats(p) {
  if (p.kind === "v41") return ["bf16","packed"];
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
  }
  return labelDtype[value] || value;
}
function indexFormats(p, format) {
  if (!p.indexDim) return ["none"];
  if (p.kind === "v41") return [format === "packed" ? "li4" : "int8"];
  if (p.kind === "v4") return [["packed","bf16_state8"].includes(format) ? "fp8" : "int8"];
  if (p.kind === "msa") return [format];
  if (p.kind === "sfa") return ["bf16","fp16","int8","fp8","li4"];
  if (["glmHybrid","kimiSfa"].includes(p.kind)) return ["bf16","fp16","int8","fp8"];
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
  const base=layouts[p.name];if(!base||t.dtype!=="bf16"||t.pcp!==1||t.kvpp||t.lw||t.method!==(base.method||"none")||t.k!==(base.k||0)||t.idx!==(base.index||(p.indexDim?"bf16":"none"))||(stateful(p)&&t.ssm!==4))return null;
  const found=[base,...(p.kind==="glmHybrid"?[pp2]:[])].find(v=>t.tp===v.tp&&t.pp===(v.pp||1)&&t.dcp===(v.dcp||1)&&t.block===(v.b||128));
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
  const groupWidth=(counts,min)=>{let best=min,cost=Infinity;for(let w=min;w<=Math.max(...counts);w++){const pad=counts.reduce((s,n)=>s+align(n,w)-n,0);if(pad<=cost){cost=pad;best=w;}}return best;};
  const mainRow=fullRow(p,t),index=indexRow(p,t),hParts=mla(p)||isV4(p)?1:Math.min(t.tp,p.h);
  const dLayers=draft?.layers || 0;
  if(isV4(p)){
    const active=range(p.L),swa=[...active,...range(dLayers).map(i=>p.L+i)];
    const list4=active.filter(i=>p.ratios[i]===4),list128=active.filter(i=>p.ratios[i]===128);
    const gw=groupWidth([list4.length,list128.length,swa.length,list4.length,list128.length],Math.max(1,list4.length));
    const stacks=p.kind==="v4"?stripe(swa,Math.ceil(swa.length/gw)):
      range(Math.ceil(active.length/p.owners.length)).map(i=>active.slice(i*p.owners.length,(i+1)*p.owners.length));
    for(const s of stages){
      const ds={...s,end:s.end===p.L?s.end+dLayers:s.end};
      if(p.kind==="v41"){
        const own=new Set(local(p.owners,s));
        for(let layer=s.start;layer<p.L;layer++){
          if(!p.ratios[layer])continue;
          const upstream=p.owners.filter(i=>i<=layer).at(-1);
          if(upstream!=null&&upstream<s.start)own.add(upstream);
        }
        const candidateBytes=t.dtype==="packed"&&own.has(p.candidate)?B*68:0;
        const long=[...own].reduce((sum,i)=>sum+B/p.ratios[i]*(mainRow+index),0)+candidateBytes;
        const hasIndex=(own.size>0 && index>0) || candidateBytes>0;
        shape(s.stage,0,["长程 MLA",hasIndex && "压缩索引"],long,B);
        stacks.forEach((ids,i)=>shape(s.stage,i+2,["主模型滑动窗口 KV"],local(ids,s).length*B*(t.dtype==="packed"?544:1024),B,1,1,prefixBlocks(B),{family:"c1"}));
        if(ds.end>p.L)shape(s.stage,2+stacks.length,[draftLabel(draft,dLayers,true)],dLayers*B*(t.dtype==="packed"?544:1024),B,1,1,prefixBlocks(B),{family:"c1"});
      }else{
        const c4=local(list4,s).length,c128=local(list128,s).length,keep=p.window/B,c128Span=B/(["packed","bf16_state8"].includes(t.dtype)?8:4);
        shape(s.stage,0,["C4 MLA",index>0 && "Indexer"],c4*B*(mainRow+index),4*B);
        shape(s.stage,1,["C128 MLA"],c128*B*(t.dtype==="tq"?1024:mainRow),128*B);
        stacks.forEach((ids,i)=>{
          const layers=local(ids,ds);
          const draftCount=layers.filter(layer=>layer>=p.L).length;
          const hasTarget=layers.length>draftCount;
          const parts=[hasTarget && "滑动窗口 KV",draftCount>0 && draftLabel(draft,draftCount,!hasTarget)];
          shape(s.stage,i+2,parts,layers.length*B*(t.dtype==="packed"?608:1024),B,1,1,Math.min(prefixBlocks(B),3*keep),{family:"c1"});
        });
        shape(s.stage,2+stacks.length,["C4 压缩器状态"],c4*(B/16)*(2048+512)*4,B/16,1,1,Math.min(prefixBlocks(B/16),2*keep),{family:"c1"});
        shape(s.stage,3+stacks.length,["C128 压缩器状态"],c128*c128Span*1024*4,c128Span,1,1,Math.min(prefixBlocks(c128Span),Math.ceil(256/c128Span)),{family:"c1"});
      }
    }
    return list;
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
    rsets.forEach((set,i)=>{
      const count=local(set,s).length;
      const checks=Math.min(prefixBlocks(B),Math.ceil(t.T/32768*t.checkpoints));
      shape(s.stage,i+(p.kind==="glmHybrid"?2:1),[layeredLabel(stateLabels[p.kind],count)],count*stateSize(p,t),B,shard,1,checks,{checkpointed:true});
    });
    if(p.kind==="qsa"){
      const count=local(p.ple,s).length, span=(p.pleKernel-1)*p.dilation+t.k;
      shape(s.stage,rsets.length+2,[layeredLabel("PLE 卷积状态",count)],count*p.pleChannels*span*2,B,1,1,Math.min(prefixBlocks(B),Math.ceil(t.T/32768*t.checkpoints)),{checkpointed:true});
    }
    if(p.kind==="msa"&&draft&&last){
      const span=draft.window||t.T,heads=Math.min(t.tp,draft.h);
      shape(s.stage,1,[draftLabel(draft,dLayers,draft.type==="draftWindow")],dLayers*B*Math.max(1,draft.h/t.tp)*draft.d*2*2,B,heads,1,Math.min(prefixBlocks(B),Math.ceil(span/B)));
    }
  }
  return list;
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
  const component=draftLabel(draft,draft.layers);
  if (fullGroup) {
    fullGroup.bytes+=value;
    describeGroup(fullGroup,[...fullGroup.components,component]);
    return;
  }
  const blocks=Math.floor(t.T/span);
  const kept=draft.window ? Math.min(blocks,Math.ceil(draft.window/span)) : blocks;
  groups.push(describeGroup({stage,id:Math.max(-1,...groups.map(g=>g.id))+1,
    bytes:value,heads,dcp:1,span,blocks:kept,family:"default"},[component]));
}

export {
  maxTensorParallelSize, maxPrefillContextParallelSize, layouts, pp2, kinds, labelDtype, align,
  isV4, mla, stateful, modelCapabilities, sharedAttention, referenceTp, pcpShardsState, parallelSizesUpTo,
  dcpSizesFor, effectiveBlock, blockInputError, mainFormats, formatLabel, indexFormats, supportsDraft,
  lookupMeasure, attentionType, makeGroups, addExternalDraft, groupTitle
};
