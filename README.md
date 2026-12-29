# MemCache & UBS IO 缓存容量计算器

**在线访问**：https://memcache-cap-calculator.zjl-tool.workers.dev/

面向 **vLLM Ascend** 推理场景的 KV Cache 容量与元数据内存预算工具，用于联合评估 **MemCache（DRAM）** 与 **UBSIO（WCache + LocalFS）** 多级缓存池的物理 Key 容纳量、主机内存开销及落盘索引成本。

支持直接在线使用，也可本地构建为**零依赖单文件 HTML**，无需后端服务，双击即可在浏览器中离线运行。

## 核心特性

- **模型与 KV 布局**：模型列表覆盖 Qwen、DeepSeek、GLM、Kimi、MiniMax。计算器按模型能力表筛选 MemCache 入池路径，非 Layerwise 与 GVA Layerwise 均明确不支持的模型自动隐藏。仅有一种可用路径时自动选定该路径。能力表标为待验证或未标注的路径按模型配置静态估算。
- **完整并行与推理参数**：支持 `TP` / `PP` / `PCP` / `DCP` / `KVPP` 并行策略、自定义 `block_size`、**数据集序列长度、复用间隔、前缀复用率和请求总数**、多种 KV/索引精度（BF16、FP16、INT8、FP8、MXFP8、FP4、TurboQuant 4-bit）以及投机推理（MTP、DSpark、EAGLE3）。
- **三池超大容量与多级联合建模**：DRAM 池、WCache 池与 LocalFS 容量的估算范围均支持最高 **1,000 PiB（`1,048,576,000 GiB`）**，支持 `G/GB/GiB`、`T/TB/TiB`、`P/PB/PiB` 单位输入并自动换算为 `GiB`；底层采用 `BigInt` 精确整字节计算，覆盖淘汰水位、4 KiB 池对齐分配、高水位/池满物理 Key 与各 PP Stage / 缓存组明细（自适应 `KiB / MiB / GiB` 展示）。
- **一体式总览仪表盘**：右侧总览按关注优先级呈现**内存预算开销**与**元数据预算开销**双 KPI、三栏 **KV Cache**（`单 Key` / `单序列` / `总序列`）、**元数据内存构成 SVG 环形图**以及 **DRAM / LocalFS 存储池高水位进度条**。
- **源码级元数据开销与四页签公式面板**：依据 C++ 结构体对齐与堆分配档位估算 `MetaService`、`LocalService` 和 `LocalFS` 文件索引的元数据内存（内存预算 = DRAM 池 + WCache 池 + 三项元数据之和）。底部「计算公式与依据」提供 **`核心公式` / `MemCache 元数据` / `UBSIO LocalFS` / `推算口径`** 四个平级页签，支持键盘切换、锚点跳转、宽屏双栏结构表、落盘增量与磁盘占用明细及历史实测对照。

## 快速开始

刷新页面时，计算器从当前标签页的浏览历史记录恢复上一次有效的模型、表单参数和元数据版本，并重新计算容量与预算。各标签页可以独立调参。直接打开新链接时使用模型默认配置，链接中的 `?v=` 指定初始元数据版本。

右下角可切换 MemCache / UBSIO 元数据基线。默认 `latest-12-28` 使用 MemCache `master`（`5c6f24a3`）与 UBSIO `develop`（`279f063d`）。日期由 MemCache 的提交日期 2026-12-28 派生。`v1.3.1` 对应 MemCache 标签 `v1.3.1`（`9922c255`）和 UBSIO 分支 `release/1.3`（`ac248552`）。切换会保留表单参数并重算总览、明细和公式。离线文件和在线页面均可用 `?v=v1.3.1` 或 `?v=1.3.1` 指定发布版。

「数据集」采用 happy-infer `prefix_cache_generation` 的 `group_size=1` 口径。序列长度、复用间隔、前缀复用率、请求总数分别对应 `tokens`、`num_diff_prefix`、`fraction`、`num_prompts`。实际使用的前缀组数取复用间隔与请求总数的较小值，组内请求共享指定比例的前缀 token，其余 token 按独立后缀估算。

「总序列」和「当前数据集全部落盘」计算整批请求的唯一 Key。设请求长度为 T，请求数为 N，G = min(复用间隔, N)，共享前缀 P = floor(T × 前缀复用率)。对每组的每个物理分片，K 是一次请求所有 Prefill 步成功写入的 Key 集合，S 是 K 中哈希覆盖范围完全落在 P 内的子集。总数为 `N × |K| − (N − G) × |S|`。请求数可取任意正整数。状态 Key 按写入的精确边界和前瞻判定共享。若后续调度不同，对各次实际写入取并集。

含滑窗或循环状态的布局按去重后的组别比例分别填充 DRAM、WCache 和 LocalFS 的容量预算。单序列与总序列显示实际需求，高水位和池满列表示按配置容量可容纳的 Key 数。DRAM 每个物理 Key 独立向上对齐至 4 KiB。WCache 按默认零水位估算，文件索引按落盘 Key 计费。

- **在线使用**：直接打开 [https://memcache-cap-calculator.zjl-tool.workers.dev/](https://memcache-cap-calculator.zjl-tool.workers.dev/)，即开即用。
- **本地离线构建**：使用支持 JSON import attributes 的 Node.js（本仓库使用 Node.js 24 验证），在项目根目录执行：

```sh
node scripts/build-v2.mjs
```

构建完成后，双击打开生成的 `public/memcache-capacity-browser-localfs.html` 即可离线使用。

如需自定义输出路径或关联本地 LocalFS 调研报告链接，可按顺序传入可选参数（默认链接到页内 LocalFS 实测记录）：

```sh
node scripts/build-v2.mjs <目标 HTML 路径> [LocalFS 调研文件链接]
```

### 在线部署（Cloudflare Workers）

仓库已包含 [wrangler.jsonc](wrangler.jsonc)（静态资源目录 `./public`），支持两种方式发布到 Cloudflare Workers：

- **GitHub 自动部署（Workers Builds）**：在 Cloudflare 后台关联本仓库的 `main` 分支，配置构建与发布命令：
  - Build command：`node --test tests/metadata.test.mjs && node scripts/build-v2.mjs public/index.html`
  - Deploy command：`npx wrangler deploy`
- **本地手动发布**：

```sh
node scripts/build-v2.mjs public/index.html
npx wrangler deploy
```

### 存储层组合模式

在页面「池化配置」中，支持输入 `100T`、`100P` 等单位（`1T = 1024 GiB`，`1P = 1024T`，回车或失焦自动换算），通过调整 UBSIO 参数切换部署形态：

| 配置方式 | 生效模式 | 说明 |
| --- | --- | --- |
| `WCache 池容量 = 0` | 仅 MemCache DRAM | 自动关闭 UBSIO 并将 LocalFS 容量清零 |
| `WCache > 0` 且 `LocalFS = 0` | MemCache DRAM + UBSIO WCache | WCache 容量计入内存预算，不计 LocalFS 落盘与文件索引 |
| `WCache > 0` 且 `LocalFS > 0` | MemCache DRAM + UBSIO WCache + LocalFS | 完整多级缓存，计入落盘文件数据块、目录及常驻文件索引 |

页面的容量输入上限用于规模估算。UBSIO 单进程的 `ubsio.mem.size_in_gb` 上限为 3072 GiB。实际部署需按进程核对。[配置范围](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/config/bio_config_instance.cpp#L79)

### 元数据与落盘预算

以下为 156 B 物理 Key 的常驻预算，单位为 B/Key。MemCache 采用 AArch64、libstdc++ ABI 0、每种介质单副本、空会话 ID、写租约已释放的常规配置。LocalFS 按单 slot 计算，两个服务采用聚合 SSD 元数据。共有行包含两份 Blob，仅 SSD 行按 DRAM 淘汰后的状态计算。表内两列服务费用之和再加 LocalFS 常驻文件索引即为该状态的总费用。

| 驻留状态 | latest-12-28 MetaService | latest-12-28 LocalService | v1.3.1 MetaService | v1.3.1 LocalService |
| --- | ---: | ---: | ---: | ---: |
| 仅 DRAM | 652 | 336 | 924 | 320 |
| DRAM 与 SSD 共有 | 812 | 384 | 1,100 | 368 |
| 仅 SSD | 652 | 384 | 588 | 368 |

`latest-12-28` 的 MetaService 用 `MmcMemObjMeta::key_` 持有 Key，哈希表保存 `string_view`，112 B 的哈希节点内含三组 LRU 链接，144 B 的对象内含软固定计数与时间字段。反向索引的三个链指针内嵌在 Blob 中。最多两个租约持有者使用内联数组。并发读等待状态在最后一位等待者退出时释放。LocalService 向量元素为 48 B 的 `LocalBlobBackup`，包含描述符和会话字符串对象。详细分项见[布局与堆测量](evidence/latest/README.md)。

`latest-12-28` 的 LocalFS 对 156 B Key 计 318 B/文件的常驻索引。写入预留长度为 `align512(Value + Key 长度 + 11 B)`，数据块按文件逐个向上对齐到 4 KiB。LocalFS 输入框填写服务启动时的文件系统可用空间。默认 `ubsio.underfs.local.capacity_in_gb = 0`，单 slot 自动使用全部可用空间作为逻辑配额，高水位为配额的 90%。页面填 0 表示关闭 LocalFS。手工指定 UBSIO 配额时，所有 slot 的总配额必须严格小于启动可用空间的 99%。[配额计算](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/underfs/local_system.cpp#L910) WCache 默认水位为 0，落盘并排空后，主机预算使用配置的池容量及常驻文件索引。[LocalFS 写入](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/underfs/local_system.cpp#L384)

UBSIO `release/1.3` 的 `FileSystemFactory` 注册了 `local`。`LocalSystem` 对 Key 取 SHA-256，使用 2 位和 3 位十六进制前缀建立两层目录，按原长度写入 Value。应用常驻文件索引为 **0 B/Key**，文件尾为 **0 B**。页面按配置容量、4 KiB 数据块和两级目录占用估算盘满 Key 数。该后端没有内置容量配额或淘汰高水位。磁盘 inode、内核 dentry 和临时 I/O 缓冲区另计。[后端注册](https://gitcode.com/openeuler/ubs-io/blob/ac2485528f6a33e7ad579ad3cbc0234b4c151a74/ubsio-boostio/src/underfs/file_system_factory.h#L50) · [写入与路径生成](https://gitcode.com/openeuler/ubs-io/blob/ac2485528f6a33e7ad579ad3cbc0234b4c151a74/ubsio-boostio/src/underfs/local_system.cpp#L126)。

### 并行配置

下表列出非 Layerwise 路径可用于容量估算的组合。PCP 在改变入池分片或参与 DCP、KVPP 容量组合的模型上可选。可选的 PCP 和 TP 取 1～16 的 2 次幂，PP 取不超过主干层数的 2 次幂。模型矩阵标为待验证或已停止维护的条目，按适用的后端规则估算。[模型支持矩阵](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/docs/source/user_guide/support_matrix/supported_models.md)

| 模型 | PCP | DCP / KVPP |
| --- | --- | --- |
| DeepSeek V4 Flash、Pro 及其修订版，V4.1 Flash 及 1017 | 固定 PCP1。同一前缀由 PCP rank 分工写入完整 KV 块 | DCP1，KVPP 关闭 |
| Qwen3-32B、MiniMax-M2.5、M2.7 | 固定 PCP1。普通 GQA 后端按相同的物理块规格和数量入池 | DCP1，KVPP 关闭 |
| DeepSeek-R1、V3.2，GLM-5 至 5.3 的非混合 MLA/SFA | 可选 PCP | 独立 MLA DCP 须整除 TP，稀疏 SFA 取 DCP=TP。联合 DCP 取 PCP 或 TP × PCP。KVPP 按 TP × PCP 分层并使用 DCP1 |
| Kimi-K3、K3.1-Pro | TP × PCP 须整除 KDA 状态头数 | K3 可单独启用 DCP。K3.1-Pro 支持 PCP 与 DCP 联用。KVPP 关闭 |
| GLM-5.3-Flash、Qwen3.8-Flash-Next | TP × PCP 须整除循环状态头数 | DCP1，KVPP 关闭 |
| 其余可选 Qwen 的普通 GDN 布局，MiniMax-M3、M3.1-Flash | PCP1 | DCP1，KVPP 关闭 |

GVA Layerwise 可在 GLM-5.3-Flash 和 Kimi-K3.1-Pro 的池化模板中配合 PCP。Kimi-K3.1-Pro 在 TP1、PCP=DCP>1 时按 DCP 分别建对象，状态 Key 另带 PCP 坐标。Qwen3.8-27B 在 A3、950DT 等典配可按其 Qwen3.5 实现的 `SupportsPP` 接口估算 PP。300I Duo 典配使用 PP1。[上下文并行](https://docs.vllm.ai/projects/ascend/en/latest/user_guide/feature_guide/context_parallel.html) · [KVPP](https://docs.vllm.ai/projects/ascend/en/latest/user_guide/feature_guide/kvpp.html) · [PP 实现条件](https://docs.vllm.ai/projects/ascend/en/latest/user_guide/feature_guide/pipeline_parallel.html) · [Qwen3.8-27B 部署](https://docs.vllm.ai/projects/ascend/en/latest/tutorials/models/Qwen3.8-27B.html)

### 循环状态入池

源码基准为 [vLLM-Ascend main 72a3fb8b](https://github.com/vllm-project/vllm-ascend/tree/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c) 和 [vLLM main 57fde4f9](https://github.com/vllm-project/vllm/tree/57fde4f96e41f5f6139b168a713f55d8b842bb1a)。右下角版本切换只选择 MemCache / UBSIO 元数据。

选择 KDA 或 GDN 模型时，页面自动载入该模型的默认参数。优先使用官方池化 Prefill 典配，同时有 A3 和 950DT 典配时默认使用 A3。缺少专用池化典配的模型使用[模型和验收算例](docs/state-checkpoints.md)列出的通用、前缀缓存或估算配置。可直接修改各项参数。

- 请求的 `block_size` 经模型状态大小、KV 行宽和算子约束调整。页面显示生效块长以及哈希粒度。默认开启前缀缓存、分块 Prefill、混合管理器及 align。模型堆叠层数、状态切片数与并行策略共同决定每次快照的物理 Key 数。
- `max-num-batched-tokens` 是调度上限，支持 2K、4K、8K、16K、32K 和正整数。可用预算小于块长时，调度保留运行状态直到可缓存边界。假定每条请求独占批次、无淘汰和抢占，全部选定的写入均成功。
- `prefix_cache_retention_interval` 取 0 或 `None`。0 对本地状态按回放和已知分叉边界筛选，`None` 保留符合条件的已生成快照。整块路径消费有效的 Core 边界页，GVA Layerwise 使用非空页表、掩码及对齐的分段末页。在「计算公式与依据」的「核心公式」中展开「状态快照」，可查看 Prefill 分段、常规快照、额外检查点、本地可复用及入池位置。
- `prefix_match_unit` 留空时采用可入池组跨度的最大公约数。自定义值须整除各跨度并满足索引对齐。Kimi-K3.1-Pro 的 DSpark 原生滑窗使哈希粒度固定为 128。MTP 有 1 token 哈希前瞻，DSpark 为 0。投机候选数影响持久卷积槽位。KDA ReplaySSM 的验证工作区独立于入池张量，由模板与候选设置联动。
- 前缀调度默认按等长请求独立切分。选择「命中后续算」会按前缀组模拟首次请求、已知分叉及后续恢复。细粒度命中时还可选择「续算并补存分叉点」。历史 KV 的存储复用和状态恢复分别计算。每次计算仅构建有限种分段方案，按请求数批量计数。
- GLM-5.3-Flash 的 MLA 和 KPool Indexer 共享物理 Key，压缩比例为 4。每压缩行 BF16、INT8 和 FP8 分别为 256、130 和 132 B。组 1 KPool Tail 为设备侧 FP32 环形状态，容量为 4 加候选数。Qwen3.8-Flash-Next 的 QSA 原始环形页常驻设备，PLE 单独入池。
- GLM 和 Kimi 的 KDA、QSA 模型的 GDN 按 TP × PCP 切头。普通 GDN 按 TP 分片。DCP 切分历史 KV 时，循环状态按写入 rank 的实际坐标计数。每个物理 Key 分别向上对齐至 4 KiB。每个存储池按去重后分组比例估算容量与元数据。

### 滑窗入池

本节使用[循环状态入池](#循环状态入池)所列主干源码。

适用范围为 AscendStoreConnector + MemCache 的常规整块写入和 GVA Layerwise，按冷启动、等长请求、独立后缀、写入成功估算。默认丢弃未完成的传输块，统计 Prefill，不计 Decode 追加、层间轮换缓冲区、额外 PD 通道或并发抢占。设备侧运行窗口决定计算所需页，命中时的加载掩码决定读回页，容量由各步写入的唯一物理 Key 决定。

- B 为本组实际 `block_size`，W 为 `sliding_window`，A 为可入池组有效跨度的最小公倍数。哈希前瞻 L 由模型的投机配置决定。常规写入截止点为 `floor(max(0, T − L) / A) × A`。共享完整块要求块尾加 L 不超过 P。池化开启时，关闭设备前缀缓存仍使用连接器所需的哈希。
- 普通 SWA 每个边界取前 `ceil((W − 1) / B)` 个块。`prefix_cache_retention_interval`（R）默认 0，取 `max(0, T − max(1, L))` 与 T 向下对齐至 A 的两个回放边界。R 为 `None` 时按每个 A 保留窗口。正 R 须为 A 的整数倍，周期窗口与回放窗口取并集。按真实位置与已完成哈希相交，按分片去重。示例中 B = A = 1024、W = 4096、T = 16384、R = `None` 时，普通 SWA 写入 16 块，恢复窗口需要 4 块。两条请求共享前 50% 时合计 24 块。
- Kimi 和 MiniMax 的 DSpark 使用 DFlash 草稿管理器。R = 0 时从回放边界附近实际会读到的位置保留至对齐命中点。R = `None` 时整块路径过滤各步的空页，GVA 按候选哈希分配。Kimi 混合模型使用状态调度得到的实际分段。MiniMax 的 Prefill 分块为每次实际调度的 token 数，默认按 8192 token 预算向下取 A 的整数倍，至少一步 A。按异步调度深度 2 估计在途候选，末步按实际长度计算。负载导致的动态分块会改变有效页集合。

| 模型与缓存组 | 入池口径 |
| --- | --- |
| DeepSeek-V4-Flash、Flash-0731、Pro、Pro-0813 | 设用户输入为 b。C4、C128 跨度为 4b、128b，滑窗为 b，W = 128。C4 状态跨度 b/16，W = 8。C128 状态跨度 b/4 或 b/8，W = 128。普通布局交错分组，TurboQuant 按页预算顺序分组。草稿与主模型按所在组聚合。MTP 的 L = 1，DSpark 与关闭投机的 L = 0。 |
| DeepSeek-V4.1-Flash、Flash-1017 | `swa_bounded_replay` 默认开启，主模型及 DSpark 滑窗依靠回放重建，只有长程共享源层与索引入池。关闭时分别计主模型和草稿窗口，W = 128。私有环形状态不入池。Packed 的窗口行宽 544 B，FlashMLA 使用 528 B，后者要求 TP1、PP1、块长 128。 |
| Kimi-K3.1-Pro + DSpark | 独立 5 层 GQA 窗口，W = 2048，B = 128。主模型的 KDA 使 R 仅可取 0 或 `None`。非 Layerwise 细粒度前缀命中会在可复用尾部额外发布有效页，完整哈希与截短哈希分别计费。 |
| MiniMax-M3.1-Flash + DSpark | 独立 5 层 GQA 窗口，W = 4096。按普通按层布局统一物理页大小，分别求 Indexer、目标 GQA 和草稿的有效跨度。TP4、BF16、b = 1024 时三组跨度依次为 2048、1024、1024。 |

源码依据包括 [保存边界](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/request_state.py#L170-L241)、[写入掩码](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/coordinator.py#L266-L324)、[普通 SWA](https://github.com/vllm-project/vllm/blob/57fde4f96e41f5f6139b168a713f55d8b842bb1a/vllm/v1/core/single_type_kv_cache_manager.py#L1329-L1399)、[DFlash 草稿](https://github.com/vllm-project/vllm/blob/57fde4f96e41f5f6139b168a713f55d8b842bb1a/vllm/v1/core/single_type_kv_cache_manager.py#L1665-L1764)、[细粒度尾块](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/pool_scheduler.py#L985-L1051)、[整块写入过滤](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/kv_transfer.py#L1042-L1126) 和 [GVA 分配](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/layerwise/planes/gva.py#L155-L285)。

### 缓存组名称

「各 stage 与缓存组」展示分组、块跨度、KV Value / Key、池分配 / Key 和高水位 Key。「自动 / 字节」同步切换单 Key 有效量和池分配量的单位。「完整 Key 示例」列出实际入池组。回放重建的窗口在明细中显示零开销。组号沿用缓存布局，允许跳号。

| 场景 | 分组示例 |
| --- | --- |
| Kimi-K3，PP1，关闭投机 | 组 0 为 `MLA`，组 1–3 各为 `KDA · 23 层`，每组包含对应层的卷积和循环状态 |
| GLM-5.2，TP16、PP2，开启 KVPP，关闭投机 | PP0 的组 0 在 owner 0 为 `MLA + Indexer`，在 owner 1 为 `MLA` |
| GLM-5.3-Flash，PP2，开启 MTP | 组 0 在 PP0 为 `MLA + KPool Indexer`，在 PP1 为 `MLA + KPool Indexer + MTP · 1 层` |
| DeepSeek-V4-Flash-0731，PP1，开启 DSpark | 组 2 为 `滑动窗口 KV + DSpark 草稿 · 1 层`，组 3 为 `滑动窗口 KV + DSpark 草稿 · 2 层` |

组内层数按实际分组统计。单独存储的草稿只在独立组显示。名称由 [KV 布局](src/kv-cache/layout.mjs) 生成，物理 Key 字符串由 [DRAM 池](src/metadata/memcache/pool.mjs) 使用原始组号、分片和缓存类型生成。

### KVPP 与 MTP 的物理副本

在 AscendStoreConnector 的 MemCache 整块入池路径中，KVPP 在每个 PP stage 内把主模型层分给 `TP × PCP` 个 rank。末段每个 rank 都保存本地 MTP 副本，`head_or_tp_rank` 区分各自的物理 Key。分到主模型层的 rank 把 MTP 与本地层合入同一 Key。仅有 MTP 的 rank 仍会写入一个 Key。没有任何缓存数据的 rank 不写入。

GLM-5.2、GLM-5.3 使用 BF16 主 KV 和 BF16 索引时，块长 1,024 的一层 MTP 占 `1,024 × (512 + 64 + 128) × 2 = 1,441,792 B`。TP16、PCP1 时，每个完整逻辑块的 MTP 合计为 22 MiB。按默认 PP 划分，PP2 的末段有 39 层，16 个 rank 都存有主模型分片。PP8 的末段有 9 层，其中 9 个 rank 保存主模型分片和 MTP，另 7 个只保存 MTP。

源码依据见 vLLM-Ascend 的 [主模型分层](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/core/kv_cache_placement.py#L167-L198)、[MTP 索引](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/patch/worker/patch_deepseek_v2.py#L56-L73)、[缓存注册](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/pool_worker.py#L874-L880)及[各 rank 的写入策略](https://github.com/vllm-project/vllm-ascend/blob/72a3fb8bd96d59768ef6d24b00a2b0deeb5d088c/vllm_ascend/distributed/kv_transfer/kv_pool/ascend_store/pool_worker.py#L321-L331)。

## 项目结构

| 目录 / 文件 | 说明 |
| --- | --- |
| [src/ui](src/ui/) | 页面模板、内联矢量图标、样式、表单交互、总览仪表盘与四页签公式面板 |
| [src/kv-cache](src/kv-cache/) | 模型目录（`models.json`）、并行约束、精度与投机布局、各 Stage KV 缓存组计算 |
| [src/metadata/index.mjs](src/metadata/index.mjs) | 有序版本注册表，首项为默认版本 |
| [src/metadata/versions](src/metadata/versions/) | 每个版本独立维护 ABI、源码提交、四组结构与分配定义及实测样本 |
| [src/metadata/abi.mjs](src/metadata/abi.mjs) | 公共结构体编译、堆分档与分配辅助函数 |
| [src/metadata/memcache](src/metadata/memcache/) | 公共 MemCache 驻留成本与 DRAM 池缩放算法 |
| [src/metadata/ubsio](src/metadata/ubsio/) | 公共 LocalFS 容量与文件对齐算法、WCache 容量与元数据预算算法 |
| [evidence](evidence/) | 按版本目录存放 C++ 探针原始输出 |
| [scripts](scripts/) | 单文件 HTML 构建脚本与 C++ 布局探针生成器 |
| [tests](tests/) | 版本隔离、元数据数值与离线浏览器回归 |
| [wrangler.jsonc](wrangler.jsonc) | Cloudflare Workers 静态资源发布配置 |
| `public/` | 本地构建产物目录（Git 忽略） |
| [licenses](licenses/) | 页面中引用的 MemCache C++ 声明所适用的上游许可协议 |

## 构建与验证

在项目根目录运行以下命令完成单元测试、构建及离线页面校验：

```sh
# 1. 缓存组、元数据预算与大容量（100T / 100P / 1000P）数值回归测试
node --test tests/metadata.test.mjs tests/group-layout.test.mjs tests/swa.test.mjs
node --test tests/state-checkpoints.test.mjs tests/state-dedup.test.mjs

# 可选源码交叉校验。目录内含 vllm-ascend 和 vllm 两个 Git 仓库及上述提交对象，使用 Python 3.11+。
node tests/compare-swa.mjs ../vllm
node tests/compare-state-checkpoints.mjs ../vllm

# 2. 构建单文件离线 HTML（或指定 public/index.html 用于线上发布）
node scripts/build-v2.mjs

# 3. 离线浏览器回归测试（通过 file:// 加载生成页面）
node tests/offline-v2.mjs "<Chrome 或 Chromium 可执行文件>" "<临时目录>"
```

- **缓存组回归**覆盖模型目录的全部条目，包括隐藏与归档模型。按 TP8、PP1、PCP1、DCP1、非 Layerwise、BF16、首选索引格式和 32K 序列分别测试投机关闭与开启。V4 系列请求块长 128，其余为 1,024，混合模型按实际生效块长计算。[容量基线](tests/fixtures/group-sizes.json) 每行按组记录组号、有效字节、分配字节、单序列物理 Key 数和首个 Key 字符串字节数。回放重建组的四项数值均为零。
- **状态源码校验**直接提取调度切分、分配、快照保留、尾部复制、哈希、写入过滤及 GVA 掩码，独立核对状态形状和容量基线。
- **滑窗源码校验**从指定提交提取请求哈希、保存计划、管理器掩码、整块迭代、GVA 候选和尾部发布方法，用模拟请求、页表与分片逐个比较写入位置和共享哈希。模拟结果只用于验证计算，实机占用还取决于实际调度、缓存命中和后端写入情况。
- **数值回归**：以对应上游提交的预算结果作为验收基线，同时覆盖 100T / 100P / 1000P `BigInt` 整字节计算。升级上游版本时，请先用目标构建的探针结果核准差异，再更新回归期望。
- **离线页面测试**通过 `file://` 加载产物，实际刷新页面并核对模型、参数、版本、Key 数及预算。测试还覆盖总览仪表盘、多序列估算、四页签公式面板、LocalFS 落盘明细、三池 1,000 PiB 与结构体增删改对预算总额和实测对照的影响。

## 元数据预算维护

每个版本在 `src/metadata/versions/<id>/` 下维护六个文件。`profile.mjs` 记录版本 ID、显示名、MemCache 参考提交日期 `commitDate`、两套 ABI 和源码版本。`observations.json` 保存该版本的实测对照，无样本的项目填 `null`。下表以 `latest/` 为例。

| 上游变化范围 | 维护文件 | 联动的计算结果 |
| --- | --- | --- |
| MemCache 对象、Blob、租约与索引节点 | [meta-service.mjs](src/metadata/versions/latest/meta-service.mjs) | DRAM 单 Key、共有 Key 增量、后端独驻、`MetaService` 总额与结构明细 |
| 本地描述符、索引与向量容量 | [local-service.mjs](src/metadata/versions/latest/local-service.mjs) | 三种驻留状态的 `LocalService` 开销、总额与结构明细 |
| UBSIO 文件索引、淘汰节点、文件尾或配额 | [localfs.mjs](src/metadata/versions/latest/localfs.mjs) | 单文件索引内存与磁盘字节、可容纳 Key 数与 LocalFS 明细 |
| WCache 待发布对象、内存池记录、PT 表与保留桶 | [wcache.mjs](src/metadata/versions/latest/wcache.mjs) | 各类对象按生命周期计费，池内记录在主机预算中仅计一次 |

新增版本时复制一个完整版本目录，设置新 ID 和显示名，填入对应的源码版本、结构定义和实测样本。在[版本注册表](src/metadata/index.mjs)的数组内追加一行导入，新版本即参与离线构建、页面切换和探针生成。

### 更新流程

1. **更新类型定义（`types`）**：
   - 普通聚合体按 `members` 的字段顺序、类型和数组长度自动推导对齐与填充。
   - 含继承、锁或 STL 实现细节的类，填写目标构建实测的 `size` 与 `align`。
   - 仅有堆块测量值的容器节点，使用 `heapBytes` 记录。具有完整 `size` 的类型可用 `embedded` 指定内嵌结构，供公式面板展开，外层大小由探针确定。
   - 源码路径、声明摘录和探针表达式与对应类型就近维护。
2. **同步分配关系（`allocations`）**：
   - 仅增减字段时调整对应类型即可；增删独立堆分配对象时，在同一模块同步更新 `allocations`。
   - `owners` 表示各驻留状态持有的份数，`keyCopies` 表示额外持有的 Key 字符串份数。
   - 内嵌成员随外层对象计费；向量按 `capacity × sizeof(元素)` 一次申请堆块；池内记录使用 `raw` 标记。
3. **测试与重新构建**：
   - 运行上述回归测试并重新生成 HTML。容器与文件索引堆增量样本维护在各版本的 [observations.json](src/metadata/versions/latest/observations.json)，页面会按实测 Key 长度并列展示观测值与现行估算值。

> **示例**：`MmcMemBlob` 在 `dram / shared / backend` 三种状态分别持有 1、2、1 份。若目标构建下 `sizeof` 从 120 B 增至 128 B，堆块从 128 B 增至 144 B，则单 Key 的 DRAM 预算、共有 Key 的后端增量和后端独驻预算各增加 16 B。相对地，LocalFS 的 `FileRecord` 为内嵌成员，其改动会经 `IndexedFile` 传导至外层哈希节点；若新增字段可落入现有填充空间，则不会改变堆开销。

### C++ 布局探针校验

当上游数据结构或编译环境发生变化时，可在对应项目的 Linux 构建环境中生成并运行 C++ 布局探针，核对 `sizeof`、`alignof`、堆块分档及租约释放后保留的桶空间。

探针命令最后一个参数为版本 ID，默认为 `latest`。例如 `node scripts/layout-probe.mjs generate memcache /tmp/memcache-1.3.1.cpp 1.3.1`，对应的校验命令为 `node scripts/layout-probe.mjs check memcache /tmp/memcache-1.3.1.txt 1.3.1`。按版本将原始输出保存在 `evidence/<id>/`。

下例中 `MEMCACHE_CPPFLAGS` 与 `UBSIO_CPPFLAGS` 为目标提交实际使用的头文件搜索路径和编译宏，`c++` 需使用目标工具链并在目标架构运行：

```sh
# 校验 MemCache 布局
node scripts/layout-probe.mjs generate memcache /tmp/memcache-layout.cpp
c++ -std=gnu++17 -O2 -ffunction-sections -fdata-sections -Wl,--gc-sections -fno-access-control -D_GLIBCXX_USE_CXX11_ABI=0 $MEMCACHE_CPPFLAGS /tmp/memcache-layout.cpp -o /tmp/memcache-layout
/tmp/memcache-layout > /tmp/memcache-layout.txt
node scripts/layout-probe.mjs check memcache /tmp/memcache-layout.txt

# 校验 UBSIO 布局
node scripts/layout-probe.mjs generate ubsio /tmp/ubsio-layout.cpp
c++ -std=gnu++17 -D_GLIBCXX_USE_CXX11_ABI=1 $UBSIO_CPPFLAGS /tmp/ubsio-layout.cpp -o /tmp/ubsio-layout
/tmp/ubsio-layout > /tmp/ubsio-layout.txt
node scripts/layout-probe.mjs check ubsio /tmp/ubsio-layout.txt
```

校验通过返回码为 `0`；若存在差异，工具会列出实测值与预算值并返回非零退出码。

#### 当前 ABI 基线

下表为 [latest/profile.mjs](src/metadata/versions/latest/profile.mjs) 声明的 ABI 与参考提交。

| 组件 | 预算基线环境 | 探针记录参考 | 备注 |
| --- | --- | --- | --- |
| MemCache | AArch64 · glibc 2.35 · libstdc++ ABI 0 | [x86-64 探针记录](evidence/latest/memcache-5c6f24a3-x86_64-abi0.layout) | x86-64 下 `MmcMemObjMeta` 为 136 B，[AArch64 编译结果](evidence/latest/memcache-5c6f24a3-aarch64-abi0.sizeof)为 144 B |
| UBSIO | x86-64 · glibc 2.43 · libstdc++ ABI 1 | [x86-64 探针记录](evidence/latest/ubsio-279f063d-x86_64-abi1.layout) | 对应 `ubsio-boostio` LocalFS 与 WCache 结构 |

## 许可与致谢

- 页面中引用的 MemCache C++ 结构体声明适用 [Mulan PSL v2](licenses/MulanPSL-2.0.txt) 许可协议。
- 页面右上角仓库图标来自 [Primer Octicons](https://github.com/primer/octicons/blob/main/icons/mark-github-16.svg)（MIT License）。
