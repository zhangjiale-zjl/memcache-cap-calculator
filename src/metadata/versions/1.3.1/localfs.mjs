// release/1.3 LocalSystem resolves the SHA-256 path on each operation.
export const localFsLayout = {
  name: "UBSIO LocalFS",
  types: {},
  allocations: [],
  disk: {keyInFooter: false, footerFixed: 0, block: 4096, firstDirectories: 256, leafDirectories: 1048576,
    source: "ubsio-boostio/src/underfs/local_system.cpp"}
};
