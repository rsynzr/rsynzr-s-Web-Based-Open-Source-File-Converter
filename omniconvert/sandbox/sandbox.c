/* omni-sandbox <workdir> <command> [args...]
 * Unprivileged per-job jail: Landlock limits the filesystem to system libraries
 * (read-only) plus this job's directory, seccomp blocks sockets and process
 * inspection. Fails closed. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <unistd.h>

#ifndef LANDLOCK_ACCESS_FS_REFER
#define LANDLOCK_ACCESS_FS_REFER (1ULL << 13)
#endif
#ifndef LANDLOCK_ACCESS_FS_TRUNCATE
#define LANDLOCK_ACCESS_FS_TRUNCATE (1ULL << 14)
#endif

#if defined(__x86_64__)
#define ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define ARCH AUDIT_ARCH_AARCH64
#else
#error unsupported architecture
#endif

static void die(const char *what) { perror(what); exit(125); }

static void allow(int ruleset, const char *path, __u64 access, int required) {
  struct landlock_path_beneath_attr rule = { .allowed_access = access };
  rule.parent_fd = open(path, O_PATH | O_CLOEXEC);
  if (rule.parent_fd < 0) { if (required) die(path); return; }
  if (syscall(SYS_landlock_add_rule, ruleset, LANDLOCK_RULE_PATH_BENEATH, &rule, 0)) die("landlock rule");
  close(rule.parent_fd);
}

#define DENY(name) \
  BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_##name, 0, 1), \
  BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM)

int main(int argc, char **argv) {
  if (argc < 3) { fprintf(stderr, "usage: omni-sandbox <workdir> <command> [args]\n"); return 125; }

  long abi = syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
  if (abi < 1) die("landlock unavailable");
  __u64 all = (1ULL << 13) - 1; /* every ABI 1 filesystem right */
  if (abi >= 2) all |= LANDLOCK_ACCESS_FS_REFER;
  if (abi >= 3) all |= LANDLOCK_ACCESS_FS_TRUNCATE;

  struct landlock_ruleset_attr attr = { .handled_access_fs = all };
  int ruleset = syscall(SYS_landlock_create_ruleset, &attr, sizeof(attr), 0);
  if (ruleset < 0) die("landlock ruleset");

  __u64 read_dir = LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_READ_DIR;
  __u64 run = read_dir | LANDLOCK_ACCESS_FS_EXECUTE;
  allow(ruleset, "/usr", run, 1);
  allow(ruleset, "/lib", run, 0);
  allow(ruleset, "/lib64", run, 0);
  allow(ruleset, "/etc", read_dir, 0);
  allow(ruleset, "/dev/null", LANDLOCK_ACCESS_FS_READ_FILE | LANDLOCK_ACCESS_FS_WRITE_FILE, 1);
  allow(ruleset, "/dev/urandom", LANDLOCK_ACCESS_FS_READ_FILE, 0);
  allow(ruleset, argv[1], all & ~(__u64)LANDLOCK_ACCESS_FS_EXECUTE, 1);

  /* LibreOffice only: it reads /proc and creates a unix socket in /tmp. */
  const char *base = strrchr(argv[2], '/');
  int office = !strcmp(base ? base + 1 : argv[2], "soffice");
  if (office) {
    allow(ruleset, "/proc", read_dir, 1);
    allow(ruleset, "/var/lib/libreoffice", run, 0);
    allow(ruleset, "/tmp", LANDLOCK_ACCESS_FS_MAKE_SOCK | LANDLOCK_ACCESS_FS_REMOVE_FILE, 1); /* and unlinks it */
    /* It deletes files in its extension cache at startup (root-owned in the image). */
    allow(ruleset, "/var/spool/libreoffice", run | LANDLOCK_ACCESS_FS_REMOVE_FILE, 0);
  }

  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0)) die("no_new_privs");
  if (syscall(SYS_landlock_restrict_self, ruleset, 0)) die("landlock restrict");
  close(ruleset);

  struct sock_filter filter[] = {
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, ARCH, 1, 0),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
#ifdef __x86_64__
    BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1), /* x32 ABI */
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
#endif
    /* socket(): denied, except AF_UNIX for LibreOffice. */
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_socket, 0, 4),
    BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, office ? AF_UNIX : 0xffffffff, 0, 1),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
    DENY(ptrace), DENY(process_vm_readv), DENY(process_vm_writev),
    DENY(kill), DENY(pidfd_open), DENY(pidfd_getfd), DENY(mount), DENY(unshare),
    DENY(setns), DENY(bpf), DENY(keyctl), DENY(io_uring_setup),
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
  };
  struct sock_fprog prog = { .len = sizeof(filter) / sizeof(filter[0]), .filter = filter };
  if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &prog)) die("seccomp");

  execvp(argv[2], argv + 2);
  die("exec");
}
