// A black-hole link for a disposable local Tart VM. There is no host-side
// networking implementation. The only command channel is the guest agent
// on virtio sockets. The peer closes when Friends exits or closes stdin.
#include <errno.h>
#include <poll.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/wait.h>
#include <unistd.h>

extern char **environ;
static volatile sig_atomic_t stopping = 0;
static void stop(int sig) { (void)sig; stopping = 1; }
int main(int argc, char **argv) {
  if (argc != 3 || argv[1][0] != '/' || strncmp(argv[2], "friends-", 8) != 0 ||
      strspn(argv[2] + 8, "0123456789abcdef") != 24 || strlen(argv[2]) != 32) return 2;
  int fd[2];
  if (socketpair(AF_UNIX, SOCK_DGRAM, 0, fd) || fd[0] <= 2) return 3;
  char flag[64];
  snprintf(flag, sizeof(flag), "--net-fd=%d", fd[0]);
  char *args[] = {argv[1], "run", "--no-graphics", "--no-audio", "--no-clipboard",
                  "--no-usb-accessories", "--no-trackpad", "--no-keyboard", "--no-pointer",
                  flag, argv[2], NULL};
  signal(SIGTERM, stop);
  signal(SIGINT, stop);
  signal(SIGHUP, stop);
  posix_spawn_file_actions_t actions;
  if (posix_spawn_file_actions_init(&actions) ||
      posix_spawn_file_actions_addclose(&actions, fd[1]) ||
      posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0) ||
      posix_spawn_file_actions_addinherit_np(&actions, fd[0])) return 4;
  pid_t pid = -1;
  if (posix_spawn(&pid, argv[1], &actions, NULL, args, environ)) return 5;
  posix_spawn_file_actions_destroy(&actions);
  close(fd[0]);
  struct pollfd fds[] = {{STDIN_FILENO, POLLIN, 0}, {fd[1], POLLIN, 0}};
  char discard[65536];
  int status, ticks = 0;
  while (1) {
    pid_t ret = waitpid(pid, &status, WNOHANG);
    if (ret == pid) return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
    if (ret < 0 && errno != EINTR) return 6;
    if (stopping) {
      if (!ticks) kill(pid, SIGTERM);
      if (++ticks == 100) kill(pid, SIGKILL);
      usleep(100000);
      continue;
    }
    int n = poll(fds, 2, 250);
    if (n < 0 && errno == EINTR) continue;
    if (n < 0 || fds[0].revents || (fds[1].revents & (POLLHUP | POLLERR | POLLNVAL))) stopping = 1;
    if (fds[1].revents & POLLIN) recv(fd[1], discard, sizeof(discard), MSG_DONTWAIT);
  }
}
