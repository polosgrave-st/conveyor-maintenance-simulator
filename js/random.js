/*
 * random.js — seedable random numbers and probability distributions.
 *
 * Why seedable? A simulation is only useful as evidence if it can be re-run
 * and give the exact same answer. Every random draw in this project comes
 * from a named stream whose seed is derived from (base seed, stream name),
 * so "seed 2026" always produces the same breakdowns and repairs.
 *
 * Distributions share one small interface:
 *     { type, mean, sample(stream), describe() }
 * The engine only ever calls sample(), so a new failure model (lognormal,
 * empirical, ...) can be added here without touching the simulation engine.
 */
(function (root) {
  'use strict';
  const CMS = (root.CMS = root.CMS || {});

  /** Hash any list of values into a well-mixed unsigned 32-bit seed. */
  function hashSeed(...parts) {
    const text = parts.join('|');
    let h = 1779033703 ^ text.length;
    for (let i = 0; i < text.length; i++) {
      h = Math.imul(h ^ text.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^ (h >>> 16)) >>> 0;
  }

  /**
   * Mulberry32 generator: small, fast, and statistically solid for
   * simulation work (not for cryptography).
   */
  class RandomStream {
    constructor(seed) {
      this.state = seed >>> 0;
    }
    /** Uniform number strictly between 0 and 1 (never exactly 0 or 1). */
    next() {
      this.state = (this.state + 0x6d2b79f5) >>> 0;
      let t = this.state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return (((t ^ (t >>> 14)) >>> 0) + 0.5) / 4294967296;
    }
    /** Standard normal draw (Box–Muller). Used by tests. */
    normal() {
      const u1 = this.next();
      const u2 = this.next();
      return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    }
  }

  /** Independent stream for one purpose, e.g. createStream(2026, 'life-3'). */
  function createStream(seed, name) {
    return new RandomStream(hashSeed(seed, name));
  }

  /** Lanczos approximation of the gamma function (needed for Weibull means). */
  const LANCZOS = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  function gamma(z) {
    if (z < 0.5) return Math.PI / (Math.sin(Math.PI * z) * gamma(1 - z));
    z -= 1;
    let x = LANCZOS[0];
    for (let i = 1; i < 9; i++) x += LANCZOS[i] / (z + i);
    const t = z + 7.5;
    return Math.sqrt(2 * Math.PI) * Math.pow(t, z + 0.5) * Math.exp(-t) * x;
  }

  // ---------------------------------------------------------------------
  // Distributions
  // ---------------------------------------------------------------------

  /**
   * Exponential: "random" failures with a constant failure rate.
   * It is memoryless — an old machine is exactly as likely to fail in the
   * next hour as a new one — which is why preventive maintenance cannot
   * help under this model.
   */
  function exponential(mean) {
    if (!(mean > 0)) throw new Error('Exponential mean must be > 0');
    return {
      type: 'exponential',
      mean,
      sample: (stream) => -mean * Math.log(stream.next()),
      describe: () => `Exponential(mean ${mean.toFixed(1)} h)`,
    };
  }

  /**
   * Weibull with shape β, parameterised by its mean so MTBF keeps meaning
   * "average time between failures" whichever model is chosen.
   *   β < 1 early-life failures, β = 1 exponential, β > 1 wear-out.
   */
  function weibull(mean, shape) {
    if (!(mean > 0)) throw new Error('Weibull mean must be > 0');
    if (!(shape > 0)) throw new Error('Weibull shape must be > 0');
    const scale = mean / gamma(1 + 1 / shape);
    return {
      type: 'weibull',
      mean,
      shape,
      scale,
      sample: (stream) => scale * Math.pow(-Math.log(stream.next()), 1 / shape),
      describe: () => `Weibull(β ${shape.toFixed(2)}, mean ${mean.toFixed(1)} h)`,
    };
  }

  /** Fixed value. Used for preventive-maintenance duration and in tests. */
  function deterministic(value) {
    if (!(value >= 0)) throw new Error('Deterministic value must be >= 0');
    return {
      type: 'deterministic',
      mean: value,
      sample: () => value,
      describe: () => `Fixed ${value} h`,
    };
  }

  /** Build a distribution from a plain settings object. */
  function makeDistribution({ type, mean, shape }) {
    switch (type) {
      case 'exponential':
        return exponential(mean);
      case 'weibull':
        return weibull(mean, shape);
      case 'deterministic':
        return deterministic(mean);
      default:
        throw new Error(`Unknown distribution type "${type}"`);
    }
  }

  CMS.random = {
    hashSeed,
    RandomStream,
    createStream,
    gamma,
    exponential,
    weibull,
    deterministic,
    makeDistribution,
  };
})(typeof window !== 'undefined' ? window : globalThis);
