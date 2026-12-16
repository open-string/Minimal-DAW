#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
typedef struct { int32_t offset, key, channel, on, noteID; float velocity; } SFVSTEvent;
char *sfvst_scan(const char *path);
const char *sfvst_error(void);
void sfvst_free(char *text);
void *sfvst_create(const char *path, const char *cid, double rate, int offline, const char *state);
void sfvst_destroy(void *instance);
int sfvst_process(void *instance, float *left, float *right, int count, int64_t position, double bpm, int playing, const SFVSTEvent *events, int eventCount);
void sfvst_reset(void *instance);
char *sfvst_state(void *instance);
char *sfvst_parameters(void *instance);
// Full VST3 metadata and validated batch edits. Edits contain id and exactly one of
// normalized, plain or text. The entire batch is validated before any setter runs.
char *sfvst_describe(void *instance);
char *sfvst_edit_parameters(void *instance, const char *editsJSON);
char *sfvst_format_parameter(void *instance, uint32_t id, double value);
void sfvst_set_parameter(void *instance, uint32_t id, double value);
int sfvst_dirty(void *instance);
int sfvst_open_editor(void *instance);
int sfvst_latency(void *instance);
#ifdef __cplusplus
}
#endif
