# v1.3.1 布局核验

本目录对应 [MemCache v1.3.1](https://gitcode.com/Ascend/memcache/commit/9922c255e915f0af42545ee8056878abb49ac7c5) 与 [UBSIO release/1.3](https://gitcode.com/openeuler/ubs-io/commit/ac2485528f6a33e7ad579ad3cbc0234b4c151a74)。

| 记录 | 取得方式 |
| --- | --- |
| [MemCache AArch64 sizeof](memcache-9922c255-aarch64-abi0.sizeof) | GCC 15.2 AArch64 交叉编译，glibc 2.43 头文件，libstdc++ ABI 0 |
| [MemCache x86-64 布局](memcache-9922c255-x86_64-abi0.layout) | 在 Linux x86-64 上运行发布标签的布局探针，glibc 2.43，ABI 0 |
| [UBSIO x86-64 布局](ubsio-ac248552-x86_64-abi1.layout) | 在 Linux x86-64 上运行分支提交的布局探针，glibc 2.43，ABI 1 |

AArch64 使用两个提交各自的真实头文件，并与[同工具链编译的 11 月 24 日基线](../latest/memcache-409a63d3-aarch64-abi0.sizeof)对照。复核时可在生成的 MemCache 探针末尾加入以下全局声明，使用目标编译器、原有头文件路径、`-D_GLIBCXX_USE_CXX11_ABI=0 -fno-access-control -S` 编译。汇编中各符号的 `.size` 即对应结构体的字节数。

```cpp
using namespace ock::mmc;
using Lru = MmcMetaContainerLRU<std::string, MmcMemObjMetaPtr>;
extern "C" {
char bytes_lru_item[sizeof(Lru::ValueLruItem)];
char bytes_meta_map[sizeof(HashNode<decltype(Lru::metaMap_)>)];
char bytes_mem_obj_meta[sizeof(MmcMemObjMeta)];
}
```

页面按 AArch64 的结构大小及配置的 glibc 堆分档估算 MemCache 费用。x86-64 上发布版 `MmcMemObjMeta` 为 128 B，AArch64 上为 136 B。发布版 RPC 进程堆增量尚无独立样本。

UBSIO 的 8 个探针项来自 WCache 与 Flow。`LocalSystem::Put` 将 Value 按原长度写入文件，按 Key 的 SHA-256 计算路径。逐 Key 常驻索引、文件尾和内置淘汰水位由该提交的源码核对。[后端注册](https://gitcode.com/openeuler/ubs-io/blob/ac2485528f6a33e7ad579ad3cbc0234b4c151a74/ubsio-boostio/src/underfs/file_system_factory.h#L50) · [落盘实现](https://gitcode.com/openeuler/ubs-io/blob/ac2485528f6a33e7ad579ad3cbc0234b4c151a74/ubsio-boostio/src/underfs/local_system.cpp#L126)
