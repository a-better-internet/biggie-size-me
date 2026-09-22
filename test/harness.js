// Entry point the build turns into build/harness.mjs so Node-side tests can
// import the instrument's internals without a JSX loader.
export * from "../src/ArpSynth.jsx";
export { default as ArpSynth } from "../src/ArpSynth.jsx";
