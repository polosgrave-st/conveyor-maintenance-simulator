/*
 * tests.js — validation suite for the simulation engine.
 *
 * Run in Node:     node tests/tests.js
 * Run in browser:  open tests/index.html and look at the page / console.
 *
 * Each test checks the engine against something we can work out by hand
 * or with a known formula. Nothing here touches the user interface.
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && typeof require === 'function' && !root.document;
  if (isNode) {
    const path = require('path');
    for (const file of ['random', 'eventQueue', 'machine', 'sim', 'statistics']) {
      require(path.join(__dirname, '..', 'js', `${file}.js`));
    }
  }
  const CMS = root.CMS;
  const { random, EventQueue, sim, stats } = CMS;

  // -------------------------------------------------------------------
  // Tiny test harness
  // -------------------------------------------------------------------
  const results = [];
  function test(name, fn) {
    const checks = [];
    const t0 = Date.now();
    try {
      fn((condition, message) => {
        checks.push(message);
        if (!condition) throw new Error(message);
      });
      results.push({ name, passed: true, checks, ms: Date.now() - t0 });
    } catch (error) {
      results.push({ name, passed: false, checks, error: error.message, ms: Date.now() - t0 });
    }
  }
  const near = (a, b, tol) => Math.abs(a - b) <= tol;
  const fmt = (x, d = 4) => Number(x).toFixed(d);

  /** Machines that effectively never fail, for controlled scenarios. */
  const reliable = (name, overrides = {}) => ({ name, speedFactor: 1, mtbfFactor: 1e9, ...overrides });

  // -------------------------------------------------------------------
  // 1. Priority queue ordering
  // -------------------------------------------------------------------
  test('1. Priority queue returns events in time order', (check) => {
    const queue = new EventQueue();
    const stream = random.createStream(1, 'pq');
    const times = [];
    for (let i = 0; i < 5000; i++) {
      const t = Math.floor(stream.next() * 1000) / 10; // many exact ties
      times.push(t);
      queue.push({ time: t, priority: 5, label: i });
    }
    let previous = null;
    let popped = 0;
    let ordered = true;
    let tiesFifo = true;
    while (!queue.isEmpty()) {
      const e = queue.pop();
      if (previous) {
        if (e.time < previous.time) ordered = false;
        if (e.time === previous.time && e.label < previous.label) tiesFifo = false;
      }
      previous = e;
      popped++;
    }
    check(popped === 5000, `popped all 5000 events (got ${popped})`);
    check(ordered, 'times never go backwards');
    check(tiesFifo, 'equal times come out first-scheduled-first');

    const q2 = new EventQueue();
    q2.push({ time: 3, priority: 1, label: 'failure' });
    q2.push({ time: 3, priority: 0, label: 'repair done' });
    q2.push({ time: 1, priority: 9, label: 'early' });
    const order = [q2.pop().label, q2.pop().label, q2.pop().label].join(', ');
    check(order === 'early, repair done, failure', `priority breaks ties at equal time (${order})`);
    check(q2.pop() === undefined, 'empty queue pops undefined');
  });

  // -------------------------------------------------------------------
  // 2. Seeded random number reproducibility
  // -------------------------------------------------------------------
  test('2. Seeded random numbers are reproducible', (check) => {
    const a = random.createStream(2026, 'life-0');
    const b = random.createStream(2026, 'life-0');
    const c = random.createStream(2027, 'life-0');
    const d = random.createStream(2026, 'life-1');
    let same = true;
    let differsSeed = false;
    let differsName = false;
    let inRange = true;
    for (let i = 0; i < 1000; i++) {
      const x = a.next();
      if (x !== b.next()) same = false;
      if (x !== c.next()) differsSeed = true;
      if (x !== d.next()) differsName = true;
      if (!(x > 0 && x < 1)) inRange = false;
    }
    check(same, 'same seed + same stream name → identical sequence');
    check(differsSeed, 'different seed → different sequence');
    check(differsName, 'different stream name → different sequence');
    check(inRange, 'all draws strictly between 0 and 1');

    const run1 = sim.runSimulation({ seed: 77, strategy: 'PM' });
    const run2 = sim.runSimulation({ seed: 77, strategy: 'PM' });
    const run3 = sim.runSimulation({ seed: 78, strategy: 'PM' });
    check(run1.throughput === run2.throughput && run1.costs.total === run2.costs.total,
      `whole simulation repeats exactly with the same seed (${fmt(run1.throughput, 2)} units both times)`);
    check(run1.throughput !== run3.throughput, 'a different seed gives a different run');
  });

  // -------------------------------------------------------------------
  // 3. Exponential failure-time generation
  // -------------------------------------------------------------------
  test('3. Exponential and Weibull failure times have the right shape', (check) => {
    const n = 200000;
    const mean = 80;
    const dist = random.exponential(mean);
    const stream = random.createStream(3, 'exp');
    const xs = new Float64Array(n);
    for (let i = 0; i < n; i++) xs[i] = dist.sample(stream);
    const m = stats.mean(xs);
    const sd = stats.standardDeviation(Array.from(xs));
    const pBeyondMean = xs.filter((x) => x > mean).length / n;
    // Mean of n exponentials has sd = mean/√n ≈ 0.18 here; allow 4 sd.
    check(near(m, mean, 4 * mean / Math.sqrt(n)), `sample mean ${fmt(m, 2)} ≈ ${mean}`);
    check(near(sd, mean, 0.02 * mean), `standard deviation ${fmt(sd, 2)} ≈ mean (exponential property)`);
    check(near(pBeyondMean, Math.exp(-1), 0.005), `P(X > mean) = ${fmt(pBeyondMean)} ≈ e⁻¹ = ${fmt(Math.exp(-1))}`);

    // Memoryless: P(X > 2·mean | X > mean) = P(X > mean)
    const survivors = xs.filter((x) => x > mean);
    const conditional = survivors.filter((x) => x > 2 * mean).length / survivors.length;
    check(near(conditional, Math.exp(-1), 0.01), `memoryless: P(X>160 | X>80) = ${fmt(conditional)} ≈ ${fmt(Math.exp(-1))}`);

    // Kolmogorov–Smirnov goodness of fit against the exponential CDF.
    // A single KS test at the 5% level rejects a perfect generator 1 time in
    // 20 by design, so we run it on 200 independent streams and check that
    // the rejection rate is close to 5% (a broken generator would fail most).
    const streams = 200;
    const perStream = 5000;
    let rejections = 0;
    const sample = new Float64Array(perStream);
    for (let s = 0; s < streams; s++) {
      const st = random.createStream(3, `ks-${s}`);
      for (let i = 0; i < perStream; i++) sample[i] = dist.sample(st);
      sample.sort();
      let ks = 0;
      for (let i = 0; i < perStream; i++) {
        const F = 1 - Math.exp(-sample[i] / mean);
        ks = Math.max(ks, Math.abs(F - i / perStream), Math.abs(F - (i + 1) / perStream));
      }
      if (ks * Math.sqrt(perStream) > 1.358) rejections++;
    }
    const rate = rejections / streams;
    // Binomial(200, 0.05): mean 10, sd ≈ 3.1 → accept 2..20 rejections.
    check(rejections >= 2 && rejections <= 20,
      `KS test on ${streams} streams rejects ${fmt(rate * 100, 1)}% at the 5% level (expected ≈ 5%)`);

    const w = random.weibull(mean, 2.5);
    const ws = random.createStream(3, 'weibull');
    let sum = 0;
    for (let i = 0; i < n; i++) sum += w.sample(ws);
    check(near(sum / n, mean, 0.005 * mean), `Weibull(β 2.5) sample mean ${fmt(sum / n, 2)} ≈ ${mean}`);
    check(near(random.gamma(5), 24, 1e-9) && near(random.gamma(0.5), Math.sqrt(Math.PI), 1e-9),
      'gamma function: Γ(5) = 24 and Γ(½) = √π');
  });

  // -------------------------------------------------------------------
  // 4. Single-machine availability
  // -------------------------------------------------------------------
  test('4. Single machine: availability → MTBF / (MTBF + MTTR)', (check) => {
    for (const model of ['exponential', 'weibull']) {
      const mtbf = 50;
      const mttr = 5;
      const result = sim.runSimulation({
        machines: [{ name: 'Solo', speedFactor: 1, mtbfFactor: 1 }],
        mtbf,
        mttr,
        failureModel: model,
        weibullShape: 2,
        technicians: 1,
        durationHours: 500000,
        seed: 4,
      });
      const theory = mtbf / (mtbf + mttr);
      const simulated = result.machines[0].availability;
      check(near(simulated, theory, 0.004),
        `${model}: simulated ${fmt(simulated)} vs theory ${fmt(theory)} (${result.failures} failures)`);
      check(near(result.lineAvailability, simulated, 1e-6), `${model}: output-based availability matches time-based`);
    }
  });

  // -------------------------------------------------------------------
  // 5. Five-machine series behaviour
  // -------------------------------------------------------------------
  test('5. Five machines in series interact (not independent)', (check) => {
    const machines = [1, 2, 3, 4, 5].map((k) => ({ name: `M${k}`, speedFactor: 1, mtbfFactor: 1 }));
    const base = { machines, mtbf: 100, mttr: 5, failureModel: 'exponential', technicians: 5, durationHours: 300000, seed: 5 };

    const perfect = sim.runSimulation({ ...base, mtbf: 1e12 });
    check(near(perfect.throughput, perfect.maxThroughput, 1e-6 * perfect.maxThroughput),
      `no failures → throughput = rate × time (${fmt(perfect.throughput, 0)} units)`);

    const noBuffer = sim.runSimulation({ ...base, bufferCapacity: 0 });
    const single = 100 / 105;
    const product = Math.pow(single, 5);
    check(near(noBuffer.lineAvailability, product, 0.01),
      `zero buffers: line availability ${fmt(noBuffer.lineAvailability)} ≈ A⁵ = ${fmt(product)} (one machine down stops the whole line)`);
    check(noBuffer.lineAvailability < single - 0.1,
      `line (${fmt(noBuffer.lineAvailability)}) is far worse than one machine alone (${fmt(single)})`);

    const bigBuffer = sim.runSimulation({ ...base, bufferCapacity: 2000 });
    check(bigBuffer.lineAvailability > noBuffer.lineAvailability + 0.03,
      `buffers absorb failures: ${fmt(bigBuffer.lineAvailability)} with buffers vs ${fmt(noBuffer.lineAvailability)} without`);
    check(bigBuffer.lineAvailability <= single + 0.002,
      `line can never beat its own worst machine (${fmt(bigBuffer.lineAvailability)} ≤ ${fmt(single)})`);

    const ms = noBuffer.machines;
    const totalBlocked = ms.reduce((s, m) => s + m.timeIn.blocked + m.timeIn.starved, 0);
    check(totalBlocked > 0, `healthy machines lose time to neighbours' failures (${fmt(totalBlocked, 0)} h starved/blocked)`);
    const accounted = ms.every((m) =>
      near(Object.values(m.timeIn).reduce((s, v) => s + v, 0), base.durationHours, 1e-6 * base.durationHours));
    check(accounted, 'every machine-hour is assigned to exactly one state');
  });

  // -------------------------------------------------------------------
  // 6. Downstream starvation
  // -------------------------------------------------------------------
  test('6. Upstream failure starves downstream after buffers drain', (check) => {
    // M1 fails at exactly t = 10 h and is fixed in exactly 5 h.
    // Buffers start full: 60 units each, line rate 120/h → each lasts 0.5 h.
    const machines = [
      reliable('M1', { mtbfFactor: 1 }),
      reliable('M2'), reliable('M3'), reliable('M4'), reliable('M5'),
    ];
    const result = sim.runSimulation({
      machines,
      mtbf: 10,
      mttr: 5,
      failureModel: 'deterministic',
      repairModel: 'deterministic',
      bufferCapacity: 60,
      initialBufferFraction: 1,
      productionRate: 120,
      technicians: 1,
      durationHours: 20,
      recordTrace: true,
    });
    const m = result.machines;
    // M2 starts starving at 10.5, M3 at 11.0, M4 at 11.5, M5 at 12.0; all restart at 15.
    const expectedStarved = [0, 4.5, 4.0, 3.5, 3.0];
    expectedStarved.forEach((hours, i) => {
      check(near(m[i].timeIn.starved, hours, 1e-6), `M${i + 1} starved ${fmt(m[i].timeIn.starved, 3)} h (expected ${hours})`);
    });
    check(near(m[0].timeIn.repair, 5, 1e-9), `M1 under repair exactly 5 h`);
    const expectedOutput = 120 * 20 - 120 * 3; // last machine idle 12 → 15
    check(near(result.throughput, expectedOutput, 1e-6),
      `line output ${fmt(result.throughput, 2)} = ${expectedOutput} units (lost 3 h of output, not 5)`);
    const at11 = result.trace.find((s) => s.t >= 11.25);
    check(at11.states[0] === 'repair' && at11.states[1] === 'starved' && at11.states[4] === 'producing',
      `at t≈11.3 h: M1 repair, M2 starved, M5 still producing from buffer (${at11.states.join(', ')})`);
  });

  // -------------------------------------------------------------------
  // 7. Technician queue behaviour
  // -------------------------------------------------------------------
  test('7. Repairs wait in line when all technicians are busy', (check) => {
    // M1 and M2 both fail at t = 10 h; repair takes exactly 5 h.
    const machines = [
      reliable('M1', { mtbfFactor: 1 }),
      reliable('M2', { mtbfFactor: 1 }),
      reliable('M3'),
    ];
    const settings = {
      machines,
      mtbf: 10,
      mttr: 5,
      failureModel: 'deterministic',
      repairModel: 'deterministic',
      durationHours: 18,
    };
    const one = sim.runSimulation({ ...settings, technicians: 1 });
    const two = sim.runSimulation({ ...settings, technicians: 2 });
    check(one.technicians.jobsThatWaited === 1, `1 technician: one repair had to wait (${one.technicians.jobsThatWaited})`);
    check(near(one.technicians.avgRepairWait, 2.5, 1e-9), `1 technician: average wait (0 + 5) / 2 = ${fmt(one.technicians.avgRepairWait, 3)} h`);
    check(near(one.machines[1].timeIn.waitingRepair, 5, 1e-9), `second machine waited 5 h for the technician`);
    check(one.technicians.maxQueue === 1, `queue peaked at 1 job`);
    // tech busy 10→15 and 15→18 (second job still running at end): 8 of 18 h
    check(near(one.technicians.utilization, 8 / 18, 1e-9), `utilization ${fmt(one.technicians.utilization)} = 8 h busy / 18 h`);
    check(two.technicians.jobsThatWaited === 0 && two.technicians.avgRepairWait === 0, '2 technicians: nobody waits');
    check(two.throughput > one.throughput, `more technicians → more output (${fmt(two.throughput, 0)} vs ${fmt(one.throughput, 0)})`);

    // Breakdowns jump ahead of PM requests in the queue
    const prio = sim.runSimulation({
      machines: [reliable('A', { mtbfFactor: 1 }), reliable('B'), reliable('C', { mtbfFactor: 1.2 })],
      strategy: 'PM',
      mtbf: 10, // A fails at 10, C at 12
      mttr: 5,
      pmInterval: 11, // B asks for PM at 11 (A, C would too but fail first or later)
      pmDuration: 1,
      failureModel: 'deterministic',
      repairModel: 'deterministic',
      technicians: 1,
      durationHours: 15.5,
      bufferCapacity: 1e6,
    });
    // Tech fixes A 10→15. Queue at 15: B's PM (asked 11) and C's breakdown (12).
    // Breakdown goes first, so C is in repair and B still waits at 15.5.
    const [A, B, C] = prio.machines;
    check(near(C.timeIn.waitingRepair, 3, 1e-9) && near(C.timeIn.repair, 0.5, 1e-9),
      `breakdown (C) served before earlier PM request (C waited ${fmt(C.timeIn.waitingRepair, 2)} h, then repair started)`);
    check(B.pmCount === 0 && A.failures === 1, 'PM request is still waiting behind the breakdown');
  });

  // -------------------------------------------------------------------
  // 8. Preventive maintenance scheduling
  // -------------------------------------------------------------------
  test('8. Preventive maintenance is scheduled and renews machines', (check) => {
    const solo = (overrides) => sim.runSimulation({
      machines: [{ name: 'Solo', speedFactor: 1, mtbfFactor: 1 }],
      failureModel: 'deterministic',
      repairModel: 'deterministic',
      mttr: 5,
      technicians: 1,
      durationHours: 100,
      ...overrides,
    });
    // PM every 20 h of running, 2 h each: PM starts at 20, 42, 64, 86.
    const pm = solo({ strategy: 'PM', mtbf: 1e9, pmInterval: 20, pmDuration: 2 });
    check(pm.pmJobs === 4, `4 PM jobs in 100 h (got ${pm.pmJobs})`);
    check(near(pm.machines[0].timeIn.pm, 8, 1e-9), `8 h spent in PM (got ${fmt(pm.machines[0].timeIn.pm, 3)})`);
    check(near(pm.lineAvailability, 0.92, 1e-9), `availability 92% (got ${fmt(pm.lineAvailability * 100, 3)}%)`);

    // Lifetime exactly 30 h. PM at 20 h resets the clock, so it never fails.
    const protectedRun = solo({ strategy: 'PM', mtbf: 30, pmInterval: 20, pmDuration: 1 });
    const unprotected = solo({ strategy: 'RTF', mtbf: 30, pmInterval: 20, pmDuration: 1 });
    check(protectedRun.failures === 0, `PM every 20 h prevents the 30 h wear-out failure (${protectedRun.failures} failures)`);
    check(unprotected.failures === 3, `run-to-failure breaks at 30, 65, 100→ 3 failures by t=100 (got ${unprotected.failures})`);
    check(unprotected.pmJobs === 0, 'run-to-failure never schedules PM');

    // A machine that breaks before its PM is due does not also get a PM.
    const early = solo({ strategy: 'PM', mtbf: 15, pmInterval: 20, pmDuration: 1 });
    check(early.pmJobs === 0 && early.failures > 0, `lifetime 15 < PM interval 20 → failures only (${early.failures} failures, ${early.pmJobs} PMs)`);
  });

  // -------------------------------------------------------------------
  // 9. Cost calculations
  // -------------------------------------------------------------------
  test('9. Cost model adds up', (check) => {
    const costs = sim.computeCosts(
      { lineDowntimeHours: 10, failures: 3, pmJobs: 7, technicians: 2, durationHours: 100 },
      { downtimePerHour: 3000, correctiveRepair: 1500, preventiveMaintenance: 250, technicianWage: 40 }
    );
    check(costs.downtime === 30000, `downtime 10 h × $3,000 = $${costs.downtime}`);
    check(costs.corrective === 4500, `corrective 3 × $1,500 = $${costs.corrective}`);
    check(costs.preventive === 1750, `preventive 7 × $250 = $${costs.preventive}`);
    check(costs.labor === 8000, `labor 2 techs × $40 × 100 h = $${costs.labor}`);
    check(costs.total === 44250, `total $${costs.total} = $44,250`);

    const run = sim.runSimulation({ strategy: 'PM', seed: 9 });
    const c = run.costs;
    check(near(c.total, c.downtime + c.corrective + c.preventive + c.labor, 1e-6), 'simulation total equals the sum of its parts');
    check(near(c.downtime, run.lineDowntimeHours * 3000, 1e-6), 'downtime cost uses lost-output hours');
    check(c.corrective === run.failures * 1500 && c.preventive === run.pmJobs * 250, 'event costs match event counts');
    check(near(run.lineDowntimeHours * run.lineRate, run.lostProduction, 1e-6), 'lost-output hours × rate = lost units');
  });

  // -------------------------------------------------------------------
  // 10. Monte Carlo confidence intervals
  // -------------------------------------------------------------------
  test('10. Monte Carlo 95% confidence intervals', (check) => {
    const ci = stats.confidenceInterval95([2, 4, 4, 4, 5, 5, 7, 9]);
    // mean 5, sample sd = √(32/7) = 2.138, t(7) = 2.365
    check(near(ci.mean, 5, 1e-12), `mean of sample = ${ci.mean}`);
    check(near(ci.sd, Math.sqrt(32 / 7), 1e-12), `sample sd = ${fmt(ci.sd)} (divides by n − 1)`);
    check(near(ci.halfWidth, (2.365 * Math.sqrt(32 / 7)) / Math.sqrt(8), 1e-12), `half-width = t × s / √n = ${fmt(ci.halfWidth)}`);
    check(stats.tCritical95(1) === 12.706 && stats.tCritical95(30) === 2.042 && near(stats.tCritical95(1e9), 1.96, 1e-3),
      't critical values: df 1 → 12.706, df 30 → 2.042, large df → 1.96');
    check(near(stats.tCritical95(99), 1.984, 0.002), `t(99) interpolated = ${fmt(stats.tCritical95(99), 3)} (table: 1.984)`);

    // Coverage: about 95% of intervals should contain the true mean.
    const stream = random.createStream(10, 'coverage');
    const trials = 4000;
    let covered = 0;
    for (let k = 0; k < trials; k++) {
      const sample = [];
      for (let i = 0; i < 10; i++) sample.push(50 + 8 * stream.normal());
      const c = stats.confidenceInterval95(sample);
      if (c.low <= 50 && 50 <= c.high) covered++;
    }
    const coverage = covered / trials;
    check(near(coverage, 0.95, 0.012), `coverage of 4,000 intervals (n = 10) = ${fmt(coverage * 100, 1)}% ≈ 95%`);

    // Replications of the single-machine model bracket the theoretical value.
    const values = [];
    for (let k = 0; k < 40; k++) {
      const r = sim.runSimulation({
        machines: [{ name: 'Solo', speedFactor: 1, mtbfFactor: 1 }],
        mtbf: 50, mttr: 5, failureModel: 'exponential', technicians: 1,
        durationHours: 5000, seed: sim.replicationSeed(10, k),
      });
      values.push(r.lineAvailability);
    }
    const repCi = stats.confidenceInterval95(values);
    const theory = 50 / 55;
    check(repCi.low <= theory && theory <= repCi.high,
      `40 replications: ${fmt(repCi.mean)} ± ${fmt(repCi.halfWidth)} contains theory ${fmt(theory)}`);

    // Paired comparison flags a real difference.
    const pairs = [];
    for (let k = 0; k < 20; k++) pairs.push(sim.compareStrategies({ seed: sim.replicationSeed(10, k) }));
    const summary = stats.summarizePairs(pairs);
    check(summary.cost.significant && summary.cost.difference.mean < 0,
      `wear-out defaults: PM − RTF cost = ${fmt(summary.cost.difference.mean, 0)} ± ${fmt(summary.cost.difference.halfWidth, 0)} (significant saving)`);
  });

  // -------------------------------------------------------------------
  // Report
  // -------------------------------------------------------------------
  const passed = results.filter((r) => r.passed).length;
  const lines = [];
  for (const r of results) {
    lines.push(`${r.passed ? 'PASS' : 'FAIL'}  ${r.name}  (${r.ms} ms)`);
    r.checks.forEach((c, i) => {
      const failedHere = !r.passed && i === r.checks.length - 1;
      lines.push(`      ${failedHere ? '✗' : '✓'} ${c}`);
    });
    if (!r.passed && !r.checks.includes(r.error)) lines.push(`      ✗ error: ${r.error}`);
  }
  lines.push('');
  lines.push(`${passed} of ${results.length} test groups passed`);
  const report = lines.join('\n');

  if (isNode) {
    console.log(report);
    process.exitCode = passed === results.length ? 0 : 1;
  } else {
    console.log(report);
    root.CMS_TEST_RESULTS = { results, passed, total: results.length, report };
    const out = root.document && root.document.getElementById('report');
    if (out) {
      out.textContent = report;
      root.document.getElementById('summary').textContent = `${passed} of ${results.length} test groups passed`;
      root.document.body.classList.add(passed === results.length ? 'all-pass' : 'has-fail');
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
