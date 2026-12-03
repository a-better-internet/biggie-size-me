#include "Sequencer.h"

#include <algorithm>

namespace biggie
{

// One full pass of the arpeggio as semitone offsets from the voice root.
void buildArpSequence (const std::vector<int>& tones, int pattern, double octaves, int octOrder, Rng& rng, SemiSeq& seq)
{
    seq.clear();
    const int n = (int) tones.size();
    if (n == 0) { seq.push_back (0); return; }

    FixedVec<int, 64> order;

    switch (pattern)
    {
        case pDown:
            for (int i = n - 1; i >= 0; --i) order.push_back (i);
            break;
        case pUpDown:
            for (int i = 0; i < n; ++i) order.push_back (i);
            for (int i = n - 2; i > 0; --i) order.push_back (i);
            break;
        case pDownUp:
            for (int i = n - 1; i >= 0; --i) order.push_back (i);
            for (int i = 1; i < n - 1; ++i) order.push_back (i);
            break;
        case pUpDownX:
            for (int i = 0; i < n; ++i) order.push_back (i);
            for (int i = n - 1; i >= 0; --i) order.push_back (i);
            break;
        case pConverge:
            for (int lo = 0, hi = n - 1; lo <= hi; ++lo, --hi)
            {
                order.push_back (lo);
                if (lo != hi) order.push_back (hi);
            }
            break;
        case pDiverge:
        {
            const double mid = (n - 1) / 2.0;
            std::array<int, 64> idx {};
            for (int i = 0; i < n; ++i) idx[(size_t) i] = i;
            std::stable_sort (idx.begin(), idx.begin() + n, [mid] (int a, int b)
            {
                const double da = std::abs (a - mid), db = std::abs (b - mid);
                if (std::abs (da - db) > 1e-12) return da < db;
                return a < b;
            });
            for (int i = 0; i < n; ++i) order.push_back (idx[(size_t) i]);
            break;
        }
        case pPinky:
            for (int i = 0; i < std::max (1, n - 1); ++i) { order.push_back (i); order.push_back (n - 1); }
            break;
        case pThumb:
            if (n == 1) { order.push_back (0); break; }
            for (int i = 1; i < n; ++i) { order.push_back (0); order.push_back (i); }
            break;
        case pShuffle:
        {
            std::array<int, 64> a {};
            for (int i = 0; i < n; ++i) a[(size_t) i] = i;
            for (int i = n - 1; i > 0; --i)
            {
                const int j = (int) std::floor (rng() * (i + 1));
                std::swap (a[(size_t) i], a[(size_t) j]);
            }
            for (int i = 0; i < n; ++i) order.push_back (a[(size_t) i]);
            break;
        }
        case pWalk:
        {
            int p = (int) std::floor (rng() * n);
            for (int i = 0; i < n * 2; ++i)
            {
                order.push_back (p);
                // JS evaluates the left operand first: direction, then stride.
                const int dirSign = rng() < 0.5 ? -1 : 1;
                const int stride = rng() < 0.25 ? 2 : 1;
                p = clampi (p + dirSign * stride, 0, n - 1);
            }
            break;
        }
        case pRandom:
            for (int i = 0; i < n; ++i) order.push_back ((int) std::floor (rng() * n));
            break;
        default: // up
            for (int i = 0; i < n; ++i) order.push_back (i);
    }
    if (order.empty()) order.push_back (0);

    const int oct = clampi ((int) jsRound (octaves), 1, 4);
    FixedVec<int, 8> octs;
    for (int o = 0; o < oct; ++o) octs.push_back (o);
    if (octOrder == ooDown)
    {
        FixedVec<int, 8> r;
        for (int o = oct - 1; o >= 0; --o) r.push_back (o);
        octs = r;
    }
    else if (octOrder == ooAlt && oct > 1)
    {
        for (int o = oct - 2; o >= 1; --o) octs.push_back (o); // concat(slice(1,-1).reverse())
    }

    if (octOrder == ooSpiral)
    {
        for (int k = 0; k < order.size(); ++k)
            for (int o = 0; o < oct; ++o)
                seq.push_back (tones[(size_t) order[k]] + 12 * o);
    }
    else
    {
        for (int oi = 0; oi < octs.size(); ++oi)
            for (int k = 0; k < order.size(); ++k)
                seq.push_back (tones[(size_t) order[k]] + 12 * octs[oi]);
    }
    if (seq.empty()) seq.push_back (0);
}

void shapeSteps (const StepSeq& src, int length, int rotate, StepSeq& out)
{
    StepSeq fallback;
    const StepSeq* s = &src;
    if (src.empty()) { fallback.push_back (Step {}); s = &fallback; }
    const int len = length > 0 ? length : s->size();
    StepSeq tmp;
    for (int i = 0; i < len; ++i)
        tmp.push_back ((*s)[(i + rotate) % s->size()]);
    out = tmp;
}

int degreeToSemi (const std::vector<int>& scale, int deg)
{
    const int n = (int) scale.size();
    const int oct = (int) std::floor ((double) deg / n);
    return scale[(size_t) (((deg % n) + n) % n)] + 12 * oct;
}

// ---------------------------------------------------------------------------

Sequencer::Sequencer() : rng (1234), driftRng (driftSeedFrom (1234)) {}

void Sequencer::rebuildVoice (int vi, const Patch& P, bool keepPosition)
{
    auto& V = voices[(size_t) vi];
    const auto& tones = chords()[(size_t) clampi (chordIdx, 0, (int) chords().size() - 1)].tones;
    buildArpSequence (tones, (int) P[pattern], P[octaves], (int) P[octOrder], rng, scratchSeq);
    const int seqLen = scratchSeq.size();

    int len = P[steps] > 0 ? (int) P[steps] : seqLen;
    if (P[lenMax] > 0)
    {
        const int lo = std::max (1, (int) std::min (P[lenMin], P[lenMax]));
        len = randInt (rng, lo, std::max (lo, (int) P[lenMax]));
    }
    len = clampi (len + (int) P[poly] * vi, 1, 64);

    const int m = std::max (1, seqLen);
    const int rot = jsMod (jsMod ((int) P[rotate] + (int) P[voiceOffset] * vi, m) + seqLen, m);

    StepSeq base;
    for (int i = 0; i < seqLen; ++i) { Step s; s.semi = scratchSeq[i]; base.push_back (s); }
    shapeSteps (base, len, rot, V.steps);
    V.idx = keepPosition && ! V.steps.empty() ? V.idx % V.steps.size() : 0;
}

void Sequencer::rebuildAll (const Patch& P, bool keepPosition)
{
    for (int i = 0; i < 3; ++i)
        rebuildVoice (i, P, keepPosition);
}

void Sequencer::start (const Patch& P, double now)
{
    chordIdx = (int) P[chord];
    degree = 0; transpose = 0; dir = 1;
    lastEvo = -1e9;
    lastDrift = now;
    rng.reset (seedFrom (P[evoSeed]));
    driftRng.reset (driftSeedFrom (P[evoSeed]));
    rebuildAll (P, false);
    throttleCount = 0;
    throttleLimit = 1;
}

void Sequencer::structuralChange (const Patch& P, bool chordChanged)
{
    // Picking a chord by hand overrides wherever evolution wandered to; any
    // other structural knob leaves the evolved harmony alone.
    if (chordChanged)
        chordIdx = (int) P[chord];
    rebuildAll (P, true);
}

void Sequencer::presetLoaded (const Patch& P)
{
    chordIdx = (int) P[chord];
    rng.reset (seedFrom (P[evoSeed]));
    driftRng.reset (driftSeedFrom (P[evoSeed]));
    gen = 0; transpose = 0; degree = 0;
    rebuildAll (P, false);
}

void Sequencer::reseed (const Patch& P)
{
    rng.reset (seedFrom (P[evoSeed]));
    driftRng.reset (driftSeedFrom (P[evoSeed]));
    gen = 0; degree = 0; transpose = 0; dir = 1; lastEvo = -1e9;
    chordIdx = (int) P[chord];
    rebuildAll (P, false);
}

void Sequencer::resetEvolution (const Patch& P)
{
    gen = 0; degree = 0; transpose = 0; dir = 1; lastEvo = -1e9;
    chordIdx = (int) P[chord];
    rebuildAll (P, false);
}

void Sequencer::advanceDrift (const Patch& P, double t)
{
    const double dt = std::max (0.0, std::min (1.0, t - lastDrift));
    lastDrift = t;
    const double period = std::max (0.5, P[driftRate]);
    for (auto& d : drift)
    {
        d.t += dt / period;
        if (d.t >= 1) { d.a = d.b; d.b = driftRng() * 2 - 1; d.t = 0; }
    }
}

Patch Sequencer::effective (const Patch& P) const
{
    const int mode = (int) P[evoMode];
    const bool drifting = mode == 1 || mode == 3;
    const double amt = drifting ? clampd (P[evoTimbre], 0, 1) : 0.0;
    if (amt <= 0)
        return P;

    Patch e = P;
    e[cutoff] = clampd (P[cutoff] * std::pow (2.0, lerpDrift (drift[0]) * amt * 1.5), 60, 20000);
    e[detune] = clampd (P[detune] + lerpDrift (drift[1]) * amt * 14, 0, 60);
    e[pan]    = clampd (P[pan] + lerpDrift (drift[2]) * amt * 0.5, -1, 1);
    e[gate]   = clampd (P[gate] * (1 + lerpDrift (drift[3]) * amt * 0.4), 0.05, 2);
    return e;
}

void Sequencer::maybeMutate (int64_t step, const Patch& pe)
{
    const int mode = (int) pe[evoMode];
    if (! (mode == 2 || mode == 3))
        return;

    const double sub = subdivValues[(size_t) clampi ((int) pe[subdiv], 0, (int) subdivValues.size() - 1)];
    const double period = std::max (1.0, jsRound (pe[evoRate] * sub * 4)); // bars -> steps
    if ((double) step - lastEvo >= period)
    {
        lastEvo = (double) step;
        const int before = chordIdx;
        mutate (pe);
        if (before != chordIdx)
            rebuildAll (pe, true);
    }
}

void Sequencer::mutate (const Patch& P)
{
    const double d = clampd (P[evoDepth], 0, 1);
    auto p = [d] (double base) { return clampd (base, 0, 1) * (0.4 + 0.6 * d); };
    bool changed = false;

    // --- harmonic drift: step to a related chord ---
    if (rng() < p (P[evoChord]))
    {
        const auto& nb = chords()[(size_t) chordIdx].neighbours;
        if (! nb.empty())
            chordIdx = chordIndex (nb[(size_t) std::floor (rng() * (double) nb.size())]);
        else
            chordIdx = (int) std::floor (rng() * (double) chords().size());
        changed = true;
    }

    // --- transposition: bounded random walk through the scale ---
    if (rng() < p (P[evoTranspose]))
    {
        const auto& sc = scales()[(size_t) clampi ((int) P[scale], 0, (int) scales().size() - 1)].degrees;
        const int stride = 1 + (int) std::floor (rng() * (1 + d * 2));
        const int tryDeg = degree + dir * stride;
        const int semi = degreeToSemi (sc, tryDeg);
        if (std::abs (semi) <= std::abs (P[evoRange]))
        {
            degree = tryDeg;
            transpose = semi;
        }
        else
        {
            dir = -dir;
        }
        changed = true;
    }

    // --- pattern mutation: small surgical edits ---
    if (rng() < p (P[evoPattern]))
    {
        const int edits = 1 + (int) std::floor (d * 2.99);
        for (int c = 0; c < edits; ++c)
        {
            const int vi = (int) std::floor (rng() * std::max (1.0, P[voiceCount]));
            if (vi < 0 || vi > 2) continue;
            auto& V = voices[(size_t) vi];
            if (V.steps.empty()) continue;
            auto& s = V.steps;
            const int len = s.size();
            const int i = (int) std::floor (rng() * len);

            switch ((int) std::floor (rng() * 6))
            {
                case 0: // rotate: push(shift())
                {
                    const Step first = s[0];
                    for (int k = 0; k < len - 1; ++k) s[k] = s[k + 1];
                    s[len - 1] = first;
                    break;
                }
                case 1: // swap
                {
                    const int j = (int) std::floor (rng() * len);
                    std::swap (s[i], s[j]);
                    break;
                }
                case 2: s[i].rest = ! s[i].rest; break;
                case 3: s[i].oct = clampi (s[i].oct + (rng() < 0.5 ? -1 : 1), -2, 2); break;
                case 4: s[i].ratchet = rng() < 0.5 ? 1 : randInt (rng, 2, 4); break;
                case 5: s[i].accent = ! s[i].accent; break;
                default: break;
            }

            // Occasionally grow or shrink the loop, which shifts the polymeter.
            if (rng() < 0.25 * d)
            {
                const int nl = clampi (s.size() + (rng() < 0.5 ? -1 : 1), 2, 32);
                shapeSteps (s, nl, 0, s);
                V.idx = V.idx % s.size();
            }
        }
        changed = true;
    }

    if (changed)
        gen++;
}

} // namespace biggie
