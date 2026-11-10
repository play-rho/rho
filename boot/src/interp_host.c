// interp_host.c — the interpreter's WASI host surface, carved
// from interp.c (the 2,000-line law's staged repayment, session
// 127): host_fd_write, the filetype/dirent helpers, put_filestat,
// host_path_op, and call_import's whole dispatch table. The
// executor side (trap/cap capture) stays in interp.c and rides
// the interp_i.h seam — the C mirror of the rho tree's run_host
// cut. A pure move: the lines verbatim, call_import alone losing
// static (the cross-TU seat), cap_on/g_trace_host going extern.
#if !defined(__APPLE__)
#define _DEFAULT_SOURCE
#endif
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <inttypes.h>
#include <sys/stat.h>
#include <dirent.h>
#include <poll.h>
#include <string.h>
#include <stdlib.h>
#include "wasm.h"
#include "diag.h"
#include "kernel.h"
#include "interp_i.h"

// F5: the pinned host-args channel (driver.c's seat) — when a
// `rho run x.rho -- args` form installed argv, the args shims
// answer IT (the determinism law holds: the USER pinned them);
// the default stays the empty shim
extern const char **g_host_argv;
extern u32 g_host_argc;

// write the pinned argv into memory per the WASI args protocol:
// pointers array then the packed string bytes; returns the total
static u32 host_args_write(Exe *x, u64 argv_ptr, u64 argv_buf_ptr) {
    u32 total = 0;
    for (u32 i = 0; i < g_host_argc; i++)
        total += (u32)strlen(g_host_argv[i]) + 1;
    if (g_host_argc * 4 <= (u64)x->mem_pages * 65536ULL
        && total <= (u64)x->mem_pages * 65536ULL) {
        u64 p = argv_buf_ptr;
        for (u32 i = 0; i < g_host_argc; i++) {
            u32 off = (u32)(p - argv_buf_ptr);
            memcpy(x->mem + argv_ptr + (u64)i * 4, &off, 4);
            usize l = strlen(g_host_argv[i]);
            memcpy(x->mem + p, g_host_argv[i], l);
            x->mem[p + l] = 0;
            p += l + 1;
        }
    }
    return total;
}

// wasi host: fd_write(fd, iovs, iovs_len, nwritten_ptr) -> errno
static u32 host_fd_write(Exe *x, u64 fd, u64 iovs, u64 iovs_len, u64 nwr) {
    u64 written = 0;
    if (fd != 1 && fd != 2) {
        // a real descriptor (std.io files): plain write(2)
        for (u64 i = 0; i < iovs_len; i++) {
            u64 iovec = iovs + i * 8;
            if (iovec + 8 > (u64)x->mem_pages * 65536ULL) return 8;
            u32 ptr, len;
            memcpy(&ptr, x->mem + iovec, 4);
            memcpy(&len, x->mem + iovec + 4, 4);
            if ((u64)ptr + len > (u64)x->mem_pages * 65536ULL) return 8;
            ssize_t n = write((int)fd, x->mem + ptr, len);
            if (n < 0) {
                if (g_trace_host < 0)
                    g_trace_host = getenv("RHO_TRACE_HOST") ? 1 : 0;
                if (g_trace_host)
                    fprintf(stderr, "[host] write(%" PRIu64 ") failed: %s\n",
                            fd, strerror(errno));
                if (nwr + 4 <= (u64)x->mem_pages * 65536ULL) {
                    u32 z = 0;
                    memcpy(x->mem + nwr, &z, 4);
                }
                return 8;
            }
            written += (u64)n;
        }
        if (nwr + 4 <= (u64)x->mem_pages * 65536ULL)
            memcpy(x->mem + nwr, &written, 4);
        return 0;
    }
    FILE *out = fd == 2 ? stderr : stdout;
    for (u64 i = 0; i < iovs_len; i++) {
        u64 iovec = iovs + i * 8;
        if (iovec + 8 > x->mem_pages * 65536ULL) return 8;
        u32 ptr, len;
        memcpy(&ptr, x->mem + iovec, 4);
        memcpy(&len, x->mem + iovec + 4, 4);
        if ((u64)ptr + len > x->mem_pages * 65536ULL) return 8;
        if (cap_on && (fd == 1 || fd == 2)) {
            cap_append(fd, x->mem + ptr, len);
        } else {
            fwrite(x->mem + ptr, 1, len, out);
        }
        written += len;
    }
    if (nwr + 4 <= (u64)x->mem_pages * 65536ULL)
        memcpy(x->mem + nwr, &(u32){ (u32)written }, 4);
    fflush(out);
    return 0;
}

// ---- the 0.2.2 fs shim helpers -------------------------------------------------------
//
// preview1 filetype law: unknown 0, block 1, char 2, directory 3,
// regular 4, socket_dgram 5, socket_stream 6, symlink 7 (fifo and
// other exotics fold to unknown — nothing pins them)
static u8 wasi_filetype(mode_t m) {
    if (S_ISDIR(m)) return 3;
    if (S_ISREG(m)) return 4;
    if (S_ISLNK(m)) return 7;
    if (S_ISCHR(m)) return 2;
    if (S_ISBLK(m)) return 1;
    if (S_ISSOCK(m)) return 6;
    return 0;
}

static u8 wasi_dirent_type(u8 dt) {
    switch (dt) {
    case DT_DIR: return 3;
    case DT_REG: return 4;
    case DT_LNK: return 7;
    case DT_BLK: return 1;
    case DT_SOCK: return 6;
    case DT_FIFO:
    case DT_CHR: return 2;
    default: return 0;
    }
}

// the 64-byte preview1 filestat: dev, ino, filetype u8 + pad,
// nlink, size, atim/mtim/ctim (whole seconds — the nanosecond
// halves never leave the host; goldens never pin times)
static void put_filestat(u8 *out, const struct stat *st) {
    memset(out, 0, 64);
    u64 v;
    v = (u64)st->st_dev;
    memcpy(out + 0, &v, 8);
    v = (u64)st->st_ino;
    memcpy(out + 8, &v, 8);
    out[16] = wasi_filetype(st->st_mode);
    v = (u64)st->st_nlink;
    memcpy(out + 24, &v, 8);
    v = (u64)st->st_size;
    memcpy(out + 32, &v, 8);
#ifdef __APPLE__
    v = (u64)st->st_atimespec.tv_sec;
    memcpy(out + 40, &v, 8);
    v = (u64)st->st_mtimespec.tv_sec;
    memcpy(out + 48, &v, 8);
    v = (u64)st->st_ctimespec.tv_sec;
    memcpy(out + 56, &v, 8);
#else
    v = (u64)st->st_atime;
    memcpy(out + 40, &v, 8);
    v = (u64)st->st_mtime;
    memcpy(out + 48, &v, 8);
    v = (u64)st->st_ctime;
    memcpy(out + 56, &v, 8);
#endif
}

// the three-lane path mutators: kind 0 mkdir, 1 unlink, 2 rmdir
// (dirfd is the preopen 3 = cwd, resolved by the host's cwd — the
// path_open shim's law)
static u32 host_path_op(Exe *x, u64 *args, usize nargs, void *unused,
                        int kind, u64 unused2) {
    (void)unused;
    (void)unused2;
    if (nargs != 3 || args[2] > 4096
        || args[1] + args[2] > (u64)x->mem_pages * 65536ULL) return 8;
    char path[4097];
    memcpy(path, x->mem + args[1], (size_t)args[2]);
    path[args[2]] = 0;
    int rc = kind == 0 ? mkdir(path, 0755)
            : kind == 1 ? unlink(path)
                        : rmdir(path);
    if (rc == 0) return 0;
    return errno == ENOENT ? 44
           : errno == EEXIST ? 20
           : errno == ENOTEMPTY ? 55
           : errno == ENOTDIR ? 54
           : errno == EISDIR ? 31
           : errno == EACCES ? 2 : 29;
}

bool call_import(Exe *x, u32 imp_idx, usize nargs, u64 *args,
                        u64 *result, bool *has_result) {
    WImport *imp = &x->m->imports[imp_idx];
    if (g_trace_host < 0) g_trace_host = getenv("RHO_TRACE_HOST") ? 1 : 0;
    if (g_trace_host) {
        fprintf(stderr, "[host] %s.%s(%" PRIu64 ", %" PRIu64 ", %" PRIu64 ", %" PRIu64 ")\n",
                imp->module, imp->name,
                nargs > 0 ? args[0] : 0, nargs > 1 ? args[1] : 0,
                nargs > 2 ? args[2] : 0, nargs > 3 ? args[3] : 0);
    }
    if (strcmp(imp->module, "wasi_snapshot_preview1") == 0) {
        if (strcmp(imp->name, "fd_write") == 0 && nargs == 4) {
            *result = host_fd_write(x, args[0], args[1], args[2], args[3]);
            *has_result = true;
            return true;
        }
        if (strcmp(imp->name, "proc_exit") == 0 && nargs == 1) {
            x->exited = true;
            x->exit_code = (int)(i32)(u32)args[0];
            return true;
        }
        // W.R10: the user-import host shims — deterministic answers
        // so the floor can pin programs that call them (the real
        // clock under wasmtime differs; only rc/resolution pin)
        if (strcmp(imp->name, "clock_time_get") == 0 && nargs == 3) {
            // (clock_id, precision, out_ptr): write timestamp=1,
            // resolution=1 — deterministic; rc 0
            if (args[2] + 16 <= (u64)x->mem_pages * 65536ULL) {
                u64 one = 1;
                memcpy(x->mem + args[2], &one, 8);
                memcpy(x->mem + args[2] + 8, &one, 8);
            }
            *result = 0;
            *has_result = true;
            return true;
        }
        if (strcmp(imp->name, "random_get") == 0 && nargs == 2) {
            // (buf, len): fill with a pinned non-random pattern
            for (u64 i = 0; i < args[1]
                 && args[0] + i < (u64)x->mem_pages * 65536ULL; i++)
                x->mem[args[0] + i] = (u8)(0xA5 ^ (i & 0xFF));
            *result = 0;
            *has_result = true;
            return true;
        }
        // fd_read(fd, iovs, iovs_len, nread_ptr) -> errno (std.io)
        if (strcmp(imp->name, "fd_read") == 0 && nargs == 4) {
            u64 got = 0;
            u32 err = 0;
            for (u64 i = 0; i < args[2]; i++) {
                u64 iovec = args[1] + i * 8;
                if (iovec + 8 > (u64)x->mem_pages * 65536ULL) {
                    err = 8;
                    break;
                }
                u32 ptr, len;
                memcpy(&ptr, x->mem + iovec, 4);
                memcpy(&len, x->mem + iovec + 4, 4);
                if ((u64)ptr + len > (u64)x->mem_pages * 65536ULL) {
                    err = 8;
                    break;
                }
                ssize_t n = read((int)args[0], x->mem + ptr, len);
                if (n < 0) {
                    err = 8;   // e.g. EISDIR: read on a directory fd
                    break;
                }
                memcpy(x->mem + iovec, &ptr, 4);   // iov update unused
                got += (u64)n;
                if ((usize)n < len) break;
            }
            // nread is written even on error (got may be 0) — the
            // kernel tail drops the errno and folds to n = 0, and a
            // stale scratch cell would fake a count
            if (args[3] + 4 <= (u64)x->mem_pages * 65536ULL)
                memcpy(x->mem + args[3], &got, 4);
            // every exit sets the errno result — a raw `return 8`
            // leaves the import's result lane unset and the caller's
            // stack underflows (defect 24)
            *result = err;
            *has_result = true;
            return true;
        }
        // path_open(dirfd, dirflags, path, path_len, oflags,
        //           rights_base, rights_inh, fdflags, fd_ptr)
        //     -> errno (std.io; the preopen dirfd 3 maps to the
        //     host cwd; wasmtime 40's nine-lane linkage verified
        //     empirically — the fd-out pointer is the LAST lane)
        // 0.2.2: oflags bit1 (DIRECTORY) and fdflags bit2 (APPEND)
        // are honored for the std.fs extern route — the kernel
        // tail's 9/0 oflags lanes keep their historical behavior
        if (strcmp(imp->name, "path_open") == 0 && (nargs == 8 || nargs == 9)) {
            u64 fd_out = nargs == 9 ? args[8] : args[7];
            u64 fdflags = nargs == 9 ? args[7] : 0;
            u32 fd = (u32)~0u;
            if (args[3] > 4096
                || args[2] + args[3] > (u64)x->mem_pages * 65536ULL) {
                *result = 8;
                *has_result = true;
                return true;
            }
            char path[4097];
            memcpy(path, x->mem + args[2], args[3]);
            path[args[3]] = 0;
            u32 oflags = (u32)args[4];
            bool write = (oflags & 1) || (fdflags & 4);   // creat or append
            int flags = write ? O_WRONLY : O_RDONLY;
            if (oflags & 1) flags |= O_CREAT;
            // preview1's own bit law: TRUNC is bit 3 (the kernel tail
            // passes 9 = creat|trunc; std.fs appends with creat alone)
            if (oflags & 8) flags |= O_TRUNC;
            if (oflags & 2) flags |= O_DIRECTORY;
            if (oflags & 4) flags |= O_EXCL;
            if (fdflags & 4) flags |= O_APPEND;
            int host = open(path, flags, 0644);
            if (host < 0) {
                *result = errno == ENOENT ? 44
                    : errno == EISDIR ? 31
                    : errno == ENOTDIR ? 54
                    : errno == EPERM ? 63
                    : errno == EACCES ? 2 : 29;
            } else {
                fd = (u32)host;
                *result = 0;
                if (fd_out + 4 <= (u64)x->mem_pages * 65536ULL)
                    memcpy(x->mem + fd_out, &fd, 4);
            }
            *has_result = true;
            return true;
        }
        // fd_close(fd) -> errno
        if (strcmp(imp->name, "fd_close") == 0 && nargs == 1) {
            close((int)args[0]);
            *result = 0;
            *has_result = true;
            return true;
        }
        // ---- the std.fs / std.process syscall shims (0.2.2) -----------------------
        // fd_seek(fd, offset:i64, whence, newoffset_ptr) -> errno
        // (whence: 0 set, 1 cur, 2 end; preview1's law)
        if (strcmp(imp->name, "fd_seek") == 0 && nargs == 4) {
            static const int wh[3] = { SEEK_SET, SEEK_CUR, SEEK_END };
            int w = args[2] < 3 ? wh[args[2]] : SEEK_SET;
            off_t r = lseek((int)args[0], (off_t)(i64)args[1], w);
            if (r < 0) {
                *result = 8;
            } else {
                u64 pos = (u64)r;
                if (args[3] + 8 <= (u64)x->mem_pages * 65536ULL)
                    memcpy(x->mem + args[3], &pos, 8);
                *result = 0;
            }
            *has_result = true;
            return true;
        }
        // fd_tell(fd, offset_ptr) -> errno
        if (strcmp(imp->name, "fd_tell") == 0 && nargs == 2) {
            off_t r = lseek((int)args[0], 0, SEEK_CUR);
            if (r < 0) {
                *result = 8;
            } else {
                u64 pos = (u64)r;
                if (args[1] + 8 <= (u64)x->mem_pages * 65536ULL)
                    memcpy(x->mem + args[1], &pos, 8);
                *result = 0;
            }
            *has_result = true;
            return true;
        }
        // fd_fdstat_get(fd, buf) -> errno — 24 bytes: filetype u8,
        // flags u16, rights_base u64, rights_inh u64 (rights stay 0:
        // the interp shim is deterministic, never a rights oracle)
        if (strcmp(imp->name, "fd_fdstat_get") == 0 && nargs == 2) {
            struct stat st;
            memset(&st, 0, sizeof st);
            if (args[1] + 24 > (u64)x->mem_pages * 65536ULL
                || fstat((int)args[0], &st) != 0) {
                *result = 8;
            } else {
                memset(x->mem + args[1], 0, 24);
                u16 zero16 = 0;
                memcpy(x->mem + args[1] + 2, &zero16, 2);
                x->mem[args[1]] = wasi_filetype(st.st_mode);
                *result = 0;
            }
            *has_result = true;
            return true;
        }
        // path_filestat_get(fd, flags, path, path_len, buf) -> errno
        // (the 64-byte filestat: dev, ino, filetype, nlink, size,
        // atim/mtim/ctim — seconds only, never pinned by goldens)
        if (strcmp(imp->name, "path_filestat_get") == 0 && nargs == 5) {
            if (args[3] > 4096
                || args[2] + args[3] > (u64)x->mem_pages * 65536ULL
                || args[4] + 64 > (u64)x->mem_pages * 65536ULL) {
                *result = 8;
                *has_result = true;
                return true;
            }
            char path[4097];
            memcpy(path, x->mem + args[2], args[3]);
            path[args[3]] = 0;
            struct stat st;
            if (stat(path, &st) != 0) {
                *result = 44;
            } else {
                put_filestat(x->mem + args[4], &st);
                *result = 0;
            }
            *has_result = true;
            return true;
        }
        // fd_filestat_get(fd, buf) -> errno
        if (strcmp(imp->name, "fd_filestat_get") == 0 && nargs == 2) {
            struct stat st;
            if (args[1] + 64 > (u64)x->mem_pages * 65536ULL
                || fstat((int)args[0], &st) != 0) {
                *result = 8;
            } else {
                put_filestat(x->mem + args[1], &st);
                *result = 0;
            }
            *has_result = true;
            return true;
        }
        // fd_readdir(fd, buf, buf_len, cookie:i64, bufused_ptr) -> errno
        // (preview1 dirent layout: d_next u64, d_ino u64, d_namlen
        // u32, d_type u8, name at 24; entry k carries d_next = k so
        // the resume cookie is the count consumed; . and .. skipped)
        if (strcmp(imp->name, "fd_readdir") == 0 && nargs == 5) {
            if (args[1] + args[2] > (u64)x->mem_pages * 65536ULL
                || args[4] + 4 > (u64)x->mem_pages * 65536ULL) {
                *result = 8;
                *has_result = true;
                return true;
            }
            int dupfd = dup((int)args[0]);
            // rewind BEFORE fdopendir: the dup inherits the fd's
            // mid-directory position (page 1 read ahead), and the
            // cookie skip below walks from the START — without the
            // rewind the two skips compound (fs3's 128-of-200)
            if (dupfd >= 0) lseek(dupfd, 0, SEEK_SET);
            DIR *d = dupfd >= 0 ? fdopendir(dupfd) : NULL;
            if (!d) {
                if (dupfd >= 0) close(dupfd);
                *result = 8;
                *has_result = true;
                return true;
            }
            u64 skip = args[3];     // entries with d_next <= cookie
            u64 wrote = 0, next = args[3];
            struct dirent *de;
            while ((de = readdir(d)) != NULL) {
                if (strcmp(de->d_name, ".") == 0
                    || strcmp(de->d_name, "..") == 0) continue;
                if (skip > 0) {
                    skip--;
                    continue;
                }
                u64 namlen = strlen(de->d_name);
                // tight pack, no tail padding — wasmtime's own
                // layout (the caller recomputes the stride from
                // d_namlen; there is no d_reclen field)
                u64 entlen = 24 + namlen;
                if (wrote + entlen > args[2]) {
                    // THE BRIM-FILL LAW (preview1's own shape): a
                    // real host (wasmtime on darwin, at least)
                    // fills the buffer to the top and lets the
                    // LAST dirent run past bufused mid-name — even
                    // mid-HEADER. The truncated entry's d_next
                    // never becomes the resume cookie; it returns
                    // whole in the next batch. The emu host once
                    // stopped cleanly at the batch boundary, a
                    // shape std's read_dir never sees on a real
                    // host — the partial write makes every batch
                    // boundary on the interp road the truncating
                    // shape the guard exists for. (One stream
                    // difference stays deliberate: real preview1
                    // streams include . and .. where this emu
                    // skips them host-side above — std filters by
                    // name, so both hosts agree THROUGH std;
                    // fs_crossrt's shape probe pins the brim fill,
                    // its bigdir leg pins the streams agree whole)
                    if (namlen <= 488) {
                        u8 ent[512];
                        u64 dn = next + 1;
                        u64 ino = (u64)de->d_ino;
                        u32 nl = (u32)namlen;
                        u8 ty = wasi_dirent_type(de->d_type);
                        memcpy(ent, &dn, 8);
                        memcpy(ent + 8, &ino, 8);
                        memcpy(ent + 16, &nl, 4);
                        memcpy(ent + 20, &ty, 1);
                        memset(ent + 21, 0, 3);
                        memcpy(ent + 24, de->d_name, namlen);
                        u64 fit = args[2] - wrote;
                        if (fit > entlen) fit = entlen;
                        memcpy(x->mem + args[1] + wrote, ent, fit);
                        wrote += fit;
                    }
                    // nothing whole fit at all AND the entry is
                    // too large to even partially stage (a name
                    // past the 488-byte staging bound cannot come
                    // from a host honoring NAME_MAX): NOSPC,
                    // nothing consumed
                    else if (wrote == 0) {
                        closedir(d);
                        *result = 51;
                        *has_result = true;
                        return true;
                    }
                    break;
                }
                next++;
                memcpy(x->mem + args[1] + wrote, &next, 8);      // d_next
                u64 ino = (u64)de->d_ino;
                memcpy(x->mem + args[1] + wrote + 8, &ino, 8);   // d_ino
                u32 nl = (u32)namlen;
                memcpy(x->mem + args[1] + wrote + 16, &nl, 4);   // d_namlen
                u8 ty = wasi_dirent_type(de->d_type);
                memcpy(x->mem + args[1] + wrote + 20, &ty, 1);  // d_type
                memset(x->mem + args[1] + wrote + 21, 0, 3);    // pad
                memcpy(x->mem + args[1] + wrote + 24, de->d_name, namlen);
                wrote += entlen;
            }
            closedir(d);
            u32 w32 = (u32)wrote;
            memcpy(x->mem + args[4], &w32, 4);
            *result = 0;
            *has_result = true;
            return true;
        }
        // path_create_directory(fd, path, path_len) -> errno
        if (strcmp(imp->name, "path_create_directory") == 0 && nargs == 3) {
            *result = host_path_op(x, args, nargs, NULL, 0, 0);
            *has_result = true;
            return true;
        }
        // path_rename(fd, old, old_len, new_fd, new, new_len) -> errno
        if (strcmp(imp->name, "path_rename") == 0 && nargs == 6) {
            char oldp[4097], newp[4097];
            if (args[2] > 4096 || args[1] + args[2] > (u64)x->mem_pages * 65536ULL
                || args[5] > 4096
                || args[4] + args[5] > (u64)x->mem_pages * 65536ULL) {
                *result = 8;
                *has_result = true;
                return true;
            }
            memcpy(oldp, x->mem + args[1], args[2]);
            oldp[args[2]] = 0;
            memcpy(newp, x->mem + args[4], args[5]);
            newp[args[5]] = 0;
            *result = rename(oldp, newp) == 0 ? 0
                : (errno == ENOENT ? 44 : 29);
            *has_result = true;
            return true;
        }
        // path_unlink_file(fd, path, path_len) -> errno
        if (strcmp(imp->name, "path_unlink_file") == 0 && nargs == 3) {
            *result = host_path_op(x, args, nargs, NULL, 1, 0);
            *has_result = true;
            return true;
        }
        // path_remove_directory(fd, path, path_len) -> errno
        if (strcmp(imp->name, "path_remove_directory") == 0 && nargs == 3) {
            *result = host_path_op(x, args, nargs, NULL, 2, 0);
            *has_result = true;
            return true;
        }
        // args_sizes_get(argc_ptr, bufsize_ptr) -> errno — the
        // deterministic shim: interpreted runs see NO argv (the
        // goldens stay machine-independent; external runtimes see
        // the real argv — the same never-pin law as the clock)
        if (strcmp(imp->name, "args_sizes_get") == 0 && nargs == 2) {
            u32 zc = g_host_argc;
            u32 zb = 0;
            if (g_host_argv) {
                zb = 0;
                for (u32 i = 0; i < g_host_argc; i++)
                    zb += (u32)strlen(g_host_argv[i]) + 1;
            }
            if (args[0] + 4 <= (u64)x->mem_pages * 65536ULL)
                memcpy(x->mem + args[0], &zc, 4);
            if (args[1] + 4 <= (u64)x->mem_pages * 65536ULL)
                memcpy(x->mem + args[1], &zb, 4);
            *result = 0;
            *has_result = true;
            return true;
        }
        if (strcmp(imp->name, "args_get") == 0 && nargs == 2) {
            if (g_host_argv) (void)host_args_write(x, args[0], args[1]);
            *result = 0;
            *has_result = true;
            return true;
        }
        // environ_sizes_get(envc_ptr, bufsize_ptr) -> errno — the
        // deterministic empty-environ shim (same law as args)
        if (strcmp(imp->name, "environ_sizes_get") == 0 && nargs == 2) {
            if (args[0] + 4 <= (u64)x->mem_pages * 65536ULL) {
                u32 z = 0;
                memcpy(x->mem + args[0], &z, 4);
            }
            if (args[1] + 4 <= (u64)x->mem_pages * 65536ULL) {
                u32 z = 0;
                memcpy(x->mem + args[1], &z, 4);
            }
            *result = 0;
            *has_result = true;
            return true;
        }
        if (strcmp(imp->name, "environ_get") == 0 && nargs == 2) {
            *result = 0;
            *has_result = true;
            return true;
        }
        // poll_oneoff(in, out, nsubscriptions, nevents_ptr) -> errno
        // (single-threaded: fd_read readiness via poll(2), a clock
        // subscription caps the wait at its timeout; subscriptions
        // the buffer cannot hold are EINVAL)
        if (strcmp(imp->name, "poll_oneoff") == 0 && nargs == 4) {
            u64 mem_end = (u64)x->mem_pages * 65536ULL;
            if (args[0] + args[2] * 48 > mem_end
                || args[1] + args[2] * 32 > mem_end
                || args[3] + 4 > mem_end) {
                *result = 28;
                *has_result = true;
                return true;
            }
            struct pollfd pfds[64];
            u32 n = (u32)args[2];
            u32 nfds = 0;
            i64 timeout_ns = -1;
            bool have_clock = false;
            for (u32 i = 0; i < n && i < 64; i++) {
                u64 sub = args[0] + (u64)i * 48;
                u32 tag;
                memcpy(&tag, x->mem + sub + 8, 4);
                if (tag == 0) {
                    u64 t;
                    memcpy(&t, x->mem + sub + 24, 8);
                    if (!have_clock || (i64)t < timeout_ns)
                        timeout_ns = (i64)t;
                    have_clock = true;
                } else if (tag == 1 && nfds < 64) {
                    i32 fd;
                    memcpy(&fd, x->mem + sub + 16, 4);
                    // the stdio pipes never report ready (the self
                    // VFS's law, machine-independent goldens): fd
                    // 0/1/2's host shape varies — a tty sits idle,
                    // docker's /dev/null is ALWAYS readable — so
                    // the shim answers the law, not the host
                    if (fd >= 0 && fd < 3) continue;
                    pfds[nfds].fd = fd;
                    pfds[nfds].events = POLLIN;
                    pfds[nfds].revents = 0;
                    nfds++;
                }
            }
            int tmo_ms = have_clock
                         ? (int)(timeout_ns / 1000000) : -1;
            if (tmo_ms < 0) tmo_ms = 0;   // a 0-timeout clock waits 0
            int rc = poll(pfds, (nfds_t)nfds, tmo_ms);
            (void)rc;
            u32 wrote = 0;
            for (u32 i = 0; i < n; i++) {
                u64 sub = args[0] + (u64)i * 48;
                u32 tag;
                memcpy(&tag, x->mem + sub + 8, 4);
                bool ready = false;
                if (tag == 0) {
                    ready = true;   // the clock fired (0-timeout law)
                } else if (tag == 1) {
                    i32 sfd;
                    memcpy(&sfd, x->mem + sub + 16, 4);
                    for (u32 k = 0; k < nfds; k++) {
                        if (pfds[k].fd == sfd
                            && (pfds[k].revents & POLLIN)) {
                            ready = true;
                            break;
                        }
                    }
                }
                if (!ready) continue;
                u64 ev = args[1] + (u64)wrote * 32;
                memset(x->mem + ev, 0, 32);
                memcpy(x->mem + ev, x->mem + sub, 8);   // userdata
                u16 ty = tag == 0 ? 0 : 1;
                memcpy(x->mem + ev + 10, &ty, 2);
                wrote++;
            }
            memcpy(x->mem + args[3], &wrote, 4);
            *result = 0;
            *has_result = true;
            return true;
        }
    }
    // name the import: the suite flake (an intermittent trap under
    // fork-load, not reproducible standalone) is undiagnosable
    // without it
    char ibuf[160];
    snprintf(ibuf, sizeof ibuf, "unknown host import %s.%s",
             imp->module, imp->name);
    trap(x, ibuf);
    return false;
}

