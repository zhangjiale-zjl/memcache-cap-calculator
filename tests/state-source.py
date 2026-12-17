"""Feed a mock page pool through the real scheduler, Mamba and AscendStore methods."""
from dataclasses import dataclass
from itertools import count
import json
import math
import sys
from pathlib import Path
from types import SimpleNamespace as Obj
from typing import ClassVar
from kv_source import (
    AscendStoreCoordinator, BoundaryPut, ChunkedTokenDatabase, RequestTracker,
    SingleTypeKVCacheManager, POOL, cdiv, extract, get_reusable_prefix_length,
    get_request_block_hasher, replay_boundaries, _select_block_indices,
)

extract("vllm/v1/kv_cache_interface", "is_mamba_prefill_checkpoint_valid")
extract("vllm/v1/core/sched/scheduler", Scheduler="_mamba_block_aligned_split _clip_prefill_chunk_end")
extract("vllm/v1/core/single_type_kv_cache_manager",
        MambaManager="Params reachable_block_mask allocate_new_blocks _relocate_speculative_block "
                     "_is_prefill_chunk _select_prefill_checkpoint prepare_prefill_checkpoint "
                     "cache_blocks _cache_partial_tail_block _record_cached_boundary")
extract(POOL + "pool_scheduler", BaseKVPoolScheduler="_handle_boundary_state_offloads")
extract(POOL + "layerwise/pool_worker", LayerwiseKVPoolWorker="_compute_reachable_store_masks")
extract("vllm/model_executor/layers/mamba/mamba_utils",
        MambaStateShapeCalculator="_orient_conv_shape gated_delta_net_state_shape kda_state_shape short_conv_state_shape")
extract("vllm_ascend/models/glm5next/cache_config", "_is_glm5_next_spec", "_group_glm5_next_mamba_layer_names")
extract("vllm_ascend/models/glm5next/kv_cache", "get_kpool_tail_ring_capacity")
extract(POOL + "pool_keys", "KeyMetadata", "PoolKey")
extract(POOL + "kv_transfer", "key_head_or_tp_rank", "group_lookup_key_coordinates")
KeyHeadMode = Obj(TP_PCP_IDX="flat", TP_RANK="tp", PCP_TP_IDX="owner")
NULL_BLOCK_ID = 0
RID = "request"


def divide(dim, size):
    assert dim % size == 0
    return dim // size


def is_conv_state_dim_first():
    return False


class Pages:
    def __init__(self, unit, lookahead):
        self.hash_block_size = unit
        self.num_hash_lookahead_tokens = lookahead
        self.ids = count(1)

    def get_new_blocks(self, n):
        return [Obj(block_id=next(self.ids), is_null=False, block_hash=None, block_hash_num_tokens=None, ref_cnt=1)
                for _ in range(n)]

    def cache_partial_block(self, request, block, num_tokens, **_):
        if num_tokens // self.hash_block_size > len(request.block_hashes):
            return None
        block.block_hash = request.block_hashes[num_tokens // self.hash_block_size - 1]
        block.block_hash_num_tokens = num_tokens
        return block.block_hash

    def cache_full_blocks(self, request, blocks, num_cached_blocks, num_full_blocks, block_size, block_mask, **_):
        for i in range(num_cached_blocks, num_full_blocks):
            if not blocks[i].is_null and (block_mask is None or block_mask[i-num_cached_blocks]):
                self.cache_partial_block(request, blocks[i], (i+1)*block_size)

    @staticmethod
    def move_block_hashes(source, dest):
        dest.block_hash, source.block_hash = source.block_hash, None
        dest.block_hash_num_tokens, source.block_hash_num_tokens = source.block_hash_num_tokens, None


def simulate(c):
    length, block, budget = c["length"], c["block"], c["budget"]
    grid, alignment, unit = c.get("grid", block), c.get("alignment", block), c.get("hashBlock", block)
    interval, lookahead, gva = c.get("interval", 0), c.get("lookahead", 0), c.get("layerwise", False)
    internal, partial = c.get("internalAlignment"), c.get("partial", False)
    hit_unit = unit if partial else alignment
    shared = partial and c.get("sharedCheckpoint", False)
    sc = Obj(cache_config=Obj(block_size=grid), block_size=alignment, hash_block_size=unit,
             scheduler_config=Obj(long_prefill_token_threshold=0), max_num_scheduled_tokens=budget,
             mamba_partial_cache_hit=partial, mamba_has_prefill_checkpoint_blocks=bool(internal),
             mamba_prefill_checkpoint_alignment=internal, mamba_shared_prefix_checkpoint=shared,
             num_hash_lookahead_tokens=lookahead, num_prefill_lookahead=c.get("prefillLookahead", lookahead),
             prefill_chunk_alignment=1)
    tokens = list(range(length))
    req = Obj(request_id=RID, num_tokens=length, num_prompt_tokens=length, num_computed_tokens=c.get("start",0),
              shared_prefix_boundary=c.get("junction",0), block_hashes=[], mm_features=[],
              all_token_ids=tokens, _all_token_ids=tokens)
    req.block_hashes = get_request_block_hasher(unit, hash, lookahead)(req)
    m = MambaManager()
    cfg = Obj(params=MambaManager.Params(enable_prefix_caching=True))
    m.__dict__.update(prefix_caching=True, block_size=block, group_block_size=block, manager_config=cfg,
        kv_cache_group_id=0, req_to_blocks={RID:[]}, last_state_block_idx={}, num_cached_block={},
        num_speculative_blocks=0, _partial_hit_reqs={}, _allocated_block_reqs=set(), _pending_cow_copies=[],
        _null_block=Obj(is_null=True, block_id=0), block_pool=Pages(unit,lookahead),
        has_prefill_checkpoint_blocks=bool(internal), prefill_checkpoint_alignment=internal,
        cache_hit_alignment_tokens=hit_unit, dcp_world_size=1, shared_prefix_checkpoint=shared,
        _pending_boundary_state_offloads=[], _pending_prefill_checkpoints={}, _producer_partial_tail_reqs={},
        _record_tip=lambda *_: None, _mid_block_states={})
    coord = AscendStoreCoordinator()
    coord.__dict__.update(cacheable_group_ids=[0], group_effective_specs=[Obj(block_size=block)],
        kv_cache_groups=[Obj(manager_cls=MambaManager, manager_config=cfg)], group_effective_block_sizes=[block],
        group_cache_families=["default"], enable_partial_hash_hits=partial and not gva, mamba_group_ids={0},
        lcm_block_size=alignment, hash_block_size=unit, num_hash_lookahead_tokens=lookahead,
        retention_interval=interval, _cached_reachable_masks=coord._reachable_masks)
    db = ChunkedTokenDatabase()
    db.cache_coordinator, db.hash_block_size, db.get_block_size = coord, unit, lambda _:block
    tracker = Obj(last_block_gva=None, prefill_end_tokens=length, num_saved_tokens=0, partial_tail_sent=False)
    worker = Obj(cache_coordinator=coord, cache_transfer_granularity=alignment, group_uses_align_state=[True],
                 grouped_block_size=[block], layerwise_offload=False, can_put=True, token_database=coord,
                 _get_continuation_window_pages=lambda *_:[], _request_trackers={RID:tracker},
                 _unfinished_requests={RID:(req,[])})
    ends, kept, puts = [], set(), set()
    while req.num_computed_tokens < length:
        start = req.num_computed_tokens
        step = Scheduler._mamba_block_aligned_split(sc,req,min(length-start,budget))
        step = Scheduler._clip_prefill_chunk_end(sc,req,start,step)
        assert step > 0, c
        end = start+step
        ends.append(end)
        m.allocate_new_blocks(RID,end,end)
        m.prepare_prefill_checkpoint(req,start,end,length,retention_interval=interval)
        m.cache_blocks(req,end,interval,replay_boundaries=replay_boundaries(length,lookahead))
        tracker.token_len = end
        decision = RequestTracker.plan_save(tracker, alignment, len(req.block_hashes), hash_block_size=unit,
                                            enable_partial_hash_hits=coord.enable_partial_hash_hits)
        pages = [p.block_id for p in m.req_to_blocks[RID]]
        job = Obj(req_id=RID, can_save=True, block_ids_by_group=[pages], transfer=Obj(block_ids_by_group_np=None),
                  num_prompt_tokens=length, target_token_len=end, save_end_token=decision.save_end_token,
                  boundary_puts=[])
        offers = [(gid,p.block_id,pos) for _,gid,p,pos in m._pending_boundary_state_offloads]
        kept.update(pos for _,_,pos in offers)
        m._pending_boundary_state_offloads.clear()
        if not gva and offers:
            BaseKVPoolScheduler._handle_boundary_state_offloads(worker,{RID:offers},Obj(requests=[job]))
            puts.update(p.num_tokens for p in job.boundary_puts)
        if not decision.skip_save and job.save_end_token:
            if gva:
                masks = LayerwiseKVPoolWorker._compute_reachable_store_masks(worker,job)
                selected = _select_block_indices(tracker.num_saved_tokens//block,job.save_end_token//block,masks[0])
                puts.update((i+1)*block for i in selected)
            else:
                mask = coord.store_mask(job.save_end_token,length)[0]
                chunks = db._iter_token_chunks(job.save_end_token, req.block_hashes,block_ids=pages,
                                               skip_null_blocks=True,chunk_mask=mask)
                puts.update(j for _,j,_,page in chunks if page>0)
            tracker.num_saved_tokens=job.save_end_token
        req.num_computed_tokens=end
    return dict(ends=ends,stored=sorted(puts),retained=sorted(kept),hashes=len(req.block_hashes))


def extract_layer_index(name):
    return int(name)


BF16, FP32, PAGE, TP = 2, 4, 4096, 8
DEFAULT_LENGTH, BATCH, TEST_BLOCK = 32768, 8192, 1024
SWA_BLOCK, DRAFT_WINDOW, DRAFT_TOKEN_COUNT = 128, 2048, 3


def glm_profiles(models):
    """Exercise the official GLM page planner with CPU shape and dtype stubs."""
    scope = globals()
    model = next(m for m in models if m["kind"] == "glmHybrid")
    scope.update(torch=Obj(float32=FP32,bfloat16=BF16), SFA_QSFA_TILE_SIZE=128,
                 STR_DTYPE_TO_TORCH_DTYPE={"int8":1,"fp8":1,"bf16":BF16},
                 get_dtype_size=lambda dtype:dtype,
                 MambaModelConfig=Obj(verify_and_update_config=lambda _:None),
                 logger=Obj(debug=lambda *_:None, info=lambda *_:None))
    extract("vllm_ascend/attention/utils", "get_sfa_qsfa_packed_head_dim")
    extract("vllm_ascend/patch/platform/patch_mamba_config", "_get_sparse_index_kpool",
            "_using_kv_store", "_using_sparse_sfa_c8", "verify_and_update_config")
    sys.modules["vllm_ascend.attention.utils"]=Obj(get_sfa_qsfa_packed_head_dim=get_sfa_qsfa_packed_head_dim)
    sys.modules["vllm_ascend.utils"]=Obj(model_uses_sfa_sparse=lambda _:False,model_uses_kpool_indexer=lambda _:True)
    cfg=Obj(use_mla=True, architecture="glm5_next", get_num_kv_heads=lambda _:1,
            hf_text_config=Obj(index_topk=True,index_kpool=model["ratio"],kv_lora_rank=model["latent"],
                               qk_rope_head_dim=model["rope"]))
    results=[]
    for profile in model["poolProfiles"]:
        tp,pcp=profile["tp"],profile.get("pcp",1)
        width=profile["tokens"]
        shape=MambaStateShapeCalculator.kda_state_shape(tp*pcp,model["kh"],model["kd"],
                                                        conv_kernel_size=model["kernel"],num_spec=width)
        dtypes=(BF16,profile.get("ssm",FP32))
        impl=Obj(get_mamba_state_shape_from_config=lambda _:shape,get_mamba_state_dtype_from_config=lambda _:dtypes)
        scope["ModelRegistry"]=Obj(resolve_model_cls=lambda *args,**kwargs:(impl,None))
        cache=Obj(block_size=profile.get("block",128),mamba_block_size=None,cache_dtype=profile.get("dtype","bf16"),
                  mamba_page_size_padded=None,enable_prefix_caching=True)
        runtime=Obj(model_config=cfg,cache_config=cache,parallel_config=Obj(),
                    kv_transfer_config=Obj(kv_connector="AscendStoreConnector"),
                    scheduler_config=Obj(disable_hybrid_kv_cache_manager=False),
                    speculative_config=Obj(num_speculative_tokens=width))
        verify_and_update_config.__func__(None,runtime)
        assert cache.block_size==cache.mamba_block_size
        rows=group_lookup_key_coordinates(KeyHeadMode.TP_PCP_IDX,tp,pcp,1)
        trace=simulate(dict(length=DEFAULT_LENGTH,block=cache.block_size,budget=profile["budget"],
                            lookahead=1,interval=profile.get("retention",0),layerwise=profile.get("lw",0)))
        results.append([cache.block_size,get_kpool_tail_ring_capacity(runtime,model["ratio"]),
                        len(rows),[math.prod(s)*d for s,d in zip(shape,dtypes)],trace["stored"]])
    return results


def reference_layout(model, speculative):
    """PP1 reference from input model geometry and the upstream shape functions."""
    draft = model["speculative"] if speculative else None
    mtp = bool(draft and draft["method"] == "mtp")
    k = draft["tokens"] if draft else 0
    layers = model["full"]
    recurrent = [i for i in range(model["L"]) if i not in layers]
    shapes = MambaStateShapeCalculator
    kv_heads = max(1, model["h"]//TP)
    if "latent" in model:
        dims = shapes.kda_state_shape(TP, model["vh"], model["vd"],
                                      conv_kernel_size=model["kernel"], num_spec=k)
        kv_row = (model["latent"]+model["rope"])*BF16
        heads = 1
    else:
        dims = shapes.gated_delta_net_state_shape(TP, model["kh"], model["vh"], model["kd"],
                                                  model["vd"], model["kernel"], k)
        kv_row = kv_heads*model["d"]*BF16*2
        heads = min(TP, model["h"])
    size = sum(math.prod(shape)*dtype for shape, dtype in zip(dims, (BF16, FP32)))
    block = TEST_BLOCK*cdiv(size, TEST_BLOCK*kv_row)
    if model["kind"] == "glmHybrid":
        assert size <= TEST_BLOCK*kv_row
    fine = draft and draft.get("window")
    unit = SWA_BLOCK if fine else block
    trace = simulate(dict(length=DEFAULT_LENGTH, block=block, budget=BATCH, interval=0,
                          grid=unit, hashBlock=unit, partial=bool(fine), lookahead=int(mtp)))
    index = model.get("indexDim",0)*BF16//model.get("ratio",1)
    values = (len(layers)+int(mtp))*(kv_row+index)
    if draft and draft.get("latent"):
        values += draft["layers"]*(draft["latent"]+draft["rope"])*BF16
    name = "GLM-5.3-Flash-w8a8" if model["kind"]=="glmHybrid" else model["name"]
    result = []

    def row(group, value, keys):
        metadata = KeyMetadata(name, 0, 0, 0, group)
        key = PoolKey(metadata, "0"*64).to_string()
        result.append([group, value, cdiv(value, PAGE)*PAGE, keys, len(key.encode())])

    hist = trace["hashes"]//(block//unit)
    if fine:
        from kv_source import simulate as simulate_history
        endpoints, _ = simulate_history([DEFAULT_LENGTH,block,0,block,0,0,False,0,BATCH,False,0,unit])
        hist = len(endpoints)
    row(0, block*values, hist*heads)
    if model["kind"] == "glmHybrid":
        owners = {str(i): Obj(model_version="glm5_next") for i in layers}
        states = {str(i): Obj() for i in recurrent}
        splits = _group_glm5_next_mamba_layer_names(owners | states, states)
        first = 2
    else:
        width = len(layers)+(draft["layers"] if draft and draft.get("latent") else int(mtp))
        n = cdiv(len(recurrent), width)
        splits = [recurrent[i::n] for i in range(n)]
        first = 1
    for i, split in enumerate(splits, first):
        row(i, len(split)*size, TP*len(trace["stored"]))
    if model.get("ple"):
        conv = 1+(model["pleKernel"]-1)*model["dilation"]
        shape, = shapes.short_conv_state_shape(1,model["pleChannels"],conv,k)
        row(len(splits)+2,math.prod(shape)*BF16,TP*len(trace["stored"]))
    if fine:
        window, _ = simulate_history([DEFAULT_LENGTH,unit,DRAFT_WINDOW,block,0,0,False,
                                      DRAFT_TOKEN_COUNT,BATCH,False,0,unit])
        row(len(splits)+1,draft["layers"]*unit*2*draft["d"]*(draft["h"]//TP)*BF16,len(window))
    return result


if __name__ == "__main__":
    if "--layouts" in sys.argv:
        models=json.loads((Path(__file__).resolve().parents[1]/"src/kv-cache/models.json").read_text(encoding="utf8"))
        layouts={m["name"]:{s: reference_layout(m,s=="draft") for s in ("base","draft")}
                 for m in models if "kernel" in m}
        print(json.dumps(dict(layouts=layouts,profiles=glm_profiles(models))))
    else:
        print(json.dumps([simulate(case) for case in json.load(sys.stdin)]))
