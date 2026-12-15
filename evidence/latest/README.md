# latest-12-14 元数据核验

| 组件 | 官方源码 | 核验记录 |
| --- | --- | --- |
| MemCache master | [46092f2a](https://gitcode.com/Ascend/memcache/commit/46092f2a069804f6369960e57baf4cb4d8a9ad63) | [AArch64 编译结果](memcache-46092f2a-aarch64-abi0.sizeof) · [x86-64 探针](memcache-46092f2a-x86_64-abi0.layout) |
| UBSIO develop | [3e66890d](https://gitcode.com/openeuler/ubs-io/commit/3e66890db7f3981ac1e2abc429f6c9cef7a0d3b9) | [x86-64 探针](ubsio-3e66890d-x86_64-abi1.layout) |

## MemCache

采用常规单副本、空会话 ID、聚合 SSD 元数据。计算器沿用 AArch64 glibc 2.35、libstdc++ ABI 0 的堆分档。以 156 B Key 为例，字符区请求 156 + 24 + 1 B，含分配器开销并对齐后为 192 B。下表各项均为每个物理 Key 的分配字节，已含堆对齐。

| MetaService 持有项 | 仅 DRAM | 两层共有 | DRAM 淘汰后仅 SSD |
| --- | ---: | ---: | ---: |
| 哈希节点，含 Key 视图 | 80 | 80 | 80 |
| 哈希桶摊销预算 | 12 | 12 | 12 |
| LRU 节点，保存视图地址 | 32 | 32 | 0 |
| MmcMemObjMeta | 144 | 144 | 144 |
| 对象持有的 Key 字符区 | 192 | 192 | 192 |
| Blob 链表节点 | 32 | 64 | 32 |
| MmcMemBlob | 128 | 256 | 128 |
| **合计** | **620** | **780** | **588** |

生产容器以 `std::string_view` 为键。对象在发布前设置 `key_`，哈希表引用该字符串，LRU 节点保存哈希节点中视图的地址。每个 MetaService 对象计一份 Key 字符区。反向索引的属主、前驱和后继指针已包含在 120 B 的 Blob 内，链头按 rank 和介质建立。[容器实例化](https://gitcode.com/Ascend/memcache/blob/46092f2a069804f6369960e57baf4cb4d8a9ad63/src/memcache/csrc/meta_service/mmc_meta_manager.h#L345) · [对象初始化](https://gitcode.com/Ascend/memcache/blob/46092f2a069804f6369960e57baf4cb4d8a9ad63/src/memcache/csrc/meta_service/mmc_meta_manager.cpp#L2526) · [双层索引插入](https://gitcode.com/Ascend/memcache/blob/46092f2a069804f6369960e57baf4cb4d8a9ad63/src/memcache/csrc/meta_service/mmc_meta_container_lru.cpp#L217) · [反向索引](https://gitcode.com/Ascend/memcache/blob/46092f2a069804f6369960e57baf4cb4d8a9ad63/src/memcache/csrc/meta_service/mmc_rank_blob_index.h#L27)

`MmcMetaLeaseManager` 占 48 B，内含 32 B 的 `MmcLeaseHolders`。两个 ID 可内联，第三个触发容量为 4 的向量，回落至两个时释放。每个有等待者的 Key 共享一个 56 B 的 `ReadWaitState`，堆块为 64 B，最后一名等待者离开时释放。常驻预算按租约释放和等待结束后的状态计量。[持有者生命周期](https://gitcode.com/Ascend/memcache/blob/46092f2a069804f6369960e57baf4cb4d8a9ad63/src/memcache/csrc/common/mmc_lease_holders.cpp#L31) · [读等待生命周期](https://gitcode.com/Ascend/memcache/blob/46092f2a069804f6369960e57baf4cb4d8a9ad63/src/memcache/csrc/entities/mmc_mem_obj_meta.h#L187)

LocalService 的树节点占 80 B 堆块，Key 字符区占 192 B。`LocalBlobBackup` 含 40 B 的描述符和 8 B 的字符串对象。单槽向量占 64 B 堆块，双槽占 112 B。删除 DRAM 项后，SSD 项沿用双槽容量。三种状态分别为 **336、384、384 B/Key**。[备份结构](https://gitcode.com/Ascend/memcache/blob/46092f2a069804f6369960e57baf4cb4d8a9ad63/src/memcache/csrc/local_service/mmc_local_service_default.h#L39) · [插入与删除](https://gitcode.com/Ascend/memcache/blob/46092f2a069804f6369960e57baf4cb4d8a9ad63/src/memcache/csrc/local_service/mmc_local_service_default.cpp#L678)

## UBSIO

文件索引的 `FileRecord` 包含叶目录、32 位 Value 长度和 16 位额外字节数。6 字符叶目录内联。哈希节点占 120 B，分配 128 B 堆块。156 B Key 的字符区占 176 B，桶摊销预算 14 B，合计 **318 B/Key**。[文件记录](https://gitcode.com/openeuler/ubs-io/blob/3e66890db7f3981ac1e2abc429f6c9cef7a0d3b9/ubsio-boostio/src/underfs/file_eviction_policy.h#L29)

新写入文件按 `align512(Value + Key 长度 + 11)` 预留并计量，4 KiB 文件系统数据块单独对齐。以 4,096 B Value、156 B Key 为例，尾部元数据为 167 B，直写填充 345 B，配额扣减 4,608 B，磁盘数据块 8,192 B。默认单 slot 逻辑配额为总容量的 90%，逻辑高水位为配额的 90%。[写入路径](https://gitcode.com/openeuler/ubs-io/blob/3e66890db7f3981ac1e2abc429f6c9cef7a0d3b9/ubsio-boostio/src/underfs/local_system.cpp#L380)

WCache 的 `WCacheSlice` 占 104 B。直写 LocalFS 的紧凑记录占 257 B，纯内存记录占 512 B。默认水位为 0，落盘回调从 WCache 索引删除条目。总览按稳态计算逐 Key 文件索引，WCache 池容量计入主机预算，进程固定表和保留桶单独估算。[记录定义](https://gitcode.com/openeuler/ubs-io/blob/3e66890db7f3981ac1e2abc429f6c9cef7a0d3b9/ubsio-boostio/src/cache/write/wcache_tier.h#L28) · [索引回收](https://gitcode.com/openeuler/ubs-io/blob/3e66890db7f3981ac1e2abc429f6c9cef7a0d3b9/ubsio-boostio/src/cache/write/wcache_manager.cpp#L245)

## 编译与容器堆测量

使用 GCC 15.2、glibc 2.43 头文件和真实源码。MemCache 的 AArch64 结果由交叉编译器对探针所列类型生成 `char bytes_type[sizeof(T)]`，读取汇编中的 `.size`。UBSIO 使用 ubs-comm 的 `ed86970e` 头文件。

在 Linux x86-64 独立进程中设置 `GLIBC_TUNABLES=glibc.malloc.tcache_count=0`，使用 `mallinfo2().uordblks + mallinfo2().hblkhd` 计算增量。每组使用 156 B 唯一 Key，MemCache 使用真实对象、单 Blob 链表、16 个哈希分片及 LRU 链表，插入并释放一名租约持有者。LocalService 依次插入一份备份、追加第二份、删除第一份。UBSIO 以真实 FileIndex 插入 6 字符叶目录及记录。样本覆盖容器分配，完整 RPC 服务的进程开销另计。[原始样本](../../src/metadata/versions/latest/observations.json)

| Key 数 | MetaService | LocalService 单槽 | LocalService 双槽 | LocalFS 索引 |
| ---: | ---: | ---: | ---: | ---: |
| 6,400 | 602.913 | 336 | 384 | 316.848 |
| 100,000 | 605.157 | 336 | 384 | 317.845 |

单位为 B/Key。x86-64 的 `MmcMemObjMeta` 为 120 B，对应 128 B 堆块。AArch64 为 128 B，对应 144 B 堆块。10 万个 Key 的 16 个分片共有 164,368 个桶，按 8 B 指针计算约为 13.15 B/Key。架构差异和实际桶数解释了实测与预算的主要差额。
