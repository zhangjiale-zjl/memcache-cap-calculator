"""Run the pinned upstream CPU paths against synthetic groups without importing torch."""
import ast
import __future__
import inspect
import json
import math
import subprocess
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from itertools import compress
from pathlib import Path
from types import SimpleNamespace as Obj
from typing import NamedTuple, cast

ASCEND = "fca2d78ad773a59c9cb11b682373ba5da62c4501"
VLLM = "c5e0ae883657bf60ef160c7bbd2f49a244a0fb51"
POOL = "vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/"
ROOT = Path(sys.argv[1])
BlockHash = bytes
np = Obj(ndarray=type("ndarray", (), {}))
logger = Obj(debug=lambda *_: None)
_CACHE_MISSING = object()
_REACHABLE_MASK_KWARGS_CACHE = {}
_REACHABLE_MASK_BASE_KWARGS = frozenset()


def extract(path, *functions, **classes):
    """Compile only named definitions. Both Git objects are fixed, independent of HEAD."""
    ascend = path.startswith("vllm_ascend/")
    repo, rev = ("vllm-ascend", ASCEND) if ascend else ("vllm", VLLM)
    src = subprocess.check_output(["git", "-C", ROOT / repo, "show", f"{rev}:{path}.py"])
    tree = ast.parse(src.decode(), filename=path)
    nodes = {n.name: n for n in tree.body if hasattr(n, "name")}
    defs = [nodes[name] for name in functions]
    for name, methods in classes.items():
        cls = nodes[name]
        members = {n.name: n for n in cls.body if hasattr(n, "name")}
        cls.body = [members[m] for m in methods.split()]
        if name in {"SingleTypeKVCacheManager", "KVPoolScheduler"}:
            cls.bases = []
        cls.decorator_list = []
        defs.append(cls)
    tree.body = defs
    exec(compile(tree, path, "exec", flags=__future__.annotations.compiler_flag), globals())


def cdiv(x, y):
    return -(-x // y)


extract("vllm/v1/kv_cache_interface", "get_reusable_prefix_length")
extract("vllm/v1/core/kv_cache_coordinator", "replay_boundaries")
extract("vllm/v1/core/kv_cache_utils", "get_request_block_hasher", "resolve_block_hashes")
extract("vllm/v1/core/single_type_kv_cache_manager",
        SingleTypeKVCacheManager="Params reachable_block_mask",
        SlidingWindowManager="Params prefix_cacheable sliding_window_reach reachable_block_mask find_longest_cache_hit",
        _TailBackedSlidingWindowManager="Params",
        DFlashSlidingWindowManager="_num_unbacked_leading_blocks reachable_block_mask")
extract(POOL + "cache_config", "infer_cache_transfer_granularity", "get_group_block_size")
extract(POOL + "request_state", "SaveDecision", RequestTracker="plan_save")
extract(POOL + "pool_scheduler", KVPoolScheduler="_partial_tail_non_mamba_puts")
extract(POOL + "coordinator", "_reachable_mask_accepted_kwargs", "_reachable_block_mask",
        "_uses_reachable_mask", ExternalCachedBlockPool="__init__ get_cached_block",
        AscendStoreCoordinator="_manager_layout_args _reachable_masks store_mask")
extract(POOL + "pool_keys", "get_block_hashes", "_LazyGroupedBlockHashList")
extract(POOL + "token_database", ChunkedTokenDatabase="_iter_token_chunks")
extract(POOL + "layerwise/planes/gva", "_select_block_indices")
BoundaryPut = NamedTuple("BoundaryPut", [("group_id", int), ("block_id", int), ("num_tokens", int)])
NULL_BLOCK_ID = 0
KVCacheBlock = Obj
SingleTypeKVCacheManager.supports_fine_grained_hash_lookup = False


# Text-only requests. Keep the real chaining and lookahead, stub the key digest.
def generate_block_hash_extra_keys(*args):
    return None, 0


generate_lookahead_block_hash_extra_keys = generate_block_hash_extra_keys


def token_slice(tokens, start, end):
    return tokens[start:end]


def hash_block_tokens(fn, parent, tokens, extras):
    return fn((parent, tuple(tokens), extras))


def simulate(case):
    length, span, window, alignment, interval, lookahead, bounded, draft, step, gva, prefix, *fine = case
    manager = DFlashSlidingWindowManager if draft else SlidingWindowManager
    kwargs = dict(num_speculative_tokens=draft, max_in_flight_steps=2) if draft else {}
    params = manager.Params(sliding_window=window, bounded_replay=bounded, **kwargs)
    config = Obj(params=params)
    group = Obj(manager_cls=manager, manager_config=config)
    full = Obj(manager_cls=SingleTypeKVCacheManager, manager_config=None)
    groups = [group if window else full, full]
    sizes = [span, alignment]
    ids = [0, 1] if manager.prefix_cacheable(config) else [1]
    coord = AscendStoreCoordinator()
    coord.cacheable_group_ids = ids
    coord.kv_cache_groups = groups
    coord.group_effective_specs = [Obj(block_size=b) for b in sizes]
    coord.group_effective_block_sizes = sizes
    coord.group_cache_families = ["default"] * len(sizes)
    coord.enable_partial_hash_hits = bool(fine)
    coord.mamba_group_ids = set()
    coord.eagle_proof_margin_by_group = {}
    coord.lcm_block_size = math.lcm(*(sizes[i] for i in ids))
    coord.num_hash_lookahead_tokens = lookahead
    coord.retention_interval = interval
    coord._cached_reachable_masks = coord._reachable_masks
    granularity = infer_cache_transfer_granularity(sizes, coord.lcm_block_size, ids)
    database = ChunkedTokenDatabase()
    database.cache_coordinator = coord
    coord.hash_block_size = database.hash_block_size = fine[0] if fine else math.gcd(*sizes)
    database.get_block_size = sizes.__getitem__
    hasher = get_request_block_hasher(database.hash_block_size, hash, lookahead)
    if draft:
        backing = manager()
        backing.tail_tokens = params.tail_tokens
        backing.block_size = span

    def request(suffix):
        tokens = [0] * prefix + [suffix] * (length - prefix)
        hashes = hasher(Obj(block_hashes=[], num_tokens=length, mm_features=[],
                            all_token_ids=tokens, _all_token_ids=tokens))
        tracker = Obj(num_saved_tokens=0, last_block_gva=None, prefill_end_tokens=length, partial_tail_sent=False)
        keys, pages = {}, []
        for end in range(step, length + step, step):
            tracker.token_len = min(end, length)
            if draft:
                start = backing._num_unbacked_leading_blocks(tracker.token_len)
                pages.extend([0] * (start - len(pages)))
            pages.extend(range(len(pages) + 1, cdiv(tracker.token_len, span) + 1))
            decision = RequestTracker.plan_save(tracker, granularity, len(hashes),
                                                hash_block_size=database.hash_block_size, enable_partial_hash_hits=bool(fine))
            if decision.skip_save:
                continue
            stop = decision.save_end_token
            mask = coord.store_mask(stop, length)[0]
            if 0 in ids:
                if gva:
                    selected = _select_block_indices(tracker.num_saved_tokens // span, stop // span, mask)
                    grouped = get_block_hashes(hashes, span, database.hash_block_size)
                    keys.update(((i+1)*span, grouped[i]) for i in selected)
                else:
                    chunks = database._iter_token_chunks(stop, hashes, mask_num=tracker.num_saved_tokens,
                                                         block_ids=pages, skip_null_blocks=True, chunk_mask=mask)
                    keys.update((j, key) for _, j, key, page in chunks if page > 0)
            if decision.publish_partial_tail:
                worker = Obj(cache_coordinator=coord, cacheable_group_ids=[0], grouped_block_size=sizes)
                meta = Obj(boundary_puts=[], publish_partial_tail=True, num_prompt_tokens=length,
                           completed_token_len=tracker.token_len, block_hashes=hashes, block_ids_by_group=[pages])
                for put in KVPoolScheduler._partial_tail_non_mamba_puts(worker, meta):
                    keys[put.num_tokens] = hashes[put.num_tokens // coord.hash_block_size - 1]
            tracker.num_saved_tokens = stop
        return keys

    first, second = request(1), request(2)
    return [sorted(first), len(set(first.values()) & set(second.values()))]


def check_window_hit():
    span, length = 1024, 16384
    config = Obj(params=SlidingWindowManager.Params(sliding_window=4096))
    pool = ExternalCachedBlockPool(span)
    blocks, hit = SlidingWindowManager.find_longest_cache_hit(
        list(range(length // span)), length, [0], pool, span, config, span)
    assert hit == length
    assert [i for i, block in enumerate(blocks[0]) if block.block_id] == [12, 13, 14, 15]
    keys, shared = simulate([length, span, 4096, span, None, 0, False, 0, length, False, length // 2])
    assert len(keys) == 16 and shared == 8


if __name__ == "__main__":
    check_window_hit()
    print(json.dumps([simulate(case) for case in json.load(sys.stdin)]))
