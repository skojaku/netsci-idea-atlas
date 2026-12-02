#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdlib.h>
#include <string.h>
static int blocked(const char *p){
  if(!p || strncmp(p,"/dev/nvidia",11)) return 0;
  const char *k=p+11; if(*k<'0'||*k>'9') return 0;
  const char *allow=getenv("GPU_ALLOW"); if(!allow) return 0;
  return *k!=allow[0];
}
#define HOOK(name,sym) \
int name(const char *path,int flags,...){ \
  static int(*real)(const char*,int,...); if(!real) real=dlsym(RTLD_NEXT,sym); \
  mode_t m=0; if(flags&O_CREAT){va_list a;va_start(a,flags);m=va_arg(a,mode_t);va_end(a);} \
  if(blocked(path)){errno=EACCES;return -1;} return real(path,flags,m);}
HOOK(open,"open") HOOK(open64,"open64")
int openat(int fd,const char *path,int flags,...){
  static int(*real)(int,const char*,int,...); if(!real) real=dlsym(RTLD_NEXT,"openat");
  mode_t m=0; if(flags&O_CREAT){va_list a;va_start(a,flags);m=va_arg(a,mode_t);va_end(a);}
  if(blocked(path)){errno=EACCES;return -1;} return real(fd,path,flags,m);}
