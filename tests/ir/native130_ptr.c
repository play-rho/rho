// native130_ptr.c — CUT 11's second container: the pointer row
// rides its own archive beside the stat one. pptr is a __DATA
// word an UNSIGNED relocation patches with pcell's absolute
// seat — PIE slides the image, so the word rides dyld's rebase
// stream (the stat_ptr read answers 7 only through a slid
// pointer; an unslid word reads wherever the link-time seat
// landed under ASLR)
static long pcell = 7;
static void* pptr = &pcell;
int stat_ptr(void) { return (int)*(long*)pptr; }
