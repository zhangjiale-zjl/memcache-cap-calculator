# KDA 与 GDN 入池容量验收

## 源码与计算范围

2026-12-17 核对两个官方 main 分支。源码对照工具通过 Git 对象读取以下提交。

- [vLLM-Ascend 72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c](https://github.com/vllm-project/vllm-ascend/commit/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c)
- [vLLM 57fde4f96e41f5f6139b168a713f55d8b842bb1a](https://github.com/vllm-project/vllm/commit/57fde4f96e41f5f6139b168a713f55d8b842bb1a)

按一次冷启动 Prefill 计算。开启前缀缓存、分块 Prefill、混合管理与 align，每条请求可独占配置的调度预算。假定无抢占、无淘汰、所有选定 PUT 成功。运行时页、可复用状态和入池状态分别统计。结果用于容量估算，调度竞争或写入失败会影响真实驻留量。

| 核对内容 | 主线实现 |
| --- | --- |
| 调度分段及端点 | [Scheduler._mamba_block_aligned_split、_clip_prefill_chunk_end](https://github.com/vllm-project/vllm/blob/57fde4f96e41f5f6139b168a713f55d8b842bb1a/vllm/v1/core/sched/scheduler.py#L650)、[EngineCore](https://github.com/vllm-project/vllm/blob/57fde4f96e41f5f6139b168a713f55d8b842bb1a/vllm/v1/engine/core.py#L370) |
| 常规状态、额外检查点、局部尾页 | [MambaManager.reachable_block_mask、_select_prefill_checkpoint、prepare_prefill_checkpoint、_cache_partial_tail_block](https://github.com/vllm-project/vllm/blob/57fde4f96e41f5f6139b168a713f55d8b842bb1a/vllm/v1/core/single_type_kv_cache_manager.py#L2300) |
| 哈希与前瞻 | [get_request_block_hasher](https://github.com/vllm-project/vllm/blob/57fde4f96e41f5f6139b168a713f55d8b842bb1a/vllm/v1/core/kv_cache_utils.py)、[请求哈希和可复用前缀边界对照](../tests/kv_source.py) |
| KDA、GDN、PLE 张量 | [MambaStateShapeCalculator](https://github.com/vllm-project/vllm/blob/57fde4f96e41f5f6139b168a713f55d8b842bb1a/vllm/model_executor/layers/mamba/mamba_utils.py#L295)、[QSA 组布局](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/models/qwen4_exp/cache_config.py#L1083) |
| GLM 有效块长和 KPool | [patch_mamba_config](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/patch/platform/patch_mamba_config.py#L78)、[_group_glm5_next_mamba_layer_names](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/models/glm5next/cache_config.py)、[get_kpool_tail_ring_capacity](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/models/glm5next/kv_cache.py) |
| 额外快照可导出条件 | [GDN](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/ops/gdn_checkpoint.py#L15)、[Kimi KDA](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/ops/kimi_kda.py#L514)、[GLM KDA](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/models/glm5next/kda.py#L361) |
| 非 Layerwise 与 GVA Layerwise | [_handle_boundary_state_offloads](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/pool_scheduler.py#L801)、[边界页交接](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/kv_transfer.py#L869)、[_compute_reachable_store_masks](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/layerwise/pool_worker.py#L1236) |
| Key 标识及分片 | [PoolKey.to_string](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/pool_keys.py)、[group_lookup_key_coordinates](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/kv_transfer.py)、[MemCache 后端](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/backend/memcache_backend.py#L318) |

## 部署配置

优先取模型部署文档的池化 Prefill 参数。通用、前缀缓存、估算和 TP8 BF16 行用于静态核算。Qwen3.5 小规格按 8192 token 估算调度上限。没有显式覆盖保留间隔的模板取 0。GLM 的 [A3 池化配置](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/GLM5.3-Flash.md#L1605) 使用原生 KDA，[950DT 配置](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/GLM5.3-Flash.md#L1514) 使用 ReplaySSM。候选数量影响持久卷积槽位，ReplaySSM 的验证工作区留在设备侧。

| 模型与配置 | TP/PP/PCP/DCP | 主 KV / 索引 / 循环 | 投机 | 入池路径 | 批次预算 | 保留间隔 | 块长 请求 → 生效 | 哈希粒度 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [Qwen3.5-27B 通用 16K](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Qwen3.5-27B-Qwen3.6-27B.md) | 2/1/1/1 | BF16 / — / FP32 | MTP3 | 非分层 | 16384 | 0 | 128 → 896 | 896 |
| [Qwen3.6-27B 通用 16K](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Qwen3.5-27B-Qwen3.6-27B.md) | 2/1/1/1 | BF16 / — / FP32 | MTP3 | 非分层 | 16384 | 0 | 128 → 896 | 896 |
| [Qwen3.5-2B 估算 8K](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Qwen3.5-Dense.md) | 1/1/1/1 | BF16 / — / FP32 | MTP1 | 非分层 | 8192 | 0 | 128 → 640 | 640 |
| [Qwen3.5-4B 估算 8K](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Qwen3.5-Dense.md) | 1/1/1/1 | BF16 / — / FP32 | MTP1 | 非分层 | 8192 | 0 | 128 → 640 | 640 |
| [Qwen3.5-9B 估算 8K](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Qwen3.5-Dense.md) | 1/1/1/1 | BF16 / — / FP32 | MTP1 | 非分层 | 8192 | 0 | 128 → 640 | 640 |
| [Qwen3.5-397B-A17B A3 池化](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Qwen3.5-397B-A17B.md) | 8/1/1/1 | BF16 / — / FP32 | MTP3 | 非分层 | 20480 | 0 | 128 → 640 | 640 |
| [Qwen3.5-397B-A17B 950DT 池化](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Qwen3.5-397B-A17B.md) | 8/1/1/1 | MXFP8 / — / BF16 | MTP3 | GVA | 20480 | 0 | 512 → 1024 | 1024 |
| [Qwen3.6-35B-A3B A3 池化](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Qwen3.6-35B-A3B.md) | 2/1/1/1 | BF16 / — / FP32 | MTP3 | 非分层 | 16384 | 0 | 128 → 1152 | 1152 |
| [Qwen3.6-35B-A3B 950DT 池化](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Qwen3.6-35B-A3B.md) | 1/1/1/1 | BF16 / — / FP32 | MTP3 | 非分层 | 65535 | 0 | 128 → 1152 | 1152 |
| [Qwen3.8-2.4T-A95B A3 通用](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Qwen3.8-2.4T-A95B.md) | 16/1/1/1 | BF16 / — / FP32 | MTP1 | 非分层 | 16384 | 0 | 128 → 640 | 640 |
| [Qwen3.8-27B A3 前缀缓存](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Qwen3.8-27B.md) | 2/1/1/1 | BF16 / — / FP32 | MTP3 | 非分层 | 16384 | 0 | 128 → 896 | 896 |
| [Qwen3.8-Flash-Next A3 池化](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Qwen3.8-Flash-Next.md) | 2/2/1/1 | BF16 / BF16 / BF16 | MTP3 | 非分层 | 8192 | 0 | 128 → 896 | 896 |
| [Qwen3.8-Flash-Next 950DT 池化](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Qwen3.8-Flash-Next.md) | 2/1/1/1 | BF16 / BF16 / BF16 | MTP3 | 非分层 | 4096 | 0 | 128 → 896 | 896 |
| [GLM-5.3-Flash A3 池化](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/GLM5.3-Flash.md) | 1/1/16/1 | INT8 / BF16 / BF16 | MTP3 | 非分层 | 16384 | 0 | 128 → 384 | 384 |
| [GLM-5.3-Flash 950DT 池化](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/GLM5.3-Flash.md) | 1/1/8/1 | FP8 / FP8 / FP32 | MTP5 | GVA + ReplaySSM | 32768 | 0 | 128 → 1152 | 1152 |
| [GLM-5.3-Flash TP8 BF16](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/GLM5.3-Flash.md) | 8/1/1/1 | BF16 / BF16 / FP32 | MTP3 | 非分层 | 8192 | None | 128 → 640 | 640 |
| [Kimi-K3 A3 池化](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Kimi-K3.md) | 16/4/1/1 | BF16 / — / FP32 | DSpark7 | 非分层 | 8192 | 0 | 128 → 384 | 384 |
| [Kimi-K3 950DT 池化](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Kimi-K3.md) | 8/4/1/1 | BF16 / — / FP32 | DSpark7 | 非分层 | 16384 | 0 | 128 → 768 | 768 |
| [Kimi-K3.1-Pro A3 池化](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Kimi-K3.1-Pro.md) | 1/4/16/16 | INT8 / INT8 / FP32 | DSpark3 | GVA + ReplaySSM | 8192 | 0 | 768 → 768 | 128 |
| [Kimi-K3.1-Pro 950DT 池化](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/tutorials/models/Kimi-K3.1-Pro.md) | 1/4/8/8 | FP8 / FP8 / FP32 | DSpark3 | GVA + ReplaySSM | 24576 | 0 | 1536 → 1536 | 128 |

## 模型覆盖和分组

共 13 个模型、20 套配置。每个分段的状态位置用已处理 token 数表示。常规组按组号升序列出层数，斜杠分隔组，间隔点分隔 PP stage。例如 `12/11/11` 对应 `KDA · 12 层`、`KDA · 11 层`、`KDA · 11 层`。同名的独立组分别计费。验证列中的静态通过指模型开关投机的布局基线及相关单测通过，页面通过指两套元数据配置下的离线 HTML 与源码结果一致。

| 模型与配置 | 状态 | 各 PP 的组内层数 | 每份状态 Key | 入池快照位置 | 验证 |
| --- | --- | --- | --- | --- | --- |
| Qwen3.5-27B 通用 16K | GDN | 16/16/16 | 6 | 32256 | 静态通过 |
| Qwen3.6-27B 通用 16K | GDN | 16/16/16 | 6 | 32256 | 静态通过 |
| Qwen3.5-2B 估算 8K | GDN | 6/6/6 | 3 | 32640 | 静态与页面通过 |
| Qwen3.5-4B 估算 8K | GDN | 8/8/8 | 3 | 32640 | 静态与页面通过 |
| Qwen3.5-9B 估算 8K | GDN | 8/8/8 | 3 | 32640 | 静态与页面通过 |
| Qwen3.5-397B-A17B A3 池化 | GDN | 15/15/15 | 24 | 32640 | 静态通过 |
| Qwen3.5-397B-A17B 950DT 池化 | GDN | 15/15/15 | 24 | 20480, 31744 | 静态通过 |
| Qwen3.6-35B-A3B A3 池化 | GDN | 10/10/10 | 6 | 32256 | 静态通过 |
| Qwen3.6-35B-A3B 950DT 池化 | GDN | 10/10/10 | 3 | 32256 | 静态通过 |
| Qwen3.8-2.4T-A95B A3 通用 | GDN | 23/23/23 | 48 | 32640 | 静态与页面通过 |
| Qwen3.8-27B A3 前缀缓存 | GDN | 16/16/16 | 6 | 32256 | 静态与页面通过 |
| Qwen3.8-Flash-Next A3 池化 | GDN | 6/6/6 · 6/6/6 | 12 + 2 PLE | 32256 | 静态与页面通过 |
| Qwen3.8-Flash-Next 950DT 池化 | GDN | 12/12/12 | 6 + 2 PLE | 32256 | 静态与页面通过 |
| GLM-5.3-Flash A3 池化 | KDA | 12/11/11 | 48 | 32640 | 静态与页面通过 |
| GLM-5.3-Flash 950DT 池化 | KDA | 12/11/11 | 24 | 32256 | 静态与页面通过 |
| GLM-5.3-Flash TP8 BF16 | KDA | 12/11/11 | 24 | 7680, 15360, 23040, 30720, 32640 | 静态与页面通过 |
| Kimi-K3 A3 池化 | KDA | 6/6/6 · 6/6/5 · 6/6/6 · 5/5/6 | 192 | 32640 | 静态与页面通过 |
| Kimi-K3 950DT 池化 | KDA | 6/6/6 · 6/6/5 · 6/6/6 · 5/5/6 | 96 | 32256 | 静态与页面通过 |
| Kimi-K3.1-Pro A3 池化 | KDA | 6/6/6 · 6/6/5 · 6/6/6 · 5/5/6 | 192 | 24576 | 静态与页面通过 |
| Kimi-K3.1-Pro 950DT 池化 | KDA | 6/6/6 · 6/6/5 · 6/6/6 · 5/5/6 | 96 | 24576 | 静态与页面通过 |

[MemCache 支持矩阵](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/user_guide/support_matrix/supported_models.md) 对 Qwen3.5-27B、Qwen3.6-27B、Qwen3.5-397B-A17B、Qwen3.6-35B-A3B 的两条入池路径均标为不支持。这四个模型仅用于静态布局校验，页面按支持矩阵过滤。部署文档中的池化示例本身不能证明 MemCache 后端可用。

- 普通 Qwen GDN 的组 0 为 `GQA + MTP · 1 层`，组 1–3 为 GDN。卷积通道数按两份 K 维度加一份 V 维度计算，循环矩阵按 V 头数、V 维度和 K 维度计算。
- Qwen3.8-Flash-Next 的组 0 为 `QSA（GQA + Indexer）`，末个 stage 为 `QSA（GQA + Indexer） + MTP · 1 层`。组 1–3 为 GDN，组 4 的环形页留在设备侧。PP0 的组 5 为 `PLE 卷积状态 · 1 层`，每个 Key 为 245760 B。当前典配下 PLE 与 GDN 采用相同的有效状态边界，分片、张量和物理 Key 各自计量。
- GLM-5.3-Flash 的组 0 为 `MLA + KPool Indexer + MTP · 1 层`。组 1 KPool Tail 占用设备端 FP32 环形空间，槽位为 4 加候选数量。组 2–4 为 KDA。
- Kimi-K3 的组 0 为 `MLA`，开启 DSpark 时末个 stage 为 `MLA + DSpark 草稿 · 3 层`。组 1–3 为 KDA。
- Kimi-K3.1-Pro 的组 0 为 `MLA + Indexer`，组 1–3 为 KDA，末个 stage 的组 4 为 `DSpark 草稿滑动窗口 KV · 5 层（GQA）`。历史组按 DCP 坐标生成 Key，状态按 PCP 坐标计数。滑窗单独计算有效页。

## 容量实算

默认 T = 32768，双请求采用复用间隔 1、前缀复用率 50%、独立调度，统计写入 Key 的并集。每个物理 Key 先独立向上对齐至 4096 B，再按分片和位置求和。下列补充算例除显式参数外沿用对应模板，Kimi TP8 采用 PP1、PCP1、DCP1、主 KV 和可用索引 BF16、循环 FP32、非分层、预算 8192、保留间隔 0。K3 的三个状态组各为 23 层。

| 算例 | 调整项 | 入池快照位置 | 每份状态 Key |
| --- | --- | --- | --- |
| GLM TP8 16K | TP8 BF16，预算 16384 | 16000, 32000, 32640 | 24 |
| GLM A3 None | A3，保留间隔 None | 16128, 32256, 32640 | 48 |
| GLM TP8 25% | TP8 BF16，T = 25602，前缀 6400 | 7680, 15360, 23040, 25600 | 24 |
| Kimi TP8 | K3，关闭投机，块长 512 → 1024，保留间隔 None | 8192, 16384, 24576, 31744, 32768 | 24 |
| K3 长度 6657 | K3，关闭投机，块长 512 → 1024，哈希 512，预算 4096，T = 6657 | 6144, 6656 | 24 |
| Kimi 3.1 TP8 | K3.1-Pro，DSpark3，块长 1024，哈希 128 | 32640, 32768 | 24 |

| 算例 | 单请求 Key | 有效 MiB | 分配 MiB | 两请求唯一 Key | 有效 MiB | 分配 MiB |
| --- | --- | --- | --- | --- | --- | --- |
| Qwen3.5-27B 通用 16K | 78 | 2291.625 | 2291.625 | 120 | 3512.25 | 3512.25 |
| Qwen3.6-27B 通用 16K | 78 | 2291.625 | 2291.625 | 120 | 3512.25 | 3512.25 |
| Qwen3.5-2B 估算 8K | 54 | 465.09375 | 465.09375 | 83 | 711.4375 | 711.4375 |
| Qwen3.5-4B 估算 8K | 54 | 1197 | 1197 | 83 | 1831.5 | 1831.5 |
| Qwen3.5-9B 估算 8K | 54 | 1197 | 1197 | 83 | 1831.5 | 1831.5 |
| Qwen3.5-397B-A17B A3 池化 | 126 | 1206.328125 | 1206.375 | 202 | 1912.65625 | 1912.75 |
| Qwen3.5-397B-A17B 950DT 池化 | 110 | 704.15625 | 704.25 | 190 | 1160.8125 | 1161 |
| Qwen3.6-35B-A3B A3 池化 | 62 | 755.8125 | 755.8125 | 96 | 1165.125 | 1165.125 |
| Qwen3.6-35B-A3B 950DT 池化 | 31 | 755.8125 | 755.8125 | 48 | 1165.125 | 1165.125 |
| Qwen3.8-2.4T-A95B A3 通用 | 252 | 3622.78125 | 3622.875 | 404 | 5745.5625 | 5745.75 |
| Qwen3.8-27B A3 前缀缓存 | 78 | 2291.625 | 2291.625 | 120 | 3512.25 | 3512.25 |
| Qwen3.8-Flash-Next A3 池化 | 158 | 928.875 | 928.875 | 244 | 1422.65625 | 1422.65625 |
| Qwen3.8-Flash-Next 950DT 池化 | 80 | 928.875 | 928.875 | 124 | 1422.65625 | 1422.65625 |
| GLM-5.3-Flash A3 池化 | 133 | 298.6953125 | 298.7578125 | 224 | 488.125 | 488.25 |
| GLM-5.3-Flash 950DT 池化 | 52 | 355.837890625 | 355.90625 | 90 | 608.1318359375 | 608.234375 |
| GLM-5.3-Flash TP8 BF16 | 171 | 1134.21875 | 1134.21875 | 269 | 1778.09375 | 1778.09375 |
| Kimi-K3 A3 池化 | 532 | 1430.71875 | 1431.140625 | 896 | 2383.03125 | 2383.875 |
| Kimi-K3 950DT 池化 | 264 | 1419.328125 | 1419.375 | 444 | 2360.25 | 2360.34375 |
| Kimi-K3.1-Pro A3 池化 | 320 | 885.234375 | 885.8125 | 576 | 1549.40625 | 1550.4375 |
| Kimi-K3.1-Pro 950DT 池化 | 160 | 886.359375 | 886.46875 | 288 | 1551.09375 | 1551.28125 |
| GLM TP8 16K | 123 | 843.09375 | 843.09375 | 197 | 1341.40625 | 1341.40625 |
| GLM A3 None | 229 | 453.8203125 | 454.0078125 | 368 | 720.8125 | 721.125 |
| GLM TP8 25% | 136 | 901 | 901 | 263 | 1730.28125 | 1730.28125 |
| Kimi TP8 | 152 | 3006.7734375 | 3007.125 | 240 | 4724.4375 | 4725 |
| K3 长度 6657 | 55 | 1046.109375 | 1046.25 | 107 | 2011.21875 | 2011.5 |
| Kimi 3.1 TP8 | 97 | 1980.21875 | 1980.3125 | 178 | 3432.4375 | 3432.625 |

### 边界复核

1. **GLM TP8**。预算 8192 时，Prefill 在 7680、15360、23040、30720、32640、32768 结束。前五处写出状态，每份 24 个 Key、145.5625 MiB。组 0、2、3、4 的单 Key 有效大小依次为 8355840、6733824、6172672、6172672 B。51 个历史 Key 加 120 个状态 Key 共 171 个。预算 16384 时出现 3 份状态，历史容量相同。
2. **GLM 25% 复用**。T = 25602，前缀取整为 6400。MTP 需要 1 token 哈希前瞻，前 9 个历史块可共享，首个 KDA 写入位置 7680 超出共享范围。双请求共 71 个历史 Key、192 个状态 Key，合计 263 个 Key。关闭 MTP 时，哈希条件允许共享前 10 个历史块。
3. **GLM A3 与 950DT**。A3 的非分层路径按可复用边界交接，保留间隔 0 时写出 32640，显式设为 `None` 时写出 16128、32256、32640。950DT 的 GVA 路径对有效页表应用联合对齐和中间段掩码。默认预算下写出 32256。批次预算降至 8192 时，GVA 可写出额外的对齐中间页。
4. **Kimi-K3**。TP8 原生 KDA 的单层单卡状态为 814080 B，每份 24 个 Key、428.5546875 MiB。T = 6657 时，调度端点为 4096、6144、6656、6657。非分层通过下一步写时复制交接 6656 的局部尾页，写出 6144、6656。GVA 单独的路径校验只写出 4096、6144，6656 仅本地可用。此路径校验独立于 K3 页面支持范围。
5. **Kimi-K3.1-Pro**。PP4 模板的联合对齐为 12288，哈希和草稿窗口跨度均为 128。T = 32768 时，A3 的历史、KDA、草稿分别为 128、192、0 个 Key，950DT 为 64、96、0 个。TP8 非分层算例的三项分别为 33、48、16 个 Key，包含历史组单独发布的截短哈希页。
6. **Qwen3.8-Flash-Next**。A3 每个 stage 的组 0 各有 72 个 Key，GDN 合计 12 个，PLE 有 2 个。两条请求共享 72 个历史 Key，状态位置 32256 超出前缀，GDN 与 PLE 均独立保存。共 244 个 Key。

## 验证与复现

- **静态核对**。从 [models.json](../src/kv-cache/models.json) 按循环卷积结构识别所有混合模型。[布局基线](../tests/fixtures/group-sizes.json) 的混合模型以 TP8、PP1、请求块长 1024、T = 32768、预算 8192、保留间隔 0、投机开关两种状态核算。KDA 与 GDN 使用实际卷积和矩阵形状，组号取后端布局。MTP 的前瞻限制最后一页的哈希资格，Kimi 的原生状态按回放边界保留，DSpark 独立滑窗同时参与联合对齐和局部尾页判定。PLE 按短卷积形状独立计费。
- **CPU 逻辑模拟**。[上游对照](../tests/state-source.py) 提取上表列出的调度、保留、哈希、形状与 PUT 相关函数，用合成 token、模拟页池和最小运行配置驱动。2388 组调度与状态轨迹、13 组模型开关投机布局、GLM 三套配置以及 1248 组 SWA 对照通过。小数据集另按每个分片、前缀类别及精确哈希边界枚举唯一 Key。
- **本地回归**。51 项测试通过，覆盖 26 个可选模型、17178 个参数组合。无头 Chrome 通过 309 次控件选择、两个元数据版本、三池预算、离线加载和移动端回归。另核对 14 套可选混合配置与两个元数据版本的 28 组页面结果、616 组非混合模型对照，以及 1366、768、390 px 布局。两份构建输出 SHA-256 一致。
- **验证范围**。未运行 NPU 推理、真实 MemCache 写入或 UBSIO 落盘。实际 Prefill 并发、调度抢占、后端失败及淘汰须结合实机请求日志核对。

在仓库根目录执行下列命令。两个上游仓库需要包含上述 Git 对象，离线 Chrome 参数见 [README](../README.md)。

```sh
node --test tests/metadata.test.mjs tests/group-layout.test.mjs tests/swa.test.mjs tests/state-checkpoints.test.mjs tests/state-dedup.test.mjs
node tests/compare-state-checkpoints.mjs ../vllm
node tests/compare-swa.mjs ../vllm
node scripts/build-v2.mjs public/index.html
```
