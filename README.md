# MemCache & UBS IO 缓存容量计算器

**在线访问**：https://memcache-cap-calculator.zjl-tool.workers.dev/

面向 **vLLM Ascend** 推理场景的 KV Cache 容量与元数据内存预算工具，用于联合评估 **MemCache（DRAM）** 与 **UBSIO（WCache + LocalFS）** 多级缓存池的物理 Key 容纳量、主机内存开销及落盘索引成本。

支持直接在线使用，也可本地构建为**零依赖单文件 HTML**，无需后端服务，双击即可在浏览器中离线运行。

## 核心特性

- **主流大模型与复杂 KV 布局**：内置 31 款模型配置（覆盖 Qwen、DeepSeek、GLM、Kimi、MiniMax 系列），支持 GQA/MHA、MLA、SFA、GDN、QSA+GDN+PLE、KDA、压缩 MLA + 滑窗、MSA 等架构。
- **完整并行与推理参数**：支持 `TP` / `PP` / `PCP` / `DCP` / `KVPP` 并行策略、自定义 `block_size` 与序列长度、多种 KV/索引精度（BF16、FP16、INT8、FP8、MXFP8、FP4、TurboQuant 4-bit）以及投机推理（MTP、DSpark、EAGLE3）。
- **多级存储容量联合建模**：统一核算 DRAM 池、WCache 内存池与 LocalFS 文件系统的配置容量、淘汰水位、4 KiB 池对齐分配、跨层热 Key 去重以及各 PP Stage / 缓存组明细。
- **源码级元数据开销与实测对照**：依据 C++ 结构体对齐与堆分配档位估算 `MetaService`、`LocalService` 和 `LocalFS` 文件索引的元数据内存。内存预算为 DRAM 池、WCache 池和这三项元数据之和。页面提供结构公式、完整 `PoolKey` 示例及历史实测对比。

## 快速开始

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

### 存储层组合模式

在页面「池化配置」中，可通过调整 UBSIO 参数快速切换部署形态：

| 配置方式 | 生效模式 | 说明 |
| --- | --- | --- |
| `WCache 池容量 = 0` | 仅 MemCache DRAM | 自动关闭 UBSIO 并将 LocalFS 容量清零 |
| `WCache > 0` 且 `LocalFS = 0` | MemCache DRAM + UBSIO WCache | 仅启用 UBSIO 内存写缓存，不计落盘索引 |
| `WCache > 0` 且 `LocalFS > 0` | MemCache DRAM + UBSIO WCache + LocalFS | 完整多级缓存，计入落盘文件数据块、目录及常驻文件索引 |

## 项目结构

| 目录 | 说明 |
| --- | --- |
| [src/ui](src/ui/) | 页面模板、样式、表单交互、容量总览与元数据公式展示 |
| [src/kv-cache](src/kv-cache/) | 模型目录（`models.json`）、并行约束、精度与投机布局、各 Stage KV 缓存组计算 |
| [src/metadata/memcache](src/metadata/memcache/) | `MetaService`、`LocalService`、物理 Key 与 DRAM 池预算定义 |
| [src/metadata/ubsio](src/metadata/ubsio/) | `LocalFS` 和 `WCache` 的容量、文件对齐与元数据预算定义 |
| [evidence](evidence/) | 对应源码版本的 RPC / 文件索引实测记录与 C++ 布局探针输出 |
| [scripts](scripts/) | 单文件 HTML 构建脚本与 C++ 布局探针生成器 |
| [tests](tests/) | 元数据数值回归测试与离线浏览器端到端验证 |
| `public/` | 本地构建产物目录 |
| [licenses](licenses/) | 页面中引用的 MemCache C++ 声明所适用的上游许可协议 |

## 构建与验证

在项目根目录运行以下命令完成单元测试、构建及离线页面校验：

```sh
# 1. 元数据预算数值回归测试
node --test tests/metadata.test.mjs

# 2. 构建单文件离线 HTML
node scripts/build-v2.mjs

# 3. 离线浏览器回归测试（通过 file:// 加载生成页面）
node tests/offline-v2.mjs "<Chrome 或 Chromium 可执行文件>" "<临时目录>"
```

- **数值回归**：以对应上游提交的预算结果作为验收基线。升级上游版本时，请先用目标构建的探针结果核准差异，再更新回归期望。
- **离线页面测试**：直接通过 `file://` 加载产物，验证结构体增删改对预算总额、分组明细与实测对照展示的影响。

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
