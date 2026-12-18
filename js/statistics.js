/*
 * statistics.js — summary statistics and Monte Carlo confidence intervals.
 *
 * A single simulation run is one possible 12 weeks. Run it many times with
 * different seeds and you get a spread of answers. The 95% confidence
 * interval says: "the true long-run average is very likely in this range."
 *
 *   CI = mean ± t(0.975, n−1) × s / √n
 *
 * t comes from Student's t distribution because the standard deviation s
 * is estimated from the sample itself.
 */
(function (root) {
  'use strict';
  const CMS = (root.CMS = root.CMS || {});

  // Two-sided 95% critical values t(0.975, df) for df = 1..30.
  const T_975 = [
    12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
    2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086,
    2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
  ];
  const T_975_LARGE = [
    [30, 2.042],
    [40, 2.021],
    [60, 2.0],
    [120, 1.98],
    [Infinity, 1.96],
  ];

  /** t(0.975, df). Exact table to df 30, then interpolated in 1/df. */
  function tCritical95(df) {
    if (!(df >= 1)) throw new Error('Degrees of freedom must be at least 1');
    if (df <= 30) return T_975[Math.floor(df) - 1];
    for (let i = 1; i < T_975_LARGE.length; i++) {
      const [dfHigh, tHigh] = T_975_LARGE[i];
      if (df <= dfHigh) {
        const [dfLow, tLow] = T_975_LARGE[i - 1];
        const x = 1 / df;
        const xLow = 1 / dfLow;
        const xHigh = dfHigh === Infinity ? 0 : 1 / dfHigh;
        return tHigh + ((tLow - tHigh) * (x - xHigh)) / (xLow - xHigh);
      }
    }
    return 1.96;
  }

  function mean(values) {
    if (values.length === 0) return NaN;
    let sum = 0;
    for (const v of values) sum += v;
    return sum / values.length;
  }

  /** Sample standard deviation (divides by n − 1). */
  function standardDeviation(values) {
    const n = values.length;
    if (n < 2) return 0;
    const m = mean(values);
    let squares = 0;
    for (const v of values) squares += (v - m) * (v - m);
    return Math.sqrt(squares / (n - 1));
  }

  /** Mean, standard deviation and 95% confidence interval of a sample. */
  function confidenceInterval95(values) {
    const n = values.length;
    const m = mean(values);
    const sd = standardDeviation(values);
    const halfWidth = n >= 2 ? (tCritical95(n - 1) * sd) / Math.sqrt(n) : NaN;
    return { n, mean: m, sd, halfWidth, low: m - halfWidth, high: m + halfWidth };
  }

  /** Metrics collected from every replication. */
  // better: which direction is good ('high', 'low', or null for neutral)
  const METRICS = [
    { key: 'availability', label: 'Line running', unit: '%', better: 'high', get: (r) => r.lineAvailability * 100 },
    { key: 'throughput', label: 'Packages shipped', unit: 'units', better: 'high', get: (r) => r.throughput },
    { key: 'lostProduction', label: 'Packages lost', unit: 'units', better: 'low', get: (r) => r.lostProduction },
    { key: 'downtime', label: 'Machine downtime', unit: 'h', better: 'low', get: (r) => r.machineDowntimeHours },
    { key: 'failures', label: 'Breakdowns', unit: '', better: 'low', get: (r) => r.failures },
    { key: 'repairWait', label: 'Avg wait for a technician', unit: 'h', better: 'low', get: (r) => r.technicians.avgRepairWait },
    { key: 'techUtil', label: 'How busy technicians were', unit: '%', better: null, get: (r) => r.technicians.utilization * 100 },
    { key: 'cost', label: 'Total cost', unit: '$', better: 'low', get: (r) => r.costs.total },
  ];

  /**
   * Summarise paired replications of two strategies.
   * pairs: [{ rtf: results, pm: results }, ...] run with the same seeds.
   * The difference (PM − RTF) is computed per replication. Because both
   * strategies saw the same random numbers, this paired interval is much
   * tighter than comparing two separate averages.
   */
  function summarizePairs(pairs) {
    const summary = {};
    for (const metric of METRICS) {
      const rtf = pairs.map((p) => metric.get(p.rtf));
      const pm = pairs.map((p) => metric.get(p.pm));
      const diff = pm.map((v, i) => v - rtf[i]);
      const diffCi = confidenceInterval95(diff);
      summary[metric.key] = {
        metric,
        rtf: confidenceInterval95(rtf),
        pm: confidenceInterval95(pm),
        difference: diffCi,
        significant: pairs.length >= 2 && (diffCi.low > 0 || diffCi.high < 0),
      };
    }
    return summary;
  }

  CMS.stats = { mean, standardDeviation, tCritical95, confidenceInterval95, summarizePairs, METRICS };
})(typeof window !== 'undefined' ? window : globalThis);
