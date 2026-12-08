# MemCache & UBS IO 缓存容量计算器

**在线访问**：https://memcache-cap-calculator.zjl-tool.workers.dev/

面向 **vLLM Ascend** 推理场景的 KV Cache 容量与元数据内存预算工具，用于联合评估 **MemCache（DRAM）** 与 **UBSIO（WCache + LocalFS）** 多级缓存池的物理 Key 容纳量、主机内存开销及落盘索引成本。

支持直接在线使用，也可本地构建为**零依赖单文件 HTML**，无需后端服务，双击即可在浏览器中离线运行。

## 核心特性

- **模型与 KV 布局**：模型列表覆盖 Qwen、DeepSeek、GLM、Kimi、MiniMax。计算器按模型能力表筛选 MemCache 入池路径，非 Layerwise 与 GVA Layerwise 均明确不支持的模型自动隐藏。仅有一种可用路径时自动选定该路径。能力表标为待验证或未标注的路径按模型配置静态估算。
- **完整并行与推理参数**：支持 `TP` / `PP` / `PCP` / `DCP` / `KVPP` 并行策略、自定义 `block_size`、**数据集序列长度、复用间隔、前缀复用率和请求总数**、多种 KV/索引精度（BF16、FP16、INT8、FP8、MXFP8、FP4、TurboQuant 4-bit）以及投机推理（MTP、DSpark、EAGLE3）。
- **三池超大容量与多级联合建模**：DRAM 池、WCache 池与 LocalFS 总容量均支持最高 **1,000 PiB（`1,048,576,000 GiB`）**，支持 `G/GB/GiB`、`T/TB/TiB`、`P/PB/PiB` 单位输入并自动换算为 `GiB`；底层采用 `BigInt` 精确整字节计算，覆盖淘汰水位、4 KiB 池对齐分配、高水位/池满物理 Key 与各 PP Stage / 缓存组明细（自适应 `KiB / MiB / GiB` 展示）。
- **一体式总览仪表盘**：右侧总览按关注优先级呈现**内存预算开销**与**元数据预算开销**双 KPI、三栏 **KV Cache**（`单 Key` / `单序列` / `总序列`）、**元数据内存构成 SVG 环形图**以及 **DRAM / LocalFS 存储池高水位进度条**。
- **源码级元数据开销与四页签公式面板**：依据 C++ 结构体对齐与堆分配档位估算 `MetaService`、`LocalService` 和 `LocalFS` 文件索引的元数据内存（内存预算 = DRAM 池 + WCache 池 + 三项元数据之和）。底部「计算公式与依据」提供 **`核心公式` / `MemCache 元数据` / `UBSIO LocalFS` / `推算口径`** 四个平级页签，支持键盘切换、锚点跳转、宽屏双栏结构表、落盘增量与磁盘占用明细及历史实测对照。

## 快速开始

「数据集」采用 happy-infer `prefix_cache_generation` 的 `group_size=1` 口径。序列长度、复用间隔、前缀复用率、请求总数分别对应 `tokens`、`num_diff_prefix`、`fraction`、`num_prompts`。实际使用的前缀组数取复用间隔与请求总数的较小值，组内请求共享指定比例的前缀 token，其余 token 按独立后缀估算。

「总序列」和「当前数据集全部落盘」按各缓存组实际保留的块去重。共享前缀只覆盖完整块，滑窗取序列尾部保留块的交集，循环状态检查点按完整块均匀分布估算。结果表示这组请求的总存储需求，池高水位按配置容量单独计算。

- **在线使用**：直接打开 [https://memcache-cap-calculator.zjl-tool.workers.dev/](https://memcache-cap-calculator.zjl-tool.workers.dev/)，即开即用。
- **本地离线构建**：确保本机已安装 Node.js，在项目根目录执行：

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

### 并行配置

下表列出非 Layerwise 路径可用于容量估算的组合。PCP 在改变入池分片或参与 DCP、KVPP 容量组合的模型上可选。可选的 PCP 和 TP 取 1～16 的 2 次幂，PP 取不超过主干层数的 2 次幂。模型矩阵标为待验证或已停止维护的条目，按适用的后端规则估算。[模型支持矩阵](https://github.com/vllm-project/vllm-ascend/blob/89a6a8e09f9eec697977ebd5736cb4965912cf3f/docs/source/user_guide/support_matrix/supported_models.md)

| 模型 | PCP | DCP / KVPP |
| --- | --- | --- |
| DeepSeek V4 Flash、Pro 及其修订版，V4.1 Flash 及 1017 | 固定 PCP1。同一前缀由 PCP rank 分工写入完整 KV 块 | DCP1，KVPP 关闭 |
| Qwen3-32B、MiniMax-M2.5、M2.7 | 固定 PCP1。普通 GQA 后端按相同的物理块规格和数量入池 | DCP1，KVPP 关闭 |
| DeepSeek-R1、V3.2，GLM-5 至 5.3 的非混合 MLA/SFA | 可选 PCP | 独立 MLA DCP 须整除 TP，稀疏 SFA 取 DCP=TP。联合 DCP 取 PCP 或 TP × PCP。KVPP 按 TP × PCP 分层并使用 DCP1 |
| Kimi-K3、K3.1-Pro | TP × PCP 须整除 KDA 状态头数 | K3 可单独启用 DCP。K3.1-Pro 支持 PCP 与 DCP 联用。KVPP 关闭 |
| GLM-5.3-Flash、Qwen3.8-Flash-Next | TP × PCP 须整除循环状态头数 | DCP1，KVPP 关闭 |
| 其余可选 Qwen 的普通 GDN 布局，MiniMax-M3、M3.1-Flash | PCP1 | DCP1，KVPP 关闭 |

GVA Layerwise 使用 PCP1。Qwen3.8-27B 在 A3、950DT 等典配可按其 Qwen3.5 实现的 `SupportsPP` 接口估算 PP。300I Duo 典配使用 PP1。[上下文并行](https://docs.vllm.ai/projects/ascend/en/latest/user_guide/feature_guide/context_parallel.html) · [KVPP](https://docs.vllm.ai/projects/ascend/en/latest/user_guide/feature_guide/kvpp.html) · [PP 实现条件](https://docs.vllm.ai/projects/ascend/en/latest/user_guide/feature_guide/pipeline_parallel.html) · [Qwen3.8-27B 部署](https://docs.vllm.ai/projects/ascend/en/latest/tutorials/models/Qwen3.8-27B.html)

## 项目结构

| 目录 / 文件 | 说明 |
| --- | --- |
| [src/ui](src/ui/) | 页面模板、内联矢量图标、样式、表单交互、总览仪表盘与四页签公式面板 |
| [src/kv-cache](src/kv-cache/) | 模型目录（`models.json`）、并行约束、精度与投机布局、各 Stage KV 缓存组计算 |
| [src/metadata/memcache](src/metadata/memcache/) | `MetaService`、`LocalService`、物理 Key 与 DRAM 池预算定义 |
| [src/metadata/ubsio](src/metadata/ubsio/) | `LocalFS` 和 `WCache` 的容量、文件对齐与元数据预算定义 |
| [evidence](evidence/) | 对应源码版本的 RPC / 文件索引实测记录与 C++ 布局探针输出 |
| [scripts](scripts/) | 单文件 HTML 构建脚本与 C++ 布局探针生成器 |
| [tests](tests/) | 元数据数值回归测试（17 项）与离线浏览器端到端验证 |
| [wrangler.jsonc](wrangler.jsonc) | Cloudflare Workers 静态资源发布配置 |
| `public/` | 本地构建产物目录（Git 忽略） |
| [licenses](licenses/) | 页面中引用的 MemCache C++ 声明所适用的上游许可协议 |

## 构建与验证

在项目根目录运行以下命令完成单元测试、构建及离线页面校验：

```sh
# 1. 元数据预算与大容量（100T / 100P / 1000P）数值回归测试
node --test tests/metadata.test.mjs

# 2. 构建单文件离线 HTML（或指定 public/index.html 用于线上发布）
node scripts/build-v2.mjs

# 3. 离线浏览器回归测试（通过 file:// 加载生成页面）
node tests/offline-v2.mjs "<Chrome 或 Chromium 可执行文件>" "<临时目录>"
```

- **数值回归**：以对应上游提交的预算结果作为验收基线，同时覆盖 100T / 100P / 1000P `BigInt` 整字节计算。升级上游版本时，请先用目标构建的探针结果核准差异，再更新回归期望。
- **离线页面测试**：直接通过 `file://` 加载产物，验证总览仪表盘、多序列估算、四页签公式面板、LocalFS 落盘明细、三池 1,000 PiB 与结构体增删改对预算总额和实测对照的影响。

## 元数据预算维护

页面中的结构明细、计价公式和容量汇总均由 `src/metadata/` 中的单一数据源驱动，对应关系如下：

| 上游变化范围 | 维护文件 | 联动的计算结果 |
| --- | --- | --- |
| MemCache 对象、Blob、租约与索引节点 | [meta-service.mjs](src/metadata/memcache/meta-service.mjs) | DRAM 单 Key、共有 Key 增量、后端独驻、`MetaService` 总额与结构明细 |
| 本地描述符、索引与向量容量 | [local-service.mjs](src/metadata/memcache/local-service.mjs) | 三种驻留状态的 `LocalService` 开销、总额与结构明细 |
| UBSIO 文件索引、淘汰节点、文件尾或配额 | [localfs.mjs](src/metadata/ubsio/localfs.mjs) | 单文件索引内存与磁盘字节、可容纳 Key 数与 LocalFS 明细 |
| WCache 待发布对象、内存池记录、PT 表与保留桶 | [wcache.mjs](src/metadata/ubsio/wcache.mjs) | 各类对象按生命周期计费，池内记录在主机预算中仅计一次 |

### 更新流程

1. **更新类型定义（`types`）**：
   - 普通聚合体按 `members` 的字段顺序、类型和数组长度自动推导对齐与填充。
   - 含继承、锁或 STL 实现细节的类，填写目标构建实测的 `size` 与 `align`。
   - 仅有堆块测量值的容器节点，使用 `heapBytes` 记录。
   - 源码路径、声明摘录和探针表达式与对应类型就近维护。
2. **同步分配关系（`allocations`）**：
   - 仅增减字段时调整对应类型即可；增删独立堆分配对象时，在同一模块同步更新 `allocations`。
   - `owners` 表示各驻留状态持有的份数，`keyCopies` 表示额外持有的 Key 字符串份数。
   - 内嵌成员随外层对象计费；向量按 `capacity × sizeof(元素)` 一次申请堆块；池内记录使用 `raw` 标记。
3. **测试与重新构建**：
   - 运行上述回归测试并重新生成 HTML。历史 RPC 与文件索引实测样本维护在 [metadata-observations.json](evidence/metadata-observations.json)，页面会按实测 Key 长度并列展示观测值与现行估算值。

> **示例**：`MmcMemBlob` 在 `dram / shared / backend` 三种状态分别持有 1、2、1 份。若目标构建下 `sizeof` 从 136 B 增至 144 B，堆块从 144 B 增至 160 B，则单 Key 的 DRAM 预算、共有 Key 的后端增量和后端独驻预算各增加 16 B。相对地，LocalFS 的 `FileRecord` 为内嵌成员，其改动会经 `IndexedFile` 传导至外层哈希节点；若新增字段可落入现有填充空间，则不会改变堆开销。

### C++ 布局探针校验

当上游数据结构或编译环境发生变化时，可在对应项目的 Linux 构建环境中生成并运行 C++ 布局探针，核对 `sizeof`、`alignof`、堆块分档及租约释放后保留的桶空间。

下例中 `MEMCACHE_CPPFLAGS` 与 `UBSIO_CPPFLAGS` 为目标提交实际使用的头文件搜索路径和编译宏，`c++` 需使用目标工具链并在目标架构运行：

```sh
# 校验 MemCache 布局
node scripts/layout-probe.mjs generate memcache /tmp/memcache-layout.cpp
c++ -std=gnu++17 -O2 -ffunction-sections -fdata-sections -Wl,--gc-sections -fno-access-control -D_GLIBCXX_USE_CXX11_ABI=0 $MEMCACHE_CPPFLAGS /tmp/memcache-layout.cpp -o /tmp/memcache-layout
/tmp/memcache-layout > /tmp/memcache-layout.txt
node scripts/layout-probe.mjs check memcache /tmp/memcache-layout.txt

# 校验 UBSIO 布局
node scripts/layout-probe.mjs generate ubsio /tmp/ubsio-layout.cpp
c++ -std=gnu++14 -D_GLIBCXX_USE_CXX11_ABI=1 $UBSIO_CPPFLAGS /tmp/ubsio-layout.cpp -o /tmp/ubsio-layout
/tmp/ubsio-layout > /tmp/ubsio-layout.txt
node scripts/layout-probe.mjs check ubsio /tmp/ubsio-layout.txt
```

校验通过返回码为 `0`；若存在差异，工具会列出实测值与预算值并返回非零退出码。

#### 当前 ABI 基线

指针宽度、字符串 ABI、分配器参数与源码版本统一记录在 [abi.mjs](src/metadata/abi.mjs)：

| 组件 | 预算基线环境 | 探针记录参考 | 备注 |
| --- | --- | --- | --- |
| MemCache | AArch64 · glibc 2.35 · libstdc++ ABI 0 | [x86-64 探针记录](evidence/memcache-409a63d3-x86_64-abi0.layout) | x86-64 下 `MmcMemObjMeta` 为 136 B，AArch64 基线为 144 B |
| UBSIO | x86-64 · glibc 2.43 · libstdc++ ABI 1 | [x86-64 探针记录](evidence/ubsio-7516850f-x86_64-abi1.layout) | 对应 `ubsio-boostio` LocalFS 与 WCache 结构 |

## 许可与致谢

- 页面中引用的 MemCache C++ 结构体声明适用 [Mulan PSL v2](licenses/MulanPSL-2.0.txt) 许可协议。
- 页面右上角仓库图标来自 [Primer Octicons](https://github.com/primer/octicons/blob/main/icons/mark-github-16.svg)（MIT License）。
