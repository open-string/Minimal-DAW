cmake_minimum_required(VERSION 3.25)
project(SoundFramesVST LANGUAGES C CXX OBJCXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_OSX_DEPLOYMENT_TARGET 14.0)
set(SMTG_ENABLE_VST3_PLUGIN_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SMTG_ENABLE_VST3_HOSTING_EXAMPLES OFF CACHE BOOL "" FORCE)
set(SMTG_ENABLE_VSTGUI_SUPPORT OFF CACHE BOOL "" FORCE)
set(SMTG_BUILD_UNIVERSAL_BINARY OFF CACHE BOOL "" FORCE)
set(SMTG_CREATE_PLUGIN_LINK OFF CACHE BOOL "" FORCE)
add_subdirectory(../../../.deps/vst3sdk sdk)
add_library(SoundFramesVST SHARED VSTBridge.mm
    ../../../.deps/vst3sdk/public.sdk/source/vst/hosting/module_mac.mm
    ../../../.deps/vst3sdk/public.sdk/source/vst/hosting/plugprovider.cpp
    ../../../.deps/vst3sdk/public.sdk/source/common/memorystream.cpp)
target_link_libraries(SoundFramesVST PRIVATE sdk_hosting "-framework Cocoa" "-framework CoreFoundation")
target_compile_options(SoundFramesVST PRIVATE $<$<COMPILE_LANGUAGE:OBJCXX>:-fobjc-arc>)
target_include_directories(SoundFramesVST PRIVATE ../../../.deps/vst3sdk)
set_target_properties(SoundFramesVST PROPERTIES INSTALL_NAME_DIR "@rpath" BUILD_WITH_INSTALL_NAME_DIR ON)
