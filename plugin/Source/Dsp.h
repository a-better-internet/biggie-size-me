#pragma once

// DSP building blocks that reproduce what the web version's Web Audio nodes do.

#include <algorithm>
#include <cmath>

namespace biggie::dsp
{

constexpr double pi = 3.14159265358979323846;

// One-pole smoother matching AudioParam.setTargetAtTime(target, t, timeConstant).
struct Smoothed
{
    double value = 0, coef = 1;
    void setTimeConstant (double tau, double sampleRate) { coef = 1.0 - std::exp (-1.0 / (std::max (1e-6, tau) * sampleRate)); }
    void snap (double v) { value = v; }
    double next (double target) { value += (target - value) * coef; return value; }
};

// BiquadFilterNode, coefficient formulas from the Web Audio spec. Q is in dB for
// lowpass/highpass, exactly as the browser interprets it.
struct BiquadCoefs
{
    double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;

    void lowpass (double freq, double qDb, double sampleRate)  { make (freq, qDb, sampleRate, false); }
    void highpass (double freq, double qDb, double sampleRate) { make (freq, qDb, sampleRate, true); }

private:
    void make (double freq, double qDb, double sampleRate, bool high)
    {
        const double nyquist = sampleRate * 0.5;
        const double f = std::clamp (freq, 1.0, nyquist * 0.9999);
        const double w0 = 2.0 * pi * f / sampleRate;
        const double alpha = std::sin (w0) / (2.0 * std::pow (10.0, qDb / 20.0));
        const double c = std::cos (w0);
        const double a0 = 1.0 + alpha;
        if (high) { b0 = (1 + c) * 0.5; b1 = -(1 + c); b2 = (1 + c) * 0.5; }
        else      { b0 = (1 - c) * 0.5; b1 = 1 - c;    b2 = (1 - c) * 0.5; }
        b0 /= a0; b1 /= a0; b2 /= a0;
        a1 = (-2.0 * c) / a0;
        a2 = (1.0 - alpha) / a0;
    }
};

struct BiquadState
{
    double z1 = 0, z2 = 0;
    void reset() { z1 = z2 = 0; }
    double process (const BiquadCoefs& k, double x)
    {
        const double y = k.b0 * x + z1;
        z1 = k.b1 * x - k.a1 * y + z2;
        z2 = k.b2 * x - k.a2 * y;
        return y;
    }
};

// ---------------------------------------------------------------- curves
// makeDriveCurve: normalised tanh, unity peak at any drive. A WaveShaper clamps
// its input to [-1, 1], so values beyond that hit the curve's endpoints.
inline double driveShape (double x, double k, double norm, bool identity)
{
    x = std::clamp (x, -1.0, 1.0);
    return identity ? x : std::tanh (k * x) / norm;
}

// makeCeilingCurve: linear below the knee, tanh into the ceiling above it.
inline double ceilingShape (double x, double ceiling, double knee)
{
    x = std::clamp (x, -1.0, 1.0);
    const double a = std::abs (x);
    if (a <= knee) return x;
    static const double tn = std::tanh (2.0);
    const double y = knee + (ceiling - knee) * (std::tanh (((a - knee) / (1.0 - knee)) * 2.0) / tn);
    return x < 0 ? -y : y;
}

// ---------------------------------------------------------------- oscillators
// Shapes match Chromium's built-in OscillatorNode types: same starting phase, and
// sawtooth/square scaled the way Chromium peak-normalises its band-limited tables
// (measured: RMS 0.489 saw / 0.847 square, i.e. x0.848 of the ideal shapes).
inline double polyBlep (double t, double dt)
{
    if (t < dt)       { t /= dt;            return t + t - t * t - 1.0; }
    if (t > 1.0 - dt) { t = (t - 1.0) / dt; return t * t + t + t + 1.0; }
    return 0.0;
}

inline double oscSample (int waveform, double phase, double dt)
{
    constexpr double chromeNorm = 0.848;
    switch (waveform)
    {
        case 1: // triangle, starts at 0 rising
            return phase < 0.25 ? 4.0 * phase : (phase < 0.75 ? 2.0 - 4.0 * phase : 4.0 * phase - 4.0);
        case 2: // sawtooth, starts at 0 rising, wraps at half phase
        {
            double t = phase + 0.5; if (t >= 1.0) t -= 1.0;
            return chromeNorm * (2.0 * t - 1.0 - polyBlep (t, dt));
        }
        case 3: // square, high first half
        {
            double v = phase < 0.5 ? 1.0 : -1.0;
            v += polyBlep (phase, dt);
            double t2 = phase + 0.5; if (t2 >= 1.0) t2 -= 1.0;
            v -= polyBlep (t2, dt);
            return chromeNorm * v;
        }
        default:
            return std::sin (2.0 * pi * phase);
    }
}

// ---------------------------------------------------------------- limiter
// DynamicsCompressorNode as the web version configures it (knee 0, ratio 20,
// attack 3 ms, release 150 ms), including the spec's automatic makeup gain
// ((1 / curve(0 dBFS)) ^ 0.6, measured +1.14 dB in Chromium) and its 6 ms lookahead.
class Limiter
{
public:
    void prepare (double sampleRate)
    {
        sr = sampleRate;
        delayLen = std::max (1, (int) std::lround (0.006 * sr));
        std::fill (std::begin (bufL), std::end (bufL), 0.0f);
        std::fill (std::begin (bufR), std::end (bufR), 0.0f);
        pos = 0;
        envDb = 0;
        attackCoef = 1.0 - std::exp (-1.0 / (0.003 * sr));
        releaseCoef = 1.0 - std::exp (-1.0 / (0.15 * sr));
        thr.setTimeConstant (0.02, sr); ratio.setTimeConstant (0.02, sr);
        thr.snap (-2); ratio.snap (20);
    }

    // enabled: threshold -2 / ratio 20; disabled: threshold 0 / ratio 1 (transparent)
    void process (float* l, float* r, int n, bool enabled)
    {
        const double thrT = enabled ? -2.0 : 0.0, ratioT = enabled ? 20.0 : 1.0;
        for (int i = 0; i < n; ++i)
        {
            const double t = thr.next (thrT), q = std::max (1.0, ratio.next (ratioT));
            const double in = std::max (std::abs ((double) l[i]), std::abs ((double) r[i]));
            const double xDb = in > 1e-9 ? 20.0 * std::log10 (in) : -180.0;
            const double target = xDb > t ? (t + (xDb - t) / q) - xDb : 0.0;
            envDb += (target - envDb) * (target < envDb ? attackCoef : releaseCoef);

            // makeup = (1 / curve(1.0)) ^ 0.6, where curve(1.0) = 10^((t + (0 - t)/q)/20)
            const double fullRangeDb = t < 0 ? t + (0.0 - t) / q : 0.0;
            const double makeup = std::pow (10.0, -fullRangeDb * 0.6 / 20.0);
            const double g = std::pow (10.0, envDb / 20.0) * makeup;

            const float dl = bufL[pos], dr = bufR[pos];
            bufL[pos] = l[i]; bufR[pos] = r[i];
            pos = (pos + 1) % delayLen;
            l[i] = (float) (dl * g);
            r[i] = (float) (dr * g);
        }
        reductionDb = -envDb;
    }

    double getReductionDb() const { return reductionDb; }

private:
    double sr = 48000;
    float bufL[2048] {}, bufR[2048] {};
    int delayLen = 288, pos = 0;
    double envDb = 0, attackCoef = 0, releaseCoef = 0, reductionDb = 0;
    Smoothed thr, ratio;
};

} // namespace biggie::dsp
