#pragma once

#include <algorithm>
#include <cstdint>

namespace daisysp {
inline float fclamp(float in, float min_val, float max_val) {
    return (in < min_val) ? min_val : ((in > max_val) ? max_val : in);
}
} // namespace daisysp

// Stub ARM Cortex-M7 DWT cycle counter used for hardware profiling in signal_graph.h
struct DWT_Stub {
    uint32_t CYCCNT = 0;
};
static DWT_Stub g_dwt_stub;
#ifndef DWT
#define DWT (&g_dwt_stub)
#endif
