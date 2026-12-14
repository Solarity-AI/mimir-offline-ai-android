// Capability probe: touches the crash-prone GPU (OpenCL) and NPU (Hexagon)
// drivers the way llama.rn will, but inside the `:capprobe` process
// (CapabilityProbeService), never the app process. A vendor driver that
// crashes, calls exit() or hangs here only ends the probe.
//
// Built as its own small library (libcapprobe.so, see CMakeLists.txt) so the
// probe process never maps React Native. Results are `key=value` lines that
// ProbeLines.kt parses; values never contain a newline.
//
// The Hexagon part only detects: it reads the CDSP's capabilities through
// FastRPC's remote_handle_control. It never opens a FastRPC session, never
// loads the HTP skeleton onto the DSP and never loads a model.

#include <dlfcn.h>
#include <jni.h>

#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

namespace {

// ---- Minimal OpenCL 1.2 ABI (the NDK ships no CL headers; values from the
// Khronos cl.h). Every entry point is resolved with dlsym at run time.
typedef int32_t cl_int;
typedef uint32_t cl_uint;
typedef uint64_t cl_ulong;
typedef cl_ulong cl_device_type;
typedef cl_uint cl_platform_info;
typedef cl_uint cl_device_info;
typedef intptr_t cl_context_properties;
typedef struct _cl_platform_id *cl_platform_id;
typedef struct _cl_device_id *cl_device_id;
typedef struct _cl_context *cl_context;
typedef struct _cl_program *cl_program;

constexpr cl_int CL_SUCCESS = 0;
constexpr cl_device_type CL_DEVICE_TYPE_GPU = 1 << 2;
constexpr cl_platform_info CL_PLATFORM_VERSION = 0x0901;
constexpr cl_platform_info CL_PLATFORM_NAME = 0x0902;
constexpr cl_platform_info CL_PLATFORM_VENDOR = 0x0903;
constexpr cl_device_info CL_DEVICE_MAX_MEM_ALLOC_SIZE = 0x1010;
constexpr cl_device_info CL_DEVICE_GLOBAL_MEM_SIZE = 0x101F;
constexpr cl_device_info CL_DEVICE_NAME = 0x102B;
constexpr cl_device_info CL_DEVICE_VENDOR = 0x102C;
constexpr cl_device_info CL_DRIVER_VERSION = 0x102D;
constexpr cl_device_info CL_DEVICE_VERSION = 0x102F;
constexpr cl_device_info CL_DEVICE_EXTENSIONS = 0x1030;
constexpr cl_device_info CL_DEVICE_OPENCL_C_VERSION = 0x103D;

using clGetPlatformIDs_t = cl_int (*)(cl_uint, cl_platform_id *, cl_uint *);
using clGetPlatformInfo_t =
    cl_int (*)(cl_platform_id, cl_platform_info, size_t, void *, size_t *);
using clGetDeviceIDs_t = cl_int (*)(cl_platform_id, cl_device_type, cl_uint,
                                    cl_device_id *, cl_uint *);
using clGetDeviceInfo_t =
    cl_int (*)(cl_device_id, cl_device_info, size_t, void *, size_t *);
using clCreateContext_t = cl_context (*)(
    const cl_context_properties *, cl_uint, const cl_device_id *,
    void (*)(const char *, const void *, size_t, void *), void *, cl_int *);
using clCreateProgramWithSource_t = cl_program (*)(cl_context, cl_uint,
                                                   const char **,
                                                   const size_t *, cl_int *);
using clBuildProgram_t = cl_int (*)(cl_program, cl_uint, const cl_device_id *,
                                    const char *,
                                    void (*)(cl_program, void *), void *);
using clReleaseProgram_t = cl_int (*)(cl_program);
using clReleaseContext_t = cl_int (*)(cl_context);

// The smallest kernel that still goes through the vendor compiler.
const char *kProbeKernel =
    "__kernel void capprobe(__global float *a) {\n"
    "  const int i = get_global_id(0);\n"
    "  a[i] = a[i] * 2.0f + 1.0f;\n"
    "}\n";

// The option llama.rn's OpenCL backend adds on Adreno when the app sets
// GGML_OPENCL_ADRENO_USE_LARGE_BUFFER (MainApplication does).
const char *kLargeBufferOption = "-qcom-enable-large-buffer";

// ---- FastRPC (values from the public quic/fastrpc inc/remote.h).
constexpr uint32_t DSPRPC_GET_DSP_INFO = 2;   // enum handle_control_req_id
constexpr uint32_t DOMAIN_SUPPORT = 0;        // enum remote_dsp_attributes
constexpr uint32_t UNSIGNED_PD_SUPPORT = 1;
constexpr uint32_t ARCH_VER = 6;
constexpr uint32_t CDSP_DOMAIN_ID = 3;

struct remote_dsp_capability {
  uint32_t domain;
  uint32_t attribute_ID;
  uint32_t capability;
};
using remote_handle_control_t = int (*)(uint32_t, void *, uint32_t);

// ---- Output

constexpr size_t kMaxValue = 240;

void put(std::string &out, const char *key, const std::string &value) {
  std::string clean = value.substr(0, kMaxValue);
  // Printable ASCII only: one value per line, and NewStringUTF needs valid
  // modified UTF-8, which a driver string is not guaranteed to be.
  for (char &c : clean) {
    const unsigned char u = static_cast<unsigned char>(c);
    if (u < 0x20 || u > 0x7e) {
      c = ' ';
    }
  }
  out.append(key).append("=").append(clean).append("\n");
}

void put(std::string &out, const char *key, long long value) {
  put(out, key, std::to_string(value));
}

void putError(std::string &out, const char *key) {
  const char *error = dlerror();
  put(out, key, error ? error : "unknown");
}

template <typename Fn>
bool resolve(void *lib, const char *name, Fn &fn) {
  fn = reinterpret_cast<Fn>(dlsym(lib, name));
  return fn != nullptr;
}

// ---- OpenCL

struct OpenCl {
  clGetPlatformIDs_t getPlatformIDs;
  clGetPlatformInfo_t getPlatformInfo;
  clGetDeviceIDs_t getDeviceIDs;
  clGetDeviceInfo_t getDeviceInfo;
  clCreateContext_t createContext;
  clCreateProgramWithSource_t createProgramWithSource;
  clBuildProgram_t buildProgram;
  clReleaseProgram_t releaseProgram;
  clReleaseContext_t releaseContext;
};

std::string platformString(const OpenCl &cl, cl_platform_id platform,
                           cl_platform_info param) {
  char buffer[256] = {0};
  if (cl.getPlatformInfo(platform, param, sizeof(buffer) - 1, buffer,
                         nullptr) != CL_SUCCESS) {
    return "";
  }
  return buffer;
}

std::string deviceString(const OpenCl &cl, cl_device_id device,
                         cl_device_info param) {
  size_t size = 0;
  if (cl.getDeviceInfo(device, param, 0, nullptr, &size) != CL_SUCCESS ||
      size == 0) {
    return "";
  }
  std::vector<char> buffer(size + 1, 0);
  if (cl.getDeviceInfo(device, param, size, buffer.data(), nullptr) !=
      CL_SUCCESS) {
    return "";
  }
  return buffer.data();
}

cl_ulong deviceUlong(const OpenCl &cl, cl_device_id device,
                     cl_device_info param) {
  cl_ulong value = 0;
  cl.getDeviceInfo(device, param, sizeof(value), &value, nullptr);
  return value;
}

// CL error code of building the probe kernel with `options`; 0 is success.
cl_int buildProbe(const OpenCl &cl, cl_context context, cl_device_id device,
                  const char *options) {
  cl_int err = CL_SUCCESS;
  size_t length = strlen(kProbeKernel);
  cl_program program =
      cl.createProgramWithSource(context, 1, &kProbeKernel, &length, &err);
  if (program == nullptr || err != CL_SUCCESS) {
    return err != CL_SUCCESS ? err : -1;
  }
  err = cl.buildProgram(program, 1, &device, options, nullptr, nullptr);
  cl.releaseProgram(program);
  return err;
}

std::string probeOpenCl() {
  std::string out;
  void *lib = dlopen("libOpenCL.so", RTLD_NOW | RTLD_LOCAL);
  if (lib == nullptr) {
    put(out, "opencl.loaded", 0);
    putError(out, "opencl.error");
    return out;
  }
  put(out, "opencl.loaded", 1);

  OpenCl cl{};
  if (!resolve(lib, "clGetPlatformIDs", cl.getPlatformIDs) ||
      !resolve(lib, "clGetPlatformInfo", cl.getPlatformInfo) ||
      !resolve(lib, "clGetDeviceIDs", cl.getDeviceIDs) ||
      !resolve(lib, "clGetDeviceInfo", cl.getDeviceInfo) ||
      !resolve(lib, "clCreateContext", cl.createContext) ||
      !resolve(lib, "clCreateProgramWithSource", cl.createProgramWithSource) ||
      !resolve(lib, "clBuildProgram", cl.buildProgram) ||
      !resolve(lib, "clReleaseProgram", cl.releaseProgram) ||
      !resolve(lib, "clReleaseContext", cl.releaseContext)) {
    put(out, "opencl.error", "missing-symbol");
    return out;  // the library stays loaded: some drivers crash on unload
  }

  cl_uint platformCount = 0;
  cl_int err = cl.getPlatformIDs(0, nullptr, &platformCount);
  put(out, "opencl.platforms", err == CL_SUCCESS ? platformCount : 0);
  if (err != CL_SUCCESS || platformCount == 0) {
    put(out, "opencl.error", "no-platform");
    return out;
  }
  std::vector<cl_platform_id> platforms(platformCount > 4 ? 4 : platformCount);
  cl.getPlatformIDs(static_cast<cl_uint>(platforms.size()), platforms.data(),
                    nullptr);

  // The first GPU device, as llama.rn's OpenCL backend picks it.
  cl_platform_id platform = nullptr;
  cl_device_id device = nullptr;
  for (cl_platform_id candidate : platforms) {
    cl_uint deviceCount = 0;
    if (cl.getDeviceIDs(candidate, CL_DEVICE_TYPE_GPU, 1, &device,
                        &deviceCount) == CL_SUCCESS &&
        deviceCount > 0 && device != nullptr) {
      platform = candidate;
      break;
    }
    device = nullptr;
  }
  if (device == nullptr) {
    put(out, "opencl.error", "no-gpu-device");
    return out;
  }

  put(out, "opencl.platform.name",
      platformString(cl, platform, CL_PLATFORM_NAME));
  put(out, "opencl.platform.vendor",
      platformString(cl, platform, CL_PLATFORM_VENDOR));
  put(out, "opencl.platform.version",
      platformString(cl, platform, CL_PLATFORM_VERSION));
  put(out, "opencl.device.name", deviceString(cl, device, CL_DEVICE_NAME));
  put(out, "opencl.device.vendor", deviceString(cl, device, CL_DEVICE_VENDOR));
  put(out, "opencl.device.version",
      deviceString(cl, device, CL_DEVICE_VERSION));
  put(out, "opencl.device.driver", deviceString(cl, device, CL_DRIVER_VERSION));
  put(out, "opencl.device.openclC",
      deviceString(cl, device, CL_DEVICE_OPENCL_C_VERSION));
  put(out, "opencl.device.globalMemBytes",
      static_cast<long long>(
          deviceUlong(cl, device, CL_DEVICE_GLOBAL_MEM_SIZE)));
  put(out, "opencl.device.maxAllocBytes",
      static_cast<long long>(
          deviceUlong(cl, device, CL_DEVICE_MAX_MEM_ALLOC_SIZE)));
  const std::string extensions =
      deviceString(cl, device, CL_DEVICE_EXTENSIONS);
  put(out, "opencl.device.largeBufferExt",
      extensions.find("cl_qcom_large_buffer") != std::string::npos ? 1 : 0);

  cl_context context = cl.createContext(nullptr, 1, &device, nullptr, nullptr,
                                        &err);
  if (context == nullptr || err != CL_SUCCESS) {
    put(out, "opencl.context", err != CL_SUCCESS ? err : -1);
    put(out, "opencl.error", "no-context");
    return out;
  }
  put(out, "opencl.context", 0);
  put(out, "opencl.build.plain", buildProbe(cl, context, device, ""));
  put(out, "opencl.build.largeBuffer",
      buildProbe(cl, context, device, kLargeBufferOption));
  cl.releaseContext(context);
  return out;
}

// ---- Hexagon (detect only)

void queryDsp(std::string &out, remote_handle_control_t control,
              uint32_t attribute, const char *valueKey, const char *errKey) {
  remote_dsp_capability cap{CDSP_DOMAIN_ID, attribute, 0};
  const int err = control(DSPRPC_GET_DSP_INFO, &cap, sizeof(cap));
  put(out, errKey, err);
  if (err == 0) {
    put(out, valueKey, cap.capability);
  }
}

std::string probeHtp() {
  std::string out;
  void *lib = dlopen("libcdsprpc.so", RTLD_NOW | RTLD_LOCAL);
  if (lib == nullptr) {
    put(out, "htp.rpcLoaded", 0);
    putError(out, "htp.error");
    return out;
  }
  put(out, "htp.rpcLoaded", 1);

  remote_handle_control_t control = nullptr;
  if (!resolve(lib, "remote_handle_control", control)) {
    put(out, "htp.error", "missing-symbol");
    return out;
  }
  queryDsp(out, control, DOMAIN_SUPPORT, "htp.cdsp", "htp.cdspErr");
  queryDsp(out, control, UNSIGNED_PD_SUPPORT, "htp.unsignedPd",
           "htp.unsignedPdErr");
  // Raw ARCH_VER; ProbeRunner decodes it the way ggml-hexagon does.
  queryDsp(out, control, ARCH_VER, "htp.archVer", "htp.archVerErr");
  return out;
}

jstring toJava(JNIEnv *env, const std::string &text) {
  return env->NewStringUTF(text.c_str());
}

}  // namespace

extern "C" JNIEXPORT jstring JNICALL
Java_com_pocketpal_capability_NativeProbe_openCl(JNIEnv *env, jobject) {
  return toJava(env, probeOpenCl());
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_pocketpal_capability_NativeProbe_htp(JNIEnv *env, jobject) {
  return toJava(env, probeHtp());
}

// Debug builds only (CapabilityProbeService checks): a real native crash, so
// the crash path can be checked on a phone without a broken driver.
extern "C" JNIEXPORT void JNICALL
Java_com_pocketpal_capability_NativeProbe_crashForTest(JNIEnv *, jobject) {
  abort();
}
