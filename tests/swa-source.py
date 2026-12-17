"""Compare SWA PUTs using the upstream scheduler and connector helpers."""
import json
import sys
from types import SimpleNamespace as Obj

from kv_source import ExternalCachedBlockPool, SlidingWindowManager, simulate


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
