/*
 * machine.js — one machine (conveyor station) on the line.
 *
 * Condition states (what is physically true about the machine):
 *   UP              — able to run. Whether it actually produces depends on
 *                     material: it can be producing, starved or blocked.
 *   WAITING_REPAIR  — broken, waiting for a free technician
 *   IN_REPAIR       — broken, technician working on it
 *   IN_PM           — stopped for scheduled preventive maintenance
 *
 * Display states (what the dashboard shows) add the material view:
 *   producing, starved, blocked, waitingRepair, repair, pm
 */
(function (root) {
  'use strict';
  const CMS = (root.CMS = root.CMS || {});

  const MachineState = Object.freeze({
    UP: 'up',
    WAITING_REPAIR: 'waitingRepair',
    IN_REPAIR: 'repair',
    IN_PM: 'pm',
  });

  const DisplayState = Object.freeze({
    PRODUCING: 'producing',
    STARVED: 'starved',
    BLOCKED: 'blocked',
    WAITING_REPAIR: 'waitingRepair',
    REPAIR: 'repair',
    PM: 'pm',
  });

  const DISPLAY_STATES = Object.values(DisplayState);

  class Machine {
    /**
     * @param {number} index      position on the line (0 = first)
     * @param {object} spec       { name, speedFactor, mtbfFactor }
     * @param {object} model      { lifetime, repair, lifeStream, repairStream, maxRate }
     */
    constructor(index, spec, model) {
      this.index = index;
      this.name = spec.name;
      this.speedFactor = spec.speedFactor;
      this.mtbfFactor = spec.mtbfFactor;
      this.maxRate = model.maxRate; // units per hour when running flat out
      this.lifetimeDistribution = model.lifetime;
      this.repairDistribution = model.repair;
      this.lifeStream = model.lifeStream;
      this.repairStream = model.repairStream;

      this.state = MachineState.UP;
      this.displayState = DisplayState.PRODUCING;
      // Incremented whenever the machine is renewed or taken for PM, so
      // failure / PM-due events scheduled for an older "life" are ignored.
      this.lifeVersion = 0;
      this.pmRequested = false;
      this.renewedAt = 0;

      this.timeIn = {};
      for (const s of DISPLAY_STATES) this.timeIn[s] = 0;
      this.output = 0;
      this.failures = 0;
      this.pmCount = 0;
    }

    isUp() {
      return this.state === MachineState.UP;
    }

    /** Add dt hours to the bucket for the current display state. */
    accumulate(dt, rate) {
      this.timeIn[this.displayState] += dt;
      this.output += rate * dt;
    }

    downtimeHours() {
      return this.timeIn.waitingRepair + this.timeIn.repair + this.timeIn.pm;
    }
  }

  CMS.machine = { Machine, MachineState, DisplayState, DISPLAY_STATES };
})(typeof window !== 'undefined' ? window : globalThis);
