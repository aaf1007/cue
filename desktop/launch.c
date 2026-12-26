// Start the unmodified Electron executable with the same sRGB compositor
// used for MP4 export. Chromium reads the display profile before main.ts.
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char **argv) {
  char path[PATH_MAX], executable[PATH_MAX];
  uint32_t capacity = sizeof path;
  if (_NSGetExecutablePath(path, &capacity) || !realpath(path, executable)) return 1;
  char *name = strrchr(executable, '/');
  if (!name) return 1;
  *name = '\0';
  if (strlcat(executable, "/Cue Runtime", sizeof executable) >= sizeof executable) return 1;
  char **args = calloc((size_t)argc + 2, sizeof(*args));
  if (!args) return 1;
  int next = 0;
  args[next++] = executable;
  if (!getenv("ELECTRON_RUN_AS_NODE")) args[next++] = "--force-color-profile=srgb";
  for (int i = 1; i < argc; i++) args[next++] = argv[i];
  execv(executable, args);
  perror("Cannot start Cue");
  return 1;
}
