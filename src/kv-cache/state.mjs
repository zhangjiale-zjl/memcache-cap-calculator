// Scheduler endpoints, locally reusable states and connector PUTs are distinct.
// Positions are exclusive token ends. A detached page is keyed by its exact hash.
const defaultBatchTokens = 8192;
const bytesPerBf16 = 2;
const queryAndKey = 2;
const kdaGates = 3;
const roundBoundary = (n, unit) => Math.floor(n / unit) * unit;

export function recurrentShape(p,t,shards) {
  const kda = p.latent != null;
  const slots = p.kernel - 1 + t.k;
  const channels = kda ? kdaGates*p.kh*p.kd : queryAndKey*p.kh*p.kd + p.vh*p.vd;
  const matrix = kda ? p.kh*p.kd*p.kd : p.vh*p.vd*p.kd;
  const conv = slots * channels / shards * p.convBytes;
  const temporal = matrix / shards * t.ssm;
  return {slots, conv, temporal, bytes:conv+temporal};
}

export function pleStateBytes(p,t) {
  const slots=(p.pleKernel-1)*p.dilation+t.k;
  return slots*p.pleChannels*bytesPerBf16;
}

// Represent even a one-token budget by runs, without materializing T entries.
function appendSteps(runs,first,step,count=1) {
  const last=runs.at(-1);
  if(last && last.step===step && last.first+last.count*step===first) last.count+=count;
  else runs.push({first,step,count});
}

export function stateSchedule(config) {
  const {length,block,grid=block,alignment=block,hashBlock=block,budget=defaultBatchTokens,
    interval=0,lookahead=0,prefillLookahead=lookahead,layerwise=false,internalAlignment=0,
    start=0,junction=0,sharedCheckpoint=false,partial=false}=config;
  if(!Number.isSafeInteger(budget)||budget<1) throw Error("max-num-batched-tokens 请输入正整数，可输入 8K。");
  if(!Number.isSafeInteger(hashBlock)||hashBlock<1||block%hashBlock||grid%hashBlock)
    throw Error("prefix_match_unit 必须整除所有可入池组的块跨度。");
  if(interval!==0 && interval!==null) throw Error("含循环状态的缓存布局仅支持保留间隔 0 或 None。");
  const hitUnit=partial ? hashBlock : alignment;
  const reusable=Math.max(0,length-Math.max(1,lookahead));
  const prompt=roundBoundary(reusable,hitUnit);
  const last=roundBoundary(reusable,grid);
  const fork=sharedCheckpoint && partial ? junction : roundBoundary(junction,grid);
  const hashEnd=roundBoundary(Math.max(0,length-lookahead),hashBlock);
  const fullEnd=roundBoundary(hashEnd,alignment);
  const replay=[reusable,length];
  const reachable=(position,unit)=>roundBoundary(roundBoundary(position,unit),block);
  const localBoundaries=new Set([...replay,junction].map(pos=>reachable(pos,hitUnit)));
  const poolBoundaries=new Set(replay.map(pos=>reachable(pos,alignment)));
  const runs=[], normal=[], extra=[], retained=new Set(), stored=new Set();
  const livePages=new Set();
  const internalValid=(from,to,pos)=>internalAlignment>0 && from%hashBlock===0 &&
    pos>=from+hashBlock && pos<to && (pos-from)%internalAlignment===0;
  let pos=start;
  while(pos<length){
    const end=pos+Math.min(budget,length-pos);
    const inside=end===length && internalValid(pos,end,prompt>pos?prompt:last);
    const next=roundBoundary(pos,grid)+grid;
    let cut=end;
    if(end<length && (next<=end || grid<=budget)) cut=roundBoundary(end,grid);
    if(!inside){
      if(pos%grid)cut=Math.min(cut,next);
      if(last>pos)cut=Math.min(cut,last);
      if(partial && prompt>last && prompt>pos)cut=Math.min(cut,prompt);
    }
    if(pos<junction && junction<cut && fork>pos)cut=Math.min(cut,fork);
    if(cut<length)cut=Math.min(cut,length-prefillLookahead);
    if(cut<=pos)throw Error("当前分段无法前进，请增大 max-num-batched-tokens。");

    // Private running state can span many short forwards before a cacheable stop.
    if(budget<grid && cut===end && end<next && !internalAlignment){
      const stop=Math.min(next,last>pos?last:length,prompt>pos?prompt:length,
        fork>pos?fork:length,length);
      const n=Math.floor((stop-pos-1)/budget);
      if(n>0){
        appendSteps(runs,end,budget,n);
        pos+=n*budget;
        continue;
      }
    }
    appendSteps(runs,cut,cut-pos);
    // The append-only GVA table keeps the last allocated slot of each
    // step. Its physical boundary can differ from the scheduled endpoint.
    if(layerwise) livePages.add(Math.ceil(cut/block)*block);
    // A backend supporting exports may detach one checkpoint per forward.
    const candidate=interval===null ? roundBoundary(cut-Math.max(1,lookahead),block) : 0;
    const detached=Math.max(internalValid(pos,cut,prompt)?prompt:0,
      internalValid(pos,cut,candidate)?candidate:0);
    if(detached && detached<=hashEnd){
      extra.push(detached);
      retained.add(detached);
      if(!layerwise)stored.add(detached);
    }
    if(cut%block===0){
      normal.push(cut);
      if(cut<=hashEnd){
        const kept=interval===null||localBoundaries.has(cut);
        if(kept)retained.add(cut);
        // Bulk consumes Core boundary hand-offs. GVA reads the live table
        // and forces an aligned intermediate endpoint even under R=0.
        if(!layerwise && kept)stored.add(cut);
        if(layerwise && cut<length && cut%alignment===0)stored.add(cut);
      }
    }else if(cut===prompt || (sharedCheckpoint && partial && cut===junction)){
      extra.push(cut);
      retained.add(cut);
      // The next forward copies the partial producer state before overwrite.
      if(!layerwise && cut<length)stored.add(cut);
    }
    pos=cut;
  }
  for(const page of livePages){
    if(page<=fullEnd && (interval===null||poolBoundaries.has(page)))stored.add(page);
  }
  const generated=[...normal,...extra].sort((a,b)=>a-b);
  const result={config, runs, hashBlock, alignment, lookahead, budget, prompt, fullEnd,
    normal, extra, generated, retained:[...retained], stored:[...stored].sort((a,b)=>a-b),
    runningEnd:length};
  result.localOnly=generated.filter(end=>!stored.has(end));
  const exported=new Set(generated);
  result.pageOnly=result.stored.filter(end=>!exported.has(end));
  return result;
}

export function statePrefixCount(positions,end) {
  let lo=0,hi=positions.length;
  while(lo<hi){
    const mid=lo+((hi-lo)>>>1);
    if(positions[mid]<=end)lo=mid+1;
    else hi=mid;
  }
  return lo;
}

// All members of a prefix class first share a cold request. When a fork
// becomes known, only that class's next schedule and its steady suffix differ.
export function stateDataset(plan,prefix,requests,classes) {
  const {stored,lookahead,config}=plan;
  const end=Math.max(0,prefix-lookahead);
  const shared=statePrefixCount(stored,end);
  const repeats=requests-classes;
  if(!config.resume || !repeats || prefix===config.length) {
    return {shared, count:classes*BigInt(stored.length)+repeats*BigInt(stored.length-shared)};
  }
  const junction=roundBoundary(end,config.partial?plan.hashBlock:plan.alignment);
  const fork=config.sharedCheckpoint && config.partial ? junction : roundBoundary(junction,config.grid);
  const from=plan.retained[statePrefixCount(plan.retained,junction)-1]??0;
  const second=stateSchedule({...config,start:from,junction:from<junction?junction:0});
  const seen=new Set(stored.slice(0,shared));
  const secondShared=statePrefixCount(second.stored,end);
  const added=second.stored.slice(0,secondShared).filter(x=>!seen.has(x)).length;
  const warmed=repeats<classes?repeats:classes;
  const steady=from<fork && second.retained.includes(fork)
    ? stateSchedule({...config,start:fork}) : second;
  const suffix=steady.stored.length-statePrefixCount(steady.stored,end);
  const count=classes*BigInt(stored.length)+warmed*BigInt(second.stored.length-secondShared+added)
    +(repeats-warmed)*BigInt(suffix);
  return {shared, count, from, junction, added, second, steady};
}
