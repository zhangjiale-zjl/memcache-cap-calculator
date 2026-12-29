# latest-12-28 元数据核验

2026-12-29 核对官方远端。展示日期取 MemCache 的提交日期，时区为 UTC+08:00。

| 组件 | 提交时间 | 探针记录 |
| --- | --- | --- |
| [MemCache master 5c6f24a3](https://gitcode.com/Ascend/memcache/commit/5c6f24a39991ff51c3fe92263cb6742f40395490) | 2026-12-28 21:31:52 | [AArch64 sizeof](memcache-5c6f24a3-aarch64-abi0.sizeof) · [x86-64 布局](memcache-5c6f24a3-x86_64-abi0.layout) |
| [UBSIO develop 279f063d](https://gitcode.com/openeuler/ubs-io/commit/279f063d2662e94806f897c4828cdabce340279e) | 2026-12-24 19:32:41 | [x86-64 布局](ubsio-279f063d-x86_64-abi1.layout) |

[全部远端标签](https://gitcode.com/Ascend/memcache/tags)和[正式发行列表](https://api.gitcode.com/api/v5/repos/Ascend/memcache/releases?per_page=100)核对至 v1.3.1。1.1、1.2、1.3 维护线对应的最新正式版本分别为 v1.1.6、v1.2.1、v1.3.1。release/1.3.2 和 release/1.5 仅有分支。已收录的 [v1.3.1 配对依据](../1.3.1/README.md)按发布日的 release/1.3 第一父链复核。

## 单 Key 稳态预算

物理 Key 长 156 B，每种介质单副本，空会话 ID，写租约已释放，SSD 元数据聚合。下表单位为 B/Key，已包含堆分档与桶摊销。

| 持有项 | 仅 DRAM | DRAM 与 SSD 共有 | 仅 SSD |
| --- | ---: | ---: | ---: |
| Meta 哈希节点，含视图和三组链接 | 128 | 128 | 128 |
| 哈希桶摊销 | 12 | 12 | 12 |
| MmcMemObjMeta | 160 | 160 | 160 |
| 对象持有的 Key 字符区 | 192 | 192 | 192 |
| Blob 链表节点 | 32 | 64 | 32 |
| MmcMemBlob | 128 | 256 | 128 |
| **MetaService** | **652** | **812** | **652** |
| **LocalService** | **336** | **384** | **384** |
| **LocalFS 索引** | **0** | **318** | **318** |
| **合计** | **988** | **1514** | **1354** |

按相同驻留状态与[上次收录的基线](https://github.com/zhangjiale-zjl/memcache-cap-calculator/blob/93af829873fe5af65bd3da58cd946b44d9154950/evidence/latest/README.md)对照，哈希节点增加 48 B，对象增加 16 B。仅 DRAM 与共有状态扣除独立 LRU 节点的 32 B，各增加 32 B。仅 SSD 增加 64 B。LocalService、LocalFS 的单位费用变化均为 0。已有 DRAM Key 再落盘需要 160 + 48 + 318 = 526 B。

## MemCache

- [哈希表](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/meta_service/mmc_meta_container_lru.cpp#L93)使用 [std::string_view](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/meta_service/mmc_meta_manager.h#L987) 指向[对象持有的 Key](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/meta_service/mmc_meta_manager.cpp#L2768)。ABI 0 长字符串分配为 align16(156 + 24 + 1 + 8) = 192 B。哈希节点含 8 B 后继、16 B 视图、80 B ValueLruItem 和 8 B 缓存哈希，sizeof 为 112 B，堆块 128 B。
- 每个 [IntrusiveLink](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/common/mmc_intrusive_list.h#L21) 含前驱与后继两个指针。主链、未固定链、已固定链的三组链接内嵌在同一个 ValueLruItem 中。仅 SSD 的节点即使不挂主链也保留这些字段。哨兵、计数和扫描游标按容器分片持有。[插入与挂链](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/meta_service/mmc_meta_container_lru.cpp#L391) · [摘链与删除](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/meta_service/mmc_meta_container_lru.cpp#L271)
- [MmcMemObjMeta](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/entities/mmc_mem_obj_meta.h#L406) 持有 32 位软固定引用计数和两项 64 位时间字段。对象未固定时字段仍常驻。AArch64 sizeof 为 144 B，堆块 160 B。[请求重试结果缓存](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/meta_service/mmc_meta_manager.cpp#L2536)按请求 ID 和重试窗口持有，淘汰候选的 Key 副本只在处理期间存在。
- [反向索引](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/meta_service/mmc_rank_blob_index.h#L27)的属主、前驱和后继已计入 120 B Blob。每份 [SSD 副本](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/meta_service/mmc_meta_manager.cpp#L2268)增加一个 Blob 和一个链表节点。[租约持有者](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/common/mmc_lease_holders.cpp#L31)可内联两名，扩容后回落至两名时释放向量。[读等待](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/entities/mmc_mem_obj_meta.h#L326)仅在有等待者时额外持有 56 B 对象，堆块 64 B。
- [LocalService](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/local_service/mmc_local_service_default.h#L96) 的树节点堆块 80 B，另有一份 192 B 字符区。每个 LocalBlobBackup 为 48 B。单槽向量堆块 64 B，双槽 112 B。[删除 DRAM 描述符](https://gitcode.com/Ascend/memcache/blob/5c6f24a39991ff51c3fe92263cb6742f40395490/src/memcache/csrc/local_service/mmc_local_service_default.cpp#L676)后向量保留双槽容量。

## UBSIO LocalFS 与 WCache

- [FileRecord](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/underfs/file_eviction_policy.h#L29) 的默认构造使用编译器推导的异常规范。六字符叶目录内联，加 32 位 Value 长度和 16 位附加长度共 40 B。IndexedFile 内嵌 24 B 淘汰链接和引用计数，sizeof 为 72 B。哈希节点 120 B，ABI 1 下堆块 128 B，Key 字符区 176 B，桶预算 14 B。[登记、回滚及删除](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/underfs/lru_eviction_policy.cpp#L111)均使用同一份文件索引。
- [文件格式上限](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/underfs/local_file_pack.h#L24)为 Key 256 B、Value 4294967295 B。预留和计量均按 align512(Value + Key 长度 + 11) 计算。[直写尾缓冲](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/underfs/local_system.cpp#L427)显式按 512 B 对齐，属于临时栈空间。4096 B Value 对应 167 B 尾部、345 B 填充、4608 B 逻辑文件和 8192 B 的 4 KiB 文件数据块。两级目录按占用数另外估算。
- [启动快照](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/underfs/local_system.cpp#L910)取 min(f_bavail, f_blocks) 乘分配单位，优先 f_frsize，取零时用 f_bsize。capacity_in_gb 为 0 时自动采用该可用量。非零配置为所有 slot 的总额度，按整 GiB 计，上限为 INT32_MAX，且必须严格小于可用字节数的 99%。总额度除以 deviceCount 向下取整，每 slot 至少 1 B。页面以单 slot、自动配额、启动时无存量文件为前提。页面容量填 0 关闭 LocalFS。
- [默认高水位](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/config/bio_config_instance.h#L113)为配额的 90%，可设 1～100%，默认检查间隔 10 秒，可设 1～3600 秒。[预留](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/underfs/local_system.cpp#L1207)计入写入中的字节。[按批淘汰](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/underfs/local_system.cpp#L1315)每轮按文件数的 10% 向上取整确定目标。页面分别估算高水位和池满时的 Key 数，两者都受实际磁盘块和目录占用约束。
- [WCache](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/cache/write/wcache_tier.h#L28) 直写记录 257 B，普通记录 512 B，WCacheSlice 和 WCacheSliceRef 各 104 B。对齐的恢复与删除栈缓冲、[批量读临时池](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/cache/cache_slice_operator.cpp#L36)按在途操作或内存池计量。[默认落盘水位为 0](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/config/bio_config_instance.h#L76)，[释放切片](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/cache/write/wcache.cpp#L1118)触发[删除索引](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/cache/write/wcache_manager.cpp#L245)。排空后逐 Key 只计 LocalFS 常驻索引。保留桶、每 PT 114688 B 的索引表、执行器环槽与监控数据均在逐 Key 稳态之外。[纯内存模式](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/config/bio_config_instance.cpp#L356)的 90% 初始水位另受 QoS 限制。[单进程内存容量](https://gitcode.com/openeuler/ubs-io/blob/279f063d2662e94806f897c4828cdabce340279e/ubsio-boostio/src/config/bio_config_instance.cpp#L79)配置上限 3072 GiB。

## 实测范围

两组源码均以 Linux GCC 15.2、glibc 2.43 头文件生成布局探针。MemCache 使用 libstdc++ ABI 0，另以 aarch64-linux-gnu-g++-15 对各探针类型生成 `char bytes_type[sizeof(T)]`，从汇编读取 `.size`。UBSIO 使用 ABI 1。页面 MemCache 预算沿用 AArch64 glibc 2.35 堆分档。

在 x86-64、glibc 2.43 独立进程下设置 `GLIBC_TUNABLES=glibc.malloc.tcache_count=0`，按 `mallinfo2().uordblks + mallinfo2().hblkhd` 取差。使用 156 B 唯一 Key、真实类型及 16 个哈希分片，给单 Blob 插入并释放写租约，节点同时挂入主链和未固定链。LocalService 依次插入、追加、删除首份备份。FileIndex 插入六字符叶目录的文件记录。[原始样本](../../src/metadata/versions/latest/observations.json)按组件和提交独立记录，单位换算如下。

| Key 数 | MetaService B/Key | Local 单槽 | Local 双槽及删除后 | LocalFS 索引 |
| ---: | ---: | ---: | ---: | ---: |
| 6400 | 634.958 | 336 | 384 | 316.848 |
| 100000 | 637.160 | 336 | 384 | 317.845 |

x86-64 对象 sizeof 为 136 B，堆块 144 B。10 万个 Key 的 164368 个桶摊销约 13.15 B/Key。架构差异与实际桶数解释了测量值和预算的主要差额。实测范围为进程内数据结构，整机服务 RSS 和 NPU 端到端请求量需单独采集。
