/* Node-API addon: mark this process non-dumpable (prctl PR_SET_DUMPABLE 0).
 * Node has no prctl. A non-dumpable process's /proc/<pid>/environ, mem and fd entries belong to root, so another
 * process of the same user (an agent shell) can no longer read the factory's secrets from them. Build: scripts/build-dumpable.mjs. */
#include <node_api.h>
#include <sys/prctl.h>

static napi_value lock(napi_env env, napi_callback_info info) {
  (void)info;
  /* True only when the kernel confirms the flag now reads 0. */
  int ok = prctl(PR_SET_DUMPABLE, 0, 0, 0, 0) == 0 && prctl(PR_GET_DUMPABLE, 0, 0, 0, 0) == 0;
  napi_value result;
  napi_get_boolean(env, ok, &result);
  return result;
}

static napi_value init(napi_env env, napi_value exports) {
  napi_value fn;
  napi_create_function(env, "lock", NAPI_AUTO_LENGTH, lock, NULL, &fn);
  napi_set_named_property(env, exports, "lock", fn);
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
