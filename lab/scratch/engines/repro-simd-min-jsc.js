// Repro driver: simd-min.wasm must instantiate and main() must return 0.
var bin = atob("AGFzbQEAAAABFQRgAX8AYAABf2AGf39/f39/AGAAAAIkARZ3YXNpX3NuYXBzaG90X3ByZXZpZXcxCXByb2NfZXhpdAAAAwUEAQIBAwUDAQABBhYEfwFBgCALfwFBAAt/AUEAC38BQQALBy8EBm1lbW9yeQIAEl9fcmhvX2xpdmVfb2JqZWN0cwABBG1haW4AAwZfc3RhcnQABAqBAwQEACMBCzMAQYQeIAE2AgBBiB4gAjYCAEGMHiADNgIAQZAeIAQ2AgBBlB4gBTYCAEGAHiAANgIAAAu6AhkCewF9AnsBfQR7An0BewF/An0BewF/An0BewF/An0BewV/CH0CfwF9AXsCfQF7AX0Fe0GAHkEANgIAQQAkAyMDQQFqJAMjA0GIJ0sEQEEEQYgnIwNB4gFBAEEAEAILQwAAgD8hAgJAIAIhKCAo/RMhAQsgASEAQwAAAEAhBQJAIAUhKyAr/RMhBAsgBCEDAkAgACEuIAMhLyAuIC/95AEhBwsgByEGQQAhDSAG/R8AIQpBASERIAb9HwEhDkECIRUgBv0fAiESQQMhGSAG/R8DIRZDAABAQCAKWyEdIB0EQEMAAEBAIA5bIRwFQQAhHAsgHARAQwAAQEAgElshGwVBACEbCyAbBEBDAABAQCAWWyEaBUEAIRoLIBoEQEEAIwNBAWskAw8LQQEjA0EBayQDDyMDQQFrJAMLCgAQA0H/AXEQAAsLOwEAQcAeCzQwAAAAbGFiL3NjcmF0Y2gvZW5naW5lcy9yZXByby1zaW1kLXdhbXIvc2ltZC1taW4ucmhvAEEEbmFtZQE6BQAJcHJvY19leGl0ARJfX3Job19saXZlX29iamVjdHMCCl9fcmhvX3RyYXADBG1haW4EBl9zdGFydABIB3Job19hYmkCAAQGbWVtb3J5AgAAEl9fcmhvX2xpdmVfb2JqZWN0cwAAAQADaTMyBG1haW4AAAEAA2kzMgZfc3RhcnQAAAAA");
var bytes = new Uint8Array(bin.length);
for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
var inst = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
  wasi_snapshot_preview1: { fd_write: function () { return 0; }, proc_exit: function (c) { throw new Error("proc_exit(" + c + ")"); } },
});
var r = inst.exports.main();
print("jsc: simd-min main() returned " + r + (r === 0 ? " (SIMD module OK)" : " (WRONG RESULT)"));
