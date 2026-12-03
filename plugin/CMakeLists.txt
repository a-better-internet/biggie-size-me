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
    Source/Sequencer.cpp
    Source/BiggieEngine.cpp
    Source/PluginProcessor.cpp
    Source/PluginEditor.cpp)

target_include_directories(BiggieSizeMeal PRIVATE Source)

target_compile_definitions(BiggieSizeMeal PUBLIC
    JUCE_WEB_BROWSER=1
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_VST3_EMULATE_MIDI_CC_WITH_PARAMETERS=0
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
# Offline tests (no DAW, no audio device):
#   BiggieTests <plugin/tests/reference> [wav-output-dir]
# note parity with the web sequencer, level parity with Chromium, clip safety,
# DAW sync and MIDI. See tests/EngineTest.cpp.
# ---------------------------------------------------------------------------
if(BIGGIE_BUILD_TESTS)
    juce_add_console_app(BiggieTests PRODUCT_NAME "BiggieTests")
    target_sources(BiggieTests PRIVATE tests/EngineTest.cpp Source/Sequencer.cpp Source/BiggieEngine.cpp)
    target_include_directories(BiggieTests PRIVATE Source tests)
    target_compile_definitions(BiggieTests PRIVATE JUCE_USE_CURL=0 JUCE_WEB_BROWSER=0 JUCE_STANDALONE_APPLICATION=1)
    target_link_libraries(BiggieTests
        PRIVATE juce::juce_audio_formats juce::juce_dsp
        PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)

    # Loads the built VST3 like a DAW would: BiggieHostTest "<path>/Biggie Size Meal.vst3"
    juce_add_console_app(BiggieHostTest PRODUCT_NAME "BiggieHostTest")
    target_sources(BiggieHostTest PRIVATE tests/HostTest.cpp)
    target_compile_definitions(BiggieHostTest PRIVATE JUCE_USE_CURL=0 JUCE_WEB_BROWSER=0
        JUCE_PLUGINHOST_VST3=1 JUCE_STANDALONE_APPLICATION=1)
    target_link_libraries(BiggieHostTest
        PRIVATE juce::juce_audio_processors
        PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
endif()
