cmake_minimum_required(VERSION 3.22)

# Universal binary (Apple Silicon + Intel) and a sensible minimum macOS.
# These must be set before project().
if(NOT DEFINED CMAKE_OSX_ARCHITECTURES)
    set(CMAKE_OSX_ARCHITECTURES "arm64;x86_64" CACHE STRING "macOS architectures")
endif()
if(NOT DEFINED CMAKE_OSX_DEPLOYMENT_TARGET)
    set(CMAKE_OSX_DEPLOYMENT_TARGET "11.0" CACHE STRING "Minimum macOS version")
endif()

project(BiggieSizeMeal VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

option(BIGGIE_COPY_AFTER_BUILD "Install the plugins into ~/Library/Audio/Plug-Ins after building" OFF)
option(BIGGIE_BUILD_TESTS "Build the offline render test" ON)

# ---------------------------------------------------------------------------
# JUCE: use a local checkout if JUCE_DIR is given, otherwise download it.
# ---------------------------------------------------------------------------
set(JUCE_DIR "" CACHE PATH "Path to a local JUCE checkout (optional)")

if(JUCE_DIR)
    add_subdirectory("${JUCE_DIR}" "${CMAKE_BINARY_DIR}/JUCE")
else()
    include(FetchContent)
    FetchContent_Declare(JUCE
        GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
        GIT_TAG        9.0.6
        GIT_SHALLOW    TRUE)
    FetchContent_MakeAvailable(JUCE)
endif()

# ---------------------------------------------------------------------------
# The plugin
# ---------------------------------------------------------------------------
juce_add_plugin(BiggieSizeMeal
    COMPANY_NAME                "A Better Internet"
    BUNDLE_ID                   com.abetterinternet.biggiesizemeal
    PRODUCT_NAME                "Biggie Size Meal"
    DESCRIPTION                 "Old fashioned generative arp synthesizer"
    PLUGIN_MANUFACTURER_CODE    Abin
    PLUGIN_CODE                 Bgsm
    FORMATS                     AU VST3 Standalone
    IS_SYNTH                    TRUE
    NEEDS_MIDI_INPUT            TRUE
    NEEDS_MIDI_OUTPUT           TRUE
    IS_MIDI_EFFECT              FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS FALSE
    NEEDS_WEB_BROWSER           TRUE
    AU_MAIN_TYPE                kAudioUnitType_MusicDevice
    VST3_CATEGORIES             Instrument Synth Generator
    COPY_PLUGIN_AFTER_BUILD     ${BIGGIE_COPY_AFTER_BUILD})

juce_add_binary_data(BiggieSizeMealUI
    HEADER_NAME BiggieUI.h
    NAMESPACE   BiggieUI
    SOURCES     ui/index.html)

target_sources(BiggieSizeMeal PRIVATE
    Source/ArpEngine.cpp
    Source/PluginProcessor.cpp
    Source/PluginEditor.cpp)

target_include_directories(BiggieSizeMeal PRIVATE Source)

target_compile_definitions(BiggieSizeMeal PUBLIC
    JUCE_WEB_BROWSER=1
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_DISPLAY_SPLASH_SCREEN=0)

target_link_libraries(BiggieSizeMeal
    PRIVATE
        BiggieSizeMealUI
        juce::juce_audio_utils
        juce::juce_gui_extra
        juce::juce_dsp
    PUBLIC
        juce::juce_recommended_config_flags
        juce::juce_recommended_lto_flags
        juce::juce_recommended_warning_flags)

# ---------------------------------------------------------------------------
# Offline render test: renders a few seconds of every preset and checks the
# output is audible, finite and not clipping. Needs no audio device or DAW.
# ---------------------------------------------------------------------------
if(BIGGIE_BUILD_TESTS)
    juce_add_console_app(BiggieRenderTest PRODUCT_NAME "BiggieRenderTest")
    target_sources(BiggieRenderTest PRIVATE tests/RenderTest.cpp Source/ArpEngine.cpp)
    target_include_directories(BiggieRenderTest PRIVATE Source)
    target_compile_definitions(BiggieRenderTest PRIVATE JUCE_USE_CURL=0 JUCE_WEB_BROWSER=0)
    target_link_libraries(BiggieRenderTest
        PRIVATE juce::juce_audio_formats juce::juce_dsp
        PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
endif()
