/*
 * sim.js — discrete-event simulation of a conveyor line in series.
 *
 * MODEL IN ONE PARAGRAPH
 * Five machines feed each other in a line, with a small buffer (accumulation
 * conveyor) between each pair. Material is modelled as a continuous flow
 * (a "fluid" model): between events every machine runs at a constant rate,
 * so buffer levels change in straight lines and we can calculate exactly when
 * a buffer will run empty or fill up. Those moments become events too.
 * Machines break down after a random lifetime, wait for a technician, get
 * repaired, and start a fresh lifetime. Under the preventive-maintenance
 * strategy, a machine also asks for a technician every X operating hours;
 * the PM job renews the machine before it wears out.
 *
 * EVENTS
 *   FAILURE      machine's lifetime is used up
 *   PM_DUE       machine has run X hours since its last renewal
 *   REPAIR_DONE  corrective repair finished, technician freed
 *   PM_DONE      preventive job finished, technician freed
 *   BUFFER       a buffer just became empty or full (flow rates change)
 *   END          simulation horizon reached
 *
 * The engine has no knowledge of the page. ui.js calls it; tests call it.
 */
(function (root) {
  'use strict';
  const CMS = (root.CMS = root.CMS || {});
  const { createStream, makeDistribution, deterministic, hashSeed } = CMS.random;
  const { EventQueue } = CMS;
  const { Machine, MachineState, DisplayState } = CMS.machine;

  const EventType = Object.freeze({
    FAILURE: 'FAILURE',
    PM_DUE: 'PM_DUE',
    REPAIR_DONE: 'REPAIR_DONE',
    PM_DONE: 'PM_DONE',
    BUFFER: 'BUFFER',
    END: 'END',
  });

  // At the same instant: finish jobs first (frees technicians), then
  // failures, then PM requests, then buffer changes. END goes last.
  const PRIORITY = { REPAIR_DONE: 0, PM_DONE: 0, FAILURE: 1, PM_DUE: 2, BUFFER: 3, END: 9 };

  const Strategy = Object.freeze({ RUN_TO_FAILURE: 'RTF', PREVENTIVE: 'PM' });

  /** The five stations of a parcel sortation line. */
  const DEFAULT_MACHINES = [
    { name: 'Induction', speedFactor: 1.15, mtbfFactor: 1.0 },
    { name: 'Merge', speedFactor: 1.1, mtbfFactor: 1.2 },
    { name: 'Sorter', speedFactor: 1.0, mtbfFactor: 0.7 },
    { name: 'Scan & Label', speedFactor: 1.1, mtbfFactor: 1.0 },
    { name: 'Outbound', speedFactor: 1.15, mtbfFactor: 0.9 },
  ];

  const DEFAULT_CONFIG = {
    strategy: Strategy.RUN_TO_FAILURE,
    durationHours: 2000, // about 12 weeks of 24/7 operation
    productionRate: 120, // line design rate, units per hour
    bufferCapacity: 60, // units of accumulation between machines
    initialBufferFraction: 0.5, // buffers start half full
    mtbf: 80, // base mean time between failures, hours of operation
    mttr: 6, // mean time to repair, hours (hands-on time)
    failureModel: 'weibull', // 'exponential' | 'weibull' | 'deterministic'
    weibullShape: 2.5, // β > 1 means the machine wears out
    repairModel: 'exponential', // 'exponential' | 'deterministic'
    pmInterval: 50, // hours of operation between PM jobs
    pmDuration: 1, // hours per PM job
    technicians: 2,
    seed: 2026,
    machines: DEFAULT_MACHINES,
    costs: {
      downtimePerHour: 3000, // value of one hour of lost line output
      correctiveRepair: 1500, // parts + expedite cost per breakdown
      preventiveMaintenance: 250, // parts + supplies per PM job
      technicianWage: 40, // per technician per hour on shift
    },
    recordTrace: false,
    maxEvents: 5_000_000,
  };

  function normalizeConfig(user = {}) {
    const config = { ...DEFAULT_CONFIG, ...user };
    config.costs = { ...DEFAULT_CONFIG.costs, ...(user.costs || {}) };
    config.machines = (user.machines || DEFAULT_CONFIG.machines).map((m) => ({ ...m }));
    const positive = ['durationHours', 'productionRate', 'mtbf', 'pmInterval'];
    for (const key of positive) {
      if (!(config[key] > 0)) throw new Error(`${key} must be greater than 0`);
    }
    if (!(config.mttr >= 0)) throw new Error('mttr must be 0 or more');
    if (!(config.pmDuration >= 0)) throw new Error('pmDuration must be 0 or more');
    if (!(config.bufferCapacity >= 0)) throw new Error('bufferCapacity must be 0 or more');
    if (!(config.technicians >= 1) || !Number.isInteger(config.technicians)) {
      throw new Error('technicians must be a whole number of at least 1');
    }
    if (config.machines.length < 1) throw new Error('At least one machine is required');
    return config;
  }

  class ConveyorSimulation {
    constructor(userConfig) {
      const config = (this.config = normalizeConfig(userConfig));
      this.now = 0;
      this.events = new EventQueue();

      this.machines = config.machines.map((spec, i) => {
        const lifeMean = config.mtbf * spec.mtbfFactor;
        return new Machine(i, spec, {
          lifetime: makeDistribution({
            type: config.failureModel,
            mean: lifeMean,
            shape: config.weibullShape,
          }),
          repair: makeDistribution({ type: config.repairModel, mean: config.mttr }),
          lifeStream: createStream(config.seed, `life-${i}`),
          repairStream: createStream(config.seed, `repair-${i}`),
          maxRate: config.productionRate * spec.speedFactor,
        });
      });

      const n = this.machines.length;
      this.lineRate = Math.min(...this.machines.map((m) => m.maxRate));
      this.bufferCapacity = config.bufferCapacity;
      this.buffers = new Array(Math.max(0, n - 1)).fill(
        config.bufferCapacity * config.initialBufferFraction
      );
      this.rates = new Array(n).fill(0);
      this.flowVersion = 0;
      this.levelTolerance = 1e-9 * Math.max(1, config.bufferCapacity);
      this.rateTolerance = 1e-9 * Math.max(1, this.lineRate);

      // Technician crew
      this.pmDistribution = deterministic(config.pmDuration);
      this.freeTechnicians = config.technicians;
      this.jobQueue = []; // jobs waiting for a technician
      this.nextJobId = 0;

      this.stats = {
        output: 0,
        technicianBusyArea: 0, // integral of busy technicians over time
        queueArea: 0, // integral of jobs waiting over time
        maxQueue: 0,
        correctiveJobsStarted: 0,
        pmJobsStarted: 0,
        jobsThatWaited: 0,
        correctiveWaitTotal: 0,
        pmWaitTotal: 0,
        eventsProcessed: 0,
        staleEvents: 0,
      };
      this.trace = config.recordTrace ? [] : null;
    }

    // ----------------------------------------------------------------
    // Main loop
    // ----------------------------------------------------------------
    run() {
      const { durationHours, maxEvents } = this.config;
      for (const machine of this.machines) this.renewMachine(machine);
      this.schedule({ time: durationHours, type: EventType.END });
      this.updateFlows();
      this.recordSnapshot();

      while (!this.events.isEmpty()) {
        const event = this.events.pop();
        this.advanceTo(Math.min(event.time, durationHours));
        if (event.type === EventType.END || event.time > durationHours) break;
        this.stats.eventsProcessed++;
        if (this.stats.eventsProcessed > maxEvents) {
          throw new Error('Event limit exceeded — check the settings for a runaway model');
        }
        if (this.handle(event)) {
          this.updateFlows();
          this.recordSnapshot();
        } else {
          this.stats.staleEvents++;
        }
      }
      this.recordSnapshot();
      return this.buildResults();
    }

    schedule(event) {
      event.priority = PRIORITY[event.type];
      return this.events.push(event);
    }

    /** Move the clock forward, integrating flows and time statistics. */
    advanceTo(time) {
      const dt = time - this.now;
      if (dt > 0) {
        const n = this.machines.length;
        const cap = this.bufferCapacity;
        for (let i = 0; i < n - 1; i++) {
          let level = this.buffers[i] + (this.rates[i] - this.rates[i + 1]) * dt;
          if (level < this.levelTolerance) level = 0;
          if (level > cap - this.levelTolerance) level = cap;
          this.buffers[i] = level;
        }
        for (let i = 0; i < n; i++) this.machines[i].accumulate(dt, this.rates[i]);
        this.stats.output += this.rates[n - 1] * dt;
        const busy = this.config.technicians - this.freeTechnicians;
        this.stats.technicianBusyArea += busy * dt;
        this.stats.queueArea += this.jobQueue.length * dt;
      }
      this.now = time;
    }

    /** Apply one event. Returns false if the event was stale (ignored). */
    handle(event) {
      switch (event.type) {
        case EventType.FAILURE: {
          const machine = this.machines[event.machine];
          if (event.version !== machine.lifeVersion || !machine.isUp()) return false;
          machine.failures++;
          if (machine.pmRequested) this.cancelPmRequest(machine);
          machine.state = MachineState.WAITING_REPAIR;
          this.requestTechnician(machine, 'corrective');
          return true;
        }
        case EventType.PM_DUE: {
          const machine = this.machines[event.machine];
          if (event.version !== machine.lifeVersion || !machine.isUp()) return false;
          machine.pmRequested = true;
          this.requestTechnician(machine, 'pm');
          return true;
        }
        case EventType.REPAIR_DONE:
        case EventType.PM_DONE:
          this.finishJob(event.job);
          return true;
        case EventType.BUFFER:
          return event.version === this.flowVersion;
        default:
          throw new Error(`Unknown event type ${event.type}`);
      }
    }

    // ----------------------------------------------------------------
    // Reliability and maintenance
    // ----------------------------------------------------------------

    /**
     * Machine is as good as new (after a repair, a PM, or at time 0).
     * Draw a fresh lifetime and, under PM, schedule the next PM request.
     */
    renewMachine(machine) {
      machine.state = MachineState.UP;
      machine.lifeVersion++;
      machine.pmRequested = false;
      machine.renewedAt = this.now;
      const lifetime = machine.lifetimeDistribution.sample(machine.lifeStream);
      this.schedule({
        time: this.now + lifetime,
        type: EventType.FAILURE,
        machine: machine.index,
        version: machine.lifeVersion,
      });
      if (this.config.strategy === Strategy.PREVENTIVE) {
        this.schedule({
          time: this.now + this.config.pmInterval,
          type: EventType.PM_DUE,
          machine: machine.index,
          version: machine.lifeVersion,
        });
      }
    }

    requestTechnician(machine, kind) {
      const job = { id: this.nextJobId++, machine, kind, requestedAt: this.now };
      if (this.freeTechnicians > 0) {
        this.startJob(job);
      } else {
        this.jobQueue.push(job);
        this.stats.maxQueue = Math.max(this.stats.maxQueue, this.jobQueue.length);
      }
    }

    /** A machine broke while its PM request was still waiting: drop the request. */
    cancelPmRequest(machine) {
      const index = this.jobQueue.findIndex((j) => j.machine === machine && j.kind === 'pm');
      if (index >= 0) this.jobQueue.splice(index, 1);
      machine.pmRequested = false;
    }

    /** Breakdowns jump ahead of PM jobs; within a type, first come first served. */
    takeNextJob() {
      let index = this.jobQueue.findIndex((j) => j.kind === 'corrective');
      if (index < 0) index = 0;
      return this.jobQueue.splice(index, 1)[0];
    }

    startJob(job) {
      this.freeTechnicians--;
      const machine = job.machine;
      const wait = this.now - job.requestedAt;
      if (wait > 0) this.stats.jobsThatWaited++;
      let duration;
      if (job.kind === 'corrective') {
        this.stats.correctiveJobsStarted++;
        this.stats.correctiveWaitTotal += wait;
        machine.state = MachineState.IN_REPAIR;
        duration = machine.repairDistribution.sample(machine.repairStream);
      } else {
        this.stats.pmJobsStarted++;
        this.stats.pmWaitTotal += wait;
        machine.state = MachineState.IN_PM;
        machine.lifeVersion++; // the running lifetime is cancelled by the PM
        machine.pmRequested = false;
        machine.pmCount++;
        duration = this.pmDistribution.sample();
      }
      this.schedule({
        time: this.now + duration,
        type: job.kind === 'corrective' ? EventType.REPAIR_DONE : EventType.PM_DONE,
        job,
      });
    }

    finishJob(job) {
      this.freeTechnicians++;
      this.renewMachine(job.machine);
      while (this.freeTechnicians > 0 && this.jobQueue.length > 0) {
        this.startJob(this.takeNextJob());
      }
    }

    // ----------------------------------------------------------------
    // Material flow
    // ----------------------------------------------------------------

    /**
     * Work out how fast each machine can actually run right now.
     *  - A machine that is down runs at 0.
     *  - A machine whose input buffer is empty can only run as fast as the
     *    machine feeding it (starved).
     *  - A machine whose output buffer is full can only run as fast as the
     *    machine it feeds (blocked).
     * Rates only ever go down in this loop, so it always settles.
     * Then schedule a BUFFER event for the next buffer to hit empty or full.
     */
    updateFlows() {
      const n = this.machines.length;
      const rates = this.rates;
      const empty = (i) => this.buffers[i] <= this.levelTolerance;
      const full = (i) => this.buffers[i] >= this.bufferCapacity - this.levelTolerance;

      for (let i = 0; i < n; i++) {
        rates[i] = this.machines[i].isUp() ? this.machines[i].maxRate : 0;
      }
      // Supply-only pass: tells us which machines are starved (for labels).
      const supply = rates.slice();
      for (let i = 1; i < n; i++) if (empty(i - 1)) supply[i] = Math.min(supply[i], supply[i - 1]);

      let changed = true;
      for (let pass = 0; changed && pass < 4 * n + 4; pass++) {
        changed = false;
        for (let i = 1; i < n; i++) {
          if (empty(i - 1) && rates[i] > rates[i - 1]) {
            rates[i] = rates[i - 1];
            changed = true;
          }
        }
        for (let i = n - 2; i >= 0; i--) {
          if (full(i) && rates[i] > rates[i + 1]) {
            rates[i] = rates[i + 1];
            changed = true;
          }
        }
      }

      for (let i = 0; i < n; i++) {
        const machine = this.machines[i];
        if (!machine.isUp()) machine.displayState = machine.state;
        else if (rates[i] > this.rateTolerance) machine.displayState = DisplayState.PRODUCING;
        else if (supply[i] <= this.rateTolerance) machine.displayState = DisplayState.STARVED;
        else machine.displayState = DisplayState.BLOCKED;
      }

      this.flowVersion++;
      let soonest = Infinity;
      for (let i = 0; i < n - 1; i++) {
        const netRate = rates[i] - rates[i + 1];
        let t = Infinity;
        if (netRate > this.rateTolerance) t = (this.bufferCapacity - this.buffers[i]) / netRate;
        else if (netRate < -this.rateTolerance) t = this.buffers[i] / -netRate;
        if (t < soonest) soonest = t;
      }
      if (soonest < Infinity) {
        this.schedule({
          time: this.now + Math.max(soonest, 0),
          type: EventType.BUFFER,
          version: this.flowVersion,
        });
      }
    }

    // ----------------------------------------------------------------
    // Output
    // ----------------------------------------------------------------
    recordSnapshot() {
      if (!this.trace) return;
      const last = this.trace[this.trace.length - 1];
      const snap = {
        t: this.now,
        states: this.machines.map((m) => m.displayState),
        buffers: this.buffers.slice(),
        output: this.stats.output,
        queue: this.jobQueue.length,
        busy: this.config.technicians - this.freeTechnicians,
      };
      if (last && last.t === snap.t) this.trace[this.trace.length - 1] = snap;
      else this.trace.push(snap);
    }

    buildResults() {
      const config = this.config;
      const T = config.durationHours;
      const stats = this.stats;
      const maxOutput = this.lineRate * T;
      const output = stats.output;
      const lostProduction = Math.max(0, maxOutput - output);
      const lineDowntimeHours = lostProduction / this.lineRate;

      const machines = this.machines.map((m) => ({
        name: m.name,
        timeIn: { ...m.timeIn },
        downtimeHours: m.downtimeHours(),
        availability: 1 - m.downtimeHours() / T,
        utilization: m.timeIn.producing / T,
        output: m.output,
        failures: m.failures,
        pmCount: m.pmCount,
        mtbf: m.lifetimeDistribution.mean,
        speed: m.maxRate,
      }));

      let bottleneck = 0;
      machines.forEach((m, i) => {
        if (m.downtimeHours > machines[bottleneck].downtimeHours) bottleneck = i;
      });

      const failures = machines.reduce((s, m) => s + m.failures, 0);
      const pmJobs = machines.reduce((s, m) => s + m.pmCount, 0);
      const repairHours = machines.reduce((s, m) => s + m.timeIn.repair, 0);
      const pmHours = machines.reduce((s, m) => s + m.timeIn.pm, 0);
      const waitingHours = machines.reduce((s, m) => s + m.timeIn.waitingRepair, 0);
      const jobsStarted = stats.correctiveJobsStarted + stats.pmJobsStarted;

      const technicians = {
        count: config.technicians,
        utilization: stats.technicianBusyArea / (config.technicians * T),
        busyHours: stats.technicianBusyArea,
        jobsStarted,
        jobsThatWaited: stats.jobsThatWaited,
        avgRepairWait: stats.correctiveJobsStarted
          ? stats.correctiveWaitTotal / stats.correctiveJobsStarted
          : 0,
        avgPmWait: stats.pmJobsStarted ? stats.pmWaitTotal / stats.pmJobsStarted : 0,
        avgQueueLength: stats.queueArea / T,
        maxQueue: stats.maxQueue,
        stillWaitingAtEnd: this.jobQueue.length,
        repairHours,
        pmHours,
      };

      const costs = computeCosts(
        {
          lineDowntimeHours,
          failures,
          pmJobs,
          technicians: config.technicians,
          durationHours: T,
        },
        config.costs
      );

      return {
        strategy: config.strategy,
        seed: config.seed,
        durationHours: T,
        lineRate: this.lineRate,
        throughput: output,
        maxThroughput: maxOutput,
        lostProduction,
        lineAvailability: output / maxOutput,
        lineDowntimeHours,
        machineDowntimeHours: waitingHours + repairHours + pmHours,
        downtimeBreakdown: { waitingForTechnician: waitingHours, repair: repairHours, pm: pmHours },
        failures,
        pmJobs,
        machines,
        bottleneck,
        technicians,
        costs,
        costPerUnit: output > 0 ? costs.total / output : Infinity,
        eventsProcessed: stats.eventsProcessed,
        staleEvents: stats.staleEvents,
        trace: this.trace,
      };
    }
  }

  /**
   * Cost model (all assumptions are shown on the dashboard):
   *   downtime  = equivalent hours of lost line output × $/hour
   *   corrective = number of breakdowns × $ per breakdown
   *   preventive = number of PM jobs × $ per PM
   *   labor     = crew size × wage × hours simulated (crew is on shift
   *               whether busy or idle)
   */
  function computeCosts(inputs, costRates) {
    const downtime = inputs.lineDowntimeHours * costRates.downtimePerHour;
    const corrective = inputs.failures * costRates.correctiveRepair;
    const preventive = inputs.pmJobs * costRates.preventiveMaintenance;
    const labor = inputs.technicians * costRates.technicianWage * inputs.durationHours;
    return { downtime, corrective, preventive, labor, total: downtime + corrective + preventive + labor };
  }

  /** Run one simulation and return its results. */
  function runSimulation(config) {
    return new ConveyorSimulation(config).run();
  }

  /** Seed for replication k: replication 0 uses the base seed itself. */
  function replicationSeed(baseSeed, k) {
    return k === 0 ? baseSeed : hashSeed(baseSeed, 'replication', k);
  }

  /**
   * Run both strategies with the same seed (common random numbers), so the
   * comparison is about the strategy, not about luck.
   */
  function compareStrategies(config) {
    return {
      rtf: runSimulation({ ...config, strategy: Strategy.RUN_TO_FAILURE }),
      pm: runSimulation({ ...config, strategy: Strategy.PREVENTIVE }),
    };
  }

  CMS.sim = {
    ConveyorSimulation,
    EventType,
    Strategy,
    DEFAULT_CONFIG,
    DEFAULT_MACHINES,
    normalizeConfig,
    computeCosts,
    runSimulation,
    replicationSeed,
    compareStrategies,
  };
})(typeof window !== 'undefined' ? window : globalThis);
