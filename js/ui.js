/*
 * ui.js — dashboard wiring. Reads settings, calls the simulation engine,
 * and draws results. All modelling lives in sim.js; this file only presents.
 */
(function (root) {
  'use strict';
  const { sim, stats, charts } = root.CMS;
  const { esc, bars, lineChart } = charts;
  const $ = (selector) => document.querySelector(selector);

  // ------------------------------------------------------------------
  // Vocabulary
  // ------------------------------------------------------------------
  const STATES = {
    producing: { label: 'Working', color: '#3fb950' },
    starved: { label: 'Waiting for packages', color: '#e3b341' },
    blocked: { label: 'Belt ahead is full', color: '#a9832f' },
    waitingRepair: { label: 'Broken, waiting for tech', color: '#9e3a36' },
    repair: { label: 'Being repaired', color: '#f85149' },
    pm: { label: 'Scheduled service', color: '#4c8dff' },
  };
  const STRATEGIES = {
    RTF: { name: 'Fix when broken', short: 'Fix when broken', color: '#c2cad5', key: 'rtf' },
    PM: { name: 'Scheduled service', short: 'Scheduled', color: '#4cc9f0', key: 'pm' },
  };
  const COST_PARTS = [
    { key: 'downtime', label: 'Lost packages', color: '#f0605a' },
    { key: 'corrective', label: 'Breakdown repairs', color: '#f0883e' },
    { key: 'preventive', label: 'Scheduled services', color: '#4c8dff' },
    { key: 'labor', label: 'Technician pay', color: '#6e7887' },
  ];

  const CONTROL_GROUPS = [
    {
      title: 'The basics',
      fields: [
        { key: 'failureModel', type: 'select', label: 'How machines break', options: [['weibull', 'Parts wear out (Weibull)'], ['exponential', 'Pure bad luck (exponential)']], help: 'Wear out: old parts fail more often. Bad luck: age makes no difference.' },
        { key: 'mtbf', label: 'Hours between breakdowns', min: 20, max: 300, step: 5, fmt: (v) => `${v} h`, help: 'On average (MTBF). The Sorter breaks a bit more often than the rest.' },
        { key: 'mttr', label: 'Hours to fix', min: 0.5, max: 24, step: 0.5, fmt: (v) => `${v} h`, help: 'Once a technician gets there (MTTR).' },
        { key: 'pmInterval', label: 'Service every', min: 10, max: 200, step: 5, fmt: (v) => `${v} h`, help: 'Hours of running between scheduled services.' },
        { key: 'technicians', label: 'Repair technicians', min: 1, max: 6, step: 1, fmt: (v) => String(v), help: 'If they are all busy, broken machines wait.' },
      ],
    },
    {
      title: 'Machines and line',
      advanced: true,
      fields: [
        { key: 'weibullShape', label: 'How fast parts wear out (β)', min: 1, max: 4, step: 0.1, fmt: (v) => v.toFixed(1), help: '1 = no wear-out. Higher = old parts fail much more.', enabled: (c) => c.failureModel === 'weibull' },
        { key: 'pmDuration', label: 'A service takes', min: 0.25, max: 8, step: 0.25, fmt: (v) => `${v} h`, help: 'The machine is stopped while it is serviced.' },
        { key: 'productionRate', label: 'Line speed', min: 40, max: 300, step: 10, fmt: (v) => `${v} /h`, help: 'Packages per hour, set by the Sorter.' },
        { key: 'bufferCapacity', label: 'Belt space between machines', min: 0, max: 300, step: 10, fmt: (v) => `${v}`, help: 'Packages that can wait between two machines.' },
        { key: 'durationHours', type: 'select', number: true, label: 'How long to simulate', options: [[168, '1 week'], [720, '30 days'], [2000, '12 weeks'], [4380, '6 months'], [8760, '1 year']] },
      ],
    },
  ];
  const COST_FIELDS = [
    { key: 'downtimePerHour', label: 'Line down, per hour' },
    { key: 'correctiveRepair', label: 'Each breakdown' },
    { key: 'preventiveMaintenance', label: 'Each service' },
    { key: 'technicianWage', label: 'Technician pay / h' },
  ];
  const CONFIG_KEYS = ['failureModel', 'weibullShape', 'mtbf', 'mttr', 'pmInterval', 'pmDuration', 'productionRate', 'bufferCapacity', 'technicians', 'durationHours', 'seed'];
  const STORAGE_KEY = 'cms-settings-v1';

  // ------------------------------------------------------------------
  // Formatting
  // ------------------------------------------------------------------
  const intFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const num = (v) => intFmt.format(Math.round(v));
  const pct = (v, d = 1) => `${(v * 100).toFixed(d)}%`;
  const hours = (v) => `${v < 10 ? v.toFixed(1) : num(v)} h`;
  function money(v) {
    const sign = v < 0 ? '−' : '';
    const a = Math.abs(v);
    if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(a >= 1e7 ? 1 : 2)}M`;
    if (a >= 1e4) return `${sign}$${(a / 1e3).toFixed(0)}K`;
    if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(1)}K`;
    return `${sign}$${a.toFixed(0)}`;
  }
  function compact(v) {
    const a = Math.abs(v);
    if (a >= 1e6) return `${(v / 1e6).toFixed(2)}M`;
    if (a >= 1e4) return `${(v / 1e3).toFixed(0)}K`;
    return num(v);
  }
  function durationText(h) {
    if (h === 8760) return 'one year';
    if (h === 4380) return 'six months';
    if (h % 168 === 0) return `${h / 168} week${h === 168 ? '' : 's'}`;
    if (h === 2000) return '12 weeks';
    if (h % 24 === 0) return `${h / 24} days`;
    return `${num(h)} hours`;
  }

  // ------------------------------------------------------------------
  // State
  // ------------------------------------------------------------------
  const defaults = sim.DEFAULT_CONFIG;
  const state = {
    config: Object.fromEntries(CONFIG_KEYS.map((k) => [k, defaults[k]])),
    costs: { ...defaults.costs },
    view: 'PM',
    result: null,
    t: 0,
    playing: false,
    speed: 48,
    reps: 50,
    busy: false,
  };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    if (saved && saved.config) {
      for (const k of CONFIG_KEYS) if (saved.config[k] != null) state.config[k] = saved.config[k];
      Object.assign(state.costs, saved.costs || {});
    }
  } catch (e) { /* storage unavailable: use defaults */ }

  function saveSettings() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ config: state.config, costs: state.costs })); } catch (e) { /* ignore */ }
  }
  const fullConfig = (extra = {}) => ({ ...state.config, costs: { ...state.costs }, ...extra });

  // ------------------------------------------------------------------
  // Controls
  // ------------------------------------------------------------------
  function renderControls() {
    const renderGroup = (group) => {
      const fields = group.fields.map((f) => {
        const value = state.config[f.key];
        if (f.type === 'select') {
          const opts = f.options.map(([v, l]) => `<option value="${v}" ${String(v) === String(value) ? 'selected' : ''}>${esc(l)}</option>`).join('');
          return `<div class="field" data-field="${f.key}"><div class="field-top"><label for="f-${f.key}">${esc(f.label)}</label></div><select id="f-${f.key}" data-key="${f.key}">${opts}</select>${f.help ? `<small>${esc(f.help)}</small>` : ''}</div>`;
        }
        return `<div class="field" data-field="${f.key}"><div class="field-top"><label for="f-${f.key}">${esc(f.label)}</label><output id="o-${f.key}">${esc(f.fmt(value))}</output></div><input type="range" id="f-${f.key}" data-key="${f.key}" min="${f.min}" max="${f.max}" step="${f.step}" value="${value}"><small>${esc(f.help)}</small></div>`;
      }).join('');
      return `<section class="group"><h2>${esc(group.title)}</h2>${fields}</section>`;
    };
    const basics = CONTROL_GROUPS.filter((g) => !g.advanced).map(renderGroup).join('');
    const advanced = CONTROL_GROUPS.filter((g) => g.advanced).map(renderGroup).join('');

    const costs = COST_FIELDS.map((f) => `<div><label for="c-${f.key}">${esc(f.label)}</label><div class="money"><input type="number" id="c-${f.key}" data-cost="${f.key}" min="0" step="10" value="${state.costs[f.key]}"></div></div>`).join('');

    $('#controls').innerHTML = `<p class="ctl-intro">Change anything and both plans rerun instantly.</p>${basics}
      <details class="more"${state.moreOpen ? ' open' : ''}><summary>More settings</summary>${advanced}
      <section class="group"><h2>Costs</h2><div class="cost-grid">${costs}</div></section>
      <section class="group"><h2>Random seed</h2>
        <div class="seed-row"><input type="number" id="f-seed" aria-label="Random seed" value="${state.config.seed}" step="1">
        <button type="button" class="btn" id="new-seed">New seed</button></div>
        <small class="field" style="display:block;color:var(--faint);font-size:12.5px">Same seed = same random breakdowns. Both plans always share it.</small>
      </section></details>
      <button type="button" class="btn full" id="reset">Reset to defaults</button>`;
    $('#controls details.more').addEventListener('toggle', (e) => { state.moreOpen = e.target.open; });

    $('#controls').addEventListener('input', onControlInput);
    $('#controls').addEventListener('change', onControlInput);
    $('#new-seed').addEventListener('click', () => {
      state.config.seed = Math.floor(Math.random() * 99999) + 1;
      $('#f-seed').value = state.config.seed;
      scheduleRun();
    });
    $('#reset').addEventListener('click', () => {
      state.config = Object.fromEntries(CONFIG_KEYS.map((k) => [k, defaults[k]]));
      state.costs = { ...defaults.costs };
      renderControls();
      scheduleRun();
    });
    syncEnabled();
  }

  function onControlInput(event) {
    const el = event.target;
    if (el.dataset.key) {
      const field = CONTROL_GROUPS.flatMap((g) => g.fields).find((f) => f.key === el.dataset.key);
      let value = el.value;
      if (field.type !== 'select' || field.number) value = Number(value);
      state.config[field.key] = value;
      const out = document.getElementById(`o-${field.key}`);
      if (out) out.textContent = field.fmt(value);
      syncEnabled();
      scheduleRun();
    } else if (el.dataset.cost) {
      const v = Number(el.value);
      if (Number.isFinite(v) && v >= 0) {
        state.costs[el.dataset.cost] = v;
        scheduleRun();
      }
    } else if (el.id === 'f-seed') {
      const v = Math.round(Number(el.value));
      if (Number.isFinite(v)) {
        state.config.seed = v;
        scheduleRun();
      }
    }
  }

  function syncEnabled() {
    for (const f of CONTROL_GROUPS.flatMap((g) => g.fields)) {
      if (!f.enabled) continue;
      const on = f.enabled(state.config);
      const wrap = document.querySelector(`[data-field="${f.key}"]`);
      wrap.classList.toggle('disabled', !on);
      wrap.querySelector('input,select').disabled = !on;
    }
  }

  // ------------------------------------------------------------------
  // Running
  // ------------------------------------------------------------------
  let runTimer = null;
  function scheduleRun() {
    clearTimeout(runTimer);
    runTimer = setTimeout(runMain, 90);
  }

  function runMain() {
    saveSettings();
    const keepFraction = state.result ? state.t / state.result.rtf.durationHours : 0;
    try {
      state.result = sim.compareStrategies(fullConfig({ recordTrace: true }));
    } catch (error) {
      $('#verdict-title').textContent = 'These settings could not be simulated';
      $('#verdict-sub').textContent = error.message;
      return;
    }
    state.t = Math.min(1, keepFraction) * state.result.rtf.durationHours;
    markExperimentsStale();
    renderVerdict();
    renderKpis();
    renderLine();
    renderComparison();
    renderCharts();
    renderAssumptions();
    drawTimelineBase();
    updatePlayback();
  }

  const current = () => state.result[STRATEGIES[state.view].key];

  // ------------------------------------------------------------------
  // Headline and KPI cards
  // ------------------------------------------------------------------
  function renderVerdict() {
    const { rtf, pm } = state.result;
    const c = state.config;
    const saving = rtf.costs.total - pm.costs.total;
    const span = durationText(c.durationHours);
    const title = saving >= 0
      ? `Servicing machines on a schedule saves ${money(saving)} over ${span}`
      : `Fixing machines only when they break is cheaper here, by ${money(-saving)}`;
    let why;
    const wearOut = c.failureModel === 'weibull' && c.weibullShape > 1.05;
    if (!wearOut) {
      why = 'Here breakdowns are pure bad luck, so servicing early does not prevent them. It only adds downtime.';
    } else if (saving >= 0) {
      why = 'Parts wear out like car tires, so replacing them early stops most breakdowns before they happen.';
    } else {
      why = `Parts do wear out, but servicing every ${c.pmInterval} h costs more than it saves. Try "How often should we service?" below.`;
    }
    $('#verdict-title').textContent = title;
    $('#verdict-sub').innerHTML =
      `With scheduled service the line runs <b>${pct(pm.lineAvailability, 0)}</b> of the time instead of <b>${pct(rtf.lineAvailability, 0)}</b>, and breakdowns go from <b>${rtf.failures}</b> to <b>${pm.failures}</b>. ${esc(why)} ` +
      `<span class="faint">This is one simulated run. "Was it luck?" below reruns it many times to check.</span>`;
  }

  function renderKpis() {
    const { rtf, pm } = state.result;
    const cards = [
      { label: 'Line running', hint: 'Share of the most it could ship', get: (r) => r.lineAvailability, fmt: (v) => pct(v), better: 'high', delta: (d) => `${d >= 0 ? '+' : '−'}${Math.abs(d * 100).toFixed(1)} points` },
      { label: 'Packages shipped', hint: 'Over the whole run', get: (r) => r.throughput, fmt: (v) => compact(v), better: 'high', delta: (d) => `${d >= 0 ? '+' : '−'}${compact(Math.abs(d))}` },
      { label: 'Packages lost', hint: 'Could have shipped, didn’t', get: (r) => r.lostProduction, fmt: (v) => compact(v), better: 'low', delta: (d) => `${d >= 0 ? '+' : '−'}${compact(Math.abs(d))}` },
      { label: 'Machine downtime', hint: 'Broken or being serviced', get: (r) => r.machineDowntimeHours, fmt: (v) => hours(v), better: 'low', delta: (d) => `${d >= 0 ? '+' : '−'}${num(Math.abs(d))} h` },
      { label: 'Total cost', hint: 'Lost packages + repairs + pay', get: (r) => r.costs.total, fmt: (v) => money(v), better: 'low', delta: (d) => `${d >= 0 ? '+' : '−'}${money(Math.abs(d))}` },
    ];
    $('#kpis').innerHTML = cards.map((card) => {
      const a = card.get(rtf);
      const b = card.get(pm);
      const pmWins = card.better === 'high' ? b > a : b < a;
      const tie = Math.abs(a - b) < 1e-9;
      const d = b - a;
      return `<div class="kpi"><div class="label">${esc(card.label)}</div><div class="khint">${esc(card.hint)}</div>
        <div class="pair">
          <div class="row ${tie || !pmWins ? 'win' : 'lose'}"><span class="who" style="--c:${STRATEGIES.RTF.color}">Fix when broken</span><span class="val">${esc(card.fmt(a))}</span></div>
          <div class="row ${tie || pmWins ? 'win' : 'lose'}"><span class="who" style="--c:${STRATEGIES.PM.color}">Scheduled</span><span class="val">${esc(card.fmt(b))}</span></div>
        </div>
        <div class="delta">Scheduled service <b class="${tie ? '' : pmWins ? '' : 'bad'}">${esc(card.delta(d))}</b></div></div>`;
    }).join('');
  }

  // ------------------------------------------------------------------
  // Line view and playback
  // ------------------------------------------------------------------
  function renderLine() {
    const r = current();
    const n = r.machines.length;
    let html = '';
    r.machines.forEach((m, i) => {
      html += `<div class="machine${i === r.bottleneck ? ' bottleneck' : ''}" id="m-${i}">
        <div class="m-name">${esc(m.name)}</div>
        <div class="m-state" id="ms-${i}"></div>
        <div class="m-meta">MTBF ${num(m.mtbf)} h · ${num(m.speed)}/h</div>
        <div class="m-count"><span>${m.failures} breakdowns</span><span>${m.pmCount} PM jobs</span></div>
      </div>`;
      if (i < n - 1) {
        html += `<div class="buffer"><div class="belt" id="belt-${i}"><div class="fill" id="bf-${i}"></div></div><span class="b-num" id="bn-${i}"></span></div>`;
      }
    });
    $('#line').innerHTML = html;
    document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === state.view)));
    $('#state-legend').innerHTML = Object.values(STATES).map((s) => `<li style="--c:${s.color}"><i></i>${esc(s.label)}</li>`).join('');
  }

  /** Snapshot at time t. Buffer levels move in straight lines between events. */
  function sampleTrace(trace, t) {
    let lo = 0;
    let hi = trace.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (trace[mid].t <= t) lo = mid; else hi = mid - 1;
    }
    const a = trace[lo];
    const b = trace[Math.min(lo + 1, trace.length - 1)];
    const f = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
    return {
      states: a.states,
      buffers: a.buffers.map((v, i) => v + (b.buffers[i] - v) * f),
      output: a.output + (b.output - a.output) * f,
      queue: a.queue,
      busy: a.busy,
    };
  }

  function updatePlayback() {
    const r = current();
    const T = r.durationHours;
    const snap = sampleTrace(r.trace, state.t);
    const cap = state.config.bufferCapacity;
    snap.states.forEach((s, i) => {
      const card = document.getElementById(`m-${i}`);
      if (!card) return;
      card.dataset.state = s;
      card.style.setProperty('--state', STATES[s].color);
      document.getElementById(`ms-${i}`).textContent = STATES[s].label;
    });
    snap.buffers.forEach((level, i) => {
      const fill = cap > 0 ? level / cap : 0;
      document.getElementById(`bf-${i}`).style.width = `${fill * 100}%`;
      document.getElementById(`bn-${i}`).textContent = cap > 0 ? `${Math.round(level)}/${cap}` : 'no buffer';
      document.getElementById(`belt-${i}`).classList.toggle('moving', snap.states[i + 1] === 'producing' && state.playing);
    });
    const day = Math.floor(state.t / 24) + 1;
    $('#clock').innerHTML = `<span>Hour <b>${num(state.t)}</b> of ${num(T)} (day ${day})</span>
      <span>Shipped <b>${num(snap.output)}</b> packages</span>
      <span>Technicians busy <b>${snap.busy}/${state.config.technicians}</b></span>
      <span>Machines waiting for a tech <b>${snap.queue}</b></span>`;
    $('#scrub').value = String(Math.round((state.t / T) * 1000));
    drawTimelineCursor();
  }

  let lastFrame = 0;
  function tick(now) {
    if (!state.playing) return;
    const dt = lastFrame ? Math.min(0.1, (now - lastFrame) / 1000) : 0;
    lastFrame = now;
    const T = current().durationHours;
    state.t = Math.min(T, state.t + dt * state.speed);
    updatePlayback();
    if (state.t >= T) { setPlaying(false); return; }
    requestAnimationFrame(tick);
  }
  function setPlaying(on) {
    if (on && state.t >= current().durationHours) state.t = 0;
    state.playing = on;
    $('#play-glyph').setAttribute('d', on ? 'M7 5h4v14H7zM13 5h4v14h-4z' : 'M8 5v14l11-7z');
    $('#play').setAttribute('aria-label', on ? 'Pause' : 'Play');
    lastFrame = 0;
    if (on) requestAnimationFrame(tick);
    updatePlayback();
  }

  // Timeline: one row per machine, coloured by state, drawn once per run.
  const timeline = { base: null, labelW: 96, rowH: 22, axisH: 24 };
  function drawTimelineBase() {
    const canvas = $('#timeline');
    const r = current();
    const n = r.machines.length;
    const dpr = root.devicePixelRatio || 1;
    const width = canvas.clientWidth || 800;
    const height = n * timeline.rowH + timeline.axisH;
    canvas.style.height = `${height}px`;
    const off = document.createElement('canvas');
    off.width = Math.round(width * dpr);
    off.height = Math.round(height * dpr);
    const ctx = off.getContext('2d');
    ctx.scale(dpr, dpr);
    const plotW = width - timeline.labelW;
    const T = r.durationHours;
    const X = (t) => timeline.labelW + (t / T) * plotW;
    ctx.font = '12px "IBM Plex Sans", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const trace = r.trace;
    for (let i = 0; i < n; i++) {
      const y = i * timeline.rowH;
      ctx.fillStyle = '#8d97a5';
      ctx.fillText(r.machines[i].name, 0, y + timeline.rowH / 2);
      ctx.fillStyle = '#0e1217';
      ctx.fillRect(timeline.labelW, y + 3, plotW, timeline.rowH - 6);
      let start = 0;
      let st = trace[0].states[i];
      const flush = (end) => {
        if (st === 'producing') return;
        const x0 = X(start);
        const w = Math.max(1, X(end) - x0);
        ctx.fillStyle = STATES[st].color;
        ctx.fillRect(x0, y + 3, w, timeline.rowH - 6);
      };
      // producing is the background colour; draw it first, then exceptions
      ctx.fillStyle = 'rgba(63,185,80,0.55)';
      ctx.fillRect(timeline.labelW, y + 3, plotW, timeline.rowH - 6);
      for (let k = 1; k < trace.length; k++) {
        const s = trace[k].states[i];
        if (s !== st) { flush(trace[k].t); start = trace[k].t; st = s; }
      }
      flush(T);
    }
    ctx.fillStyle = '#5d6774';
    ctx.textAlign = 'center';
    const ticks = charts.niceTicks(0, T, Math.max(3, Math.floor(plotW / 110)));
    for (const t of ticks) ctx.fillText(`${num(t)} h`, Math.min(X(t), width - 24), n * timeline.rowH + 13);
    canvas.width = off.width;
    canvas.height = off.height;
    timeline.base = off;
    timeline.width = width;
    timeline.height = height;
    timeline.X = X;
    drawTimelineCursor();
  }
  function drawTimelineCursor() {
    const canvas = $('#timeline');
    if (!timeline.base) return;
    const ctx = canvas.getContext('2d');
    const dpr = root.devicePixelRatio || 1;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(timeline.base, 0, 0);
    ctx.scale(dpr, dpr);
    const x = timeline.X(state.t);
    ctx.fillStyle = '#e6ebf2';
    ctx.fillRect(x - 1, 0, 2, timeline.height - timeline.axisH + 2);
  }
  function seekFromTimeline(event) {
    const rect = $('#timeline').getBoundingClientRect();
    const x = event.clientX - rect.left - timeline.labelW;
    const frac = Math.min(1, Math.max(0, x / (rect.width - timeline.labelW)));
    state.t = frac * current().durationHours;
    updatePlayback();
  }

  // ------------------------------------------------------------------
  // Comparison table and charts
  // ------------------------------------------------------------------
  function renderComparison() {
    const { rtf, pm } = state.result;
    const rows = [
      ['Line running', (r) => r.lineAvailability, (v) => pct(v), 'high'],
      ['Packages shipped', (r) => r.throughput, num, 'high'],
      ['Packages lost', (r) => r.lostProduction, num, 'low'],
      ['Machine downtime (all 5)', (r) => r.machineDowntimeHours, hours, 'low'],
      ['Breakdowns', (r) => r.failures, num, 'low'],
      ['Scheduled services', (r) => r.pmJobs, num, null],
      ['Avg wait for a technician', (r) => r.technicians.avgRepairWait, (v) => `${v.toFixed(2)} h`, 'low'],
      ['How busy technicians were', (r) => r.technicians.utilization, (v) => pct(v), null],
      ['Cost of lost packages', (r) => r.costs.downtime, money, 'low'],
      ['Repair and service parts', (r) => r.costs.corrective + r.costs.preventive, money, 'low'],
      ['Technician pay', (r) => r.costs.labor, money, null],
      ['Total cost', (r) => r.costs.total, money, 'low'],
      ['Cost per package', (r) => r.costPerUnit, (v) => `$${v.toFixed(2)}`, 'low'],
    ];
    const cell = (v, other, better, fmt, label) => {
      let cls = 'num';
      if (better && Math.abs(v - other) > 1e-9) {
        const good = better === 'high' ? v > other : v < other;
        cls += good ? ' better' : ' worse';
      }
      return `<td class="${cls}" data-l="${esc(label)}">${esc(fmt(v))}</td>`;
    };
    $('#compare-table').innerHTML =
      `<thead><tr><th></th><th class="rtf">Fix when broken</th><th class="pm">Scheduled service</th></tr></thead><tbody>` +
      rows.map(([label, get, fmt, better]) => {
        const a = get(rtf);
        const b = get(pm);
        return `<tr><td>${esc(label)}</td>${cell(a, b, better, fmt, 'Fix when broken')}${cell(b, a, better, fmt, 'Scheduled service')}</tr>`;
      }).join('') + '</tbody>';

    bars($('#cost-chart'), ['RTF', 'PM'].map((k) => {
      const r = state.result[STRATEGIES[k].key];
      return {
        label: STRATEGIES[k].short,
        parts: COST_PARTS.map((p) => ({ value: r.costs[p.key], color: p.color, title: `${p.label}: ${money(r.costs[p.key])}` })),
        text: money(r.costs.total),
      };
    }), { legendItems: COST_PARTS });
    $('#cost-chart').insertAdjacentHTML('beforeend',
      `<p class="note">Most of the cost is <b>lost packages</b>: every hour the line is down is $${num(state.costs.downtimePerHour)} of orders that don't ship. That's why a plan that spends more on parts can still be far cheaper.</p>`);
  }

  function renderCharts() {
    const { rtf, pm } = state.result;
    const r = current();

    // Utilization, grouped by machine
    const utilRows = [];
    rtf.machines.forEach((m, i) => {
      if (i > 0) utilRows.push({ gap: true });
      utilRows.push({ label: m.name, parts: [{ value: m.utilization, color: STRATEGIES.RTF.color, title: `Fix when broken ${pct(m.utilization)}` }], text: pct(m.utilization, 0) });
      const p = pm.machines[i];
      utilRows.push({ label: 'Scheduled', sub: true, parts: [{ value: p.utilization, color: STRATEGIES.PM.color, title: `Scheduled service ${pct(p.utilization)}` }], text: pct(p.utilization, 0) });
    });
    bars($('#util-chart'), utilRows, { max: 1, legendItems: [{ label: 'Fix when broken', color: STRATEGIES.RTF.color }, { label: 'Scheduled service', color: STRATEGIES.PM.color }] });

    // Where the hours go, for the strategy being viewed
    $('#breakdown-tag').textContent = STRATEGIES[state.view].name;
    bars($('#breakdown-chart'), r.machines.map((m) => ({
      label: m.name,
      parts: Object.keys(STATES).map((s) => ({ value: m.timeIn[s], color: STATES[s].color, title: `${STATES[s].label}: ${hours(m.timeIn[s])}` })),
      text: `${num(m.downtimeHours)} h`,
    })), { max: r.durationHours, legendItems: Object.values(STATES) });

    // Throughput against capacity
    const cap = rtf.maxThroughput;
    bars($('#throughput-chart'), [
      { label: 'Most possible', parts: [{ value: cap, color: '#3a4350', title: `Most the line could ship: ${num(cap)}` }], text: compact(cap) },
      { label: 'Fix when broken', parts: [{ value: rtf.throughput, color: STRATEGIES.RTF.color }], text: compact(rtf.throughput), mark: cap },
      { label: 'Scheduled', parts: [{ value: pm.throughput, color: STRATEGIES.PM.color }], text: compact(pm.throughput), mark: cap },
    ], { max: cap });
    $('#throughput-chart').insertAdjacentHTML('beforeend',
      `<p class="note">Scheduled service ships <b>${num(Math.abs(pm.throughput - rtf.throughput))}</b> ${pm.throughput >= rtf.throughput ? 'more' : 'fewer'} packages. The weakest link is the <b>${esc(pm.machines[pm.bottleneck].name)}</b>: it is down the most, so it holds the whole line back.</p>`);

    // Technicians
    bars($('#tech-chart'), [
      { label: 'Fix when broken', parts: [{ value: rtf.technicians.utilization, color: STRATEGIES.RTF.color }], text: pct(rtf.technicians.utilization) },
      { label: 'Scheduled', parts: [{ value: pm.technicians.utilization, color: STRATEGIES.PM.color }], text: pct(pm.technicians.utilization) },
    ], { max: 1 });
    const stat = (label, f) => `<div class="stat"><div class="k">${esc(label)}</div><div class="v">
      <span><i style="--c:${STRATEGIES.RTF.color}"></i>${esc(f(rtf))}</span><span><i style="--c:${STRATEGIES.PM.color}"></i>${esc(f(pm))}</span></div></div>`;
    $('#tech-chart').insertAdjacentHTML('beforeend', `<div class="stat-row">
      ${stat('Avg wait when broken', (x) => `${x.technicians.avgRepairWait.toFixed(2)} h`)}
      ${stat('Jobs that had to wait', (x) => `${x.technicians.jobsThatWaited} of ${x.technicians.jobsStarted}`)}
      ${stat('Repair / service hours', (x) => `${num(x.technicians.repairHours)} / ${num(x.technicians.pmHours)}`)}
    </div>`);
  }

  // ------------------------------------------------------------------
  // Monte Carlo and sweeps (run in small chunks so the page stays responsive)
  // ------------------------------------------------------------------
  function runChunked(jobs, bar, done) {
    state.busy = true;
    setButtonsBusy(true);
    bar.hidden = false;
    const fill = bar.firstElementChild;
    const out = [];
    let i = 0;
    const step = () => {
      const start = performance.now();
      while (i < jobs.length && performance.now() - start < 16) out.push(jobs[i++]());
      fill.style.width = `${(i / jobs.length) * 100}%`;
      if (i < jobs.length) setTimeout(step, 0);
      else {
        state.busy = false;
        setButtonsBusy(false);
        setTimeout(() => { bar.hidden = true; fill.style.width = '0'; }, 300);
        done(out);
      }
    };
    setTimeout(step, 0);
  }
  function setButtonsBusy(on) {
    for (const id of ['#run-mc', '#run-sweep', '#run-crew']) $(id).disabled = on;
  }

  function runMonteCarlo() {
    if (state.busy) return;
    const n = state.reps;
    const base = fullConfig();
    const jobs = Array.from({ length: n }, (_, k) => () => sim.compareStrategies({ ...base, seed: sim.replicationSeed(base.seed, k) }));
    $('#run-mc').textContent = `Running ${n}…`;
    runChunked(jobs, $('#mc-progress'), (pairs) => {
      $('#run-mc').textContent = 'Run it';
      renderMonteCarlo(stats.summarizePairs(pairs), n);
    });
  }

  function renderMonteCarlo(summary, n) {
    const cost = summary.cost;
    const lo = Math.min(cost.rtf.low, cost.pm.low);
    const hi = Math.max(cost.rtf.high, cost.pm.high);
    const pad = (hi - lo) * 0.25 || Math.abs(hi) * 0.05 || 1;
    const P = (v) => ((v - (lo - pad)) / (hi - lo + 2 * pad)) * 100;
    const whisker = (ci, color) => `<div class="ci-track" style="--c:${color}">
      <span class="whisk" style="left:${P(ci.low)}%;width:${Math.max(0.4, P(ci.high) - P(ci.low))}%"></span>
      <span class="dot" style="left:${P(ci.mean)}%"></span>
      <span class="ci-lab" style="left:${P(ci.mean)}%">${esc(money(ci.mean))} ± ${esc(money(ci.halfWidth))}</span></div>`;

    const d = cost.difference;
    let sentence;
    if (!cost.significant) {
      sentence = `Across ${n} runs the two plans are too close to call. The 95% range for the difference (${money(d.low)} to ${money(d.high)}) includes $0.`;
    } else if (d.mean < 0) {
      sentence = `Across ${n} runs, scheduled service saves <b>${money(-d.mean)}</b> on average. We can be 95% sure the real saving is between <b>${money(-d.high)}</b> and <b>${money(-d.low)}</b>. That range never reaches $0, so it isn't luck.`;
    } else {
      sentence = `Across ${n} runs, scheduled service costs <b>${money(d.mean)}</b> more on average (95% range ${money(d.low)} to ${money(d.high)}). That range never reaches $0, so it isn't luck.`;
    }

    const fmtMetric = (m, v) => {
      if (m.unit === '$') return money(v);
      if (m.unit === '%') return `${v.toFixed(2)}%`;
      if (m.unit === 'h') return `${v.toFixed(v < 10 ? 2 : 0)} h`;
      return num(v);
    };
    const fmtHalf = (m, v) => (m.unit === '$' ? money(v) : m.unit === '%' ? v.toFixed(2) : v < 10 ? v.toFixed(2) : num(v));
    const rows = Object.values(summary).map((s) => {
      const m = s.metric;
      let verdict = '<span class="sig none">Too close to call</span>';
      if (s.significant) {
        if (!m.better) verdict = `<span class="sig none">${s.difference.mean < 0 ? 'Lower with schedule' : 'Higher with schedule'}</span>`;
        else {
          const good = m.better === 'high' ? s.difference.mean > 0 : s.difference.mean < 0;
          verdict = good ? '<span class="sig good">Scheduled wins</span>' : '<span class="sig bad">Fix-when-broken wins</span>';
        }
      }
      const cell = (ci, label) => `<td class="num" data-l="${label}">${esc(fmtMetric(m, ci.mean))} <span style="color:var(--faint)">± ${esc(fmtHalf(m, ci.halfWidth))}</span><br><small style="color:var(--faint)">sd ${esc(fmtHalf(m, ci.sd))}</small></td>`;
      const diff = s.difference;
      const sign = diff.mean >= 0 ? '+' : '';
      return `<tr><td>${esc(m.label)}</td>${cell(s.rtf, 'Fix when broken')}${cell(s.pm, 'Scheduled service')}
        <td class="num" data-l="Difference">${sign}${esc(fmtMetric(m, diff.mean))}<br><small style="color:var(--faint)">[${esc(fmtMetric(m, diff.low))}, ${esc(fmtMetric(m, diff.high))}]</small></td>
        <td data-l="Verdict">${verdict}</td></tr>`;
    }).join('');

    $('#mc-results').innerHTML = `
      <div class="ci-plot">
        <div class="ci-row"><span>Fix when broken</span>${whisker(cost.rtf, STRATEGIES.RTF.color)}</div>
        <div class="ci-row"><span>Scheduled service</span>${whisker(cost.pm, STRATEGIES.PM.color)}</div>
      </div>
      <p class="mc-answer">${sentence}</p>
      <div class="table-wrap"><table class="stack">
        <thead><tr><th>Average ± 95% range</th><th class="rtf">Fix when broken</th><th class="pm">Scheduled service</th><th>Difference [95% range]</th><th>Result</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      <p class="note">${n} runs × 2 plans = ${n * 2} simulations. In each run both plans face the same random breakdowns, so it's a fair head-to-head. "± number" is how far the average could be off (95% confidence). A plan only "wins" when the whole range of the difference is on its side of zero. Technical terms: Monte Carlo replications, paired t confidence intervals.</p>`;
  }

  const SWEEP_REPS = 10;
  function runIntervalSweep() {
    if (state.busy) return;
    const base = fullConfig();
    const intervals = [];
    for (let x = 10; x <= 150; x += 10) intervals.push(x);
    const jobs = [];
    for (let k = 0; k < SWEEP_REPS; k++) {
      const seed = sim.replicationSeed(base.seed, k);
      jobs.push(() => ({ kind: 'rtf', cost: sim.runSimulation({ ...base, seed, strategy: 'RTF' }).costs.total }));
      for (const x of intervals) jobs.push(() => ({ kind: x, cost: sim.runSimulation({ ...base, seed, strategy: 'PM', pmInterval: x }).costs.total }));
    }
    runChunked(jobs, $('#sweep-progress'), (out) => {
      const avg = (kind) => stats.mean(out.filter((o) => o.kind === kind).map((o) => o.cost));
      const pmCosts = intervals.map(avg);
      const rtfCost = avg('rtf');
      let best = 0;
      pmCosts.forEach((v, i) => { if (v < pmCosts[best]) best = i; });
      lineChart($('#sweep-chart'), {
        title: 'Average total cost by how often you service',
        x: intervals,
        series: [
          { name: 'Scheduled service', color: STRATEGIES.PM.color, values: pmCosts },
          { name: 'Fix when broken (no schedule)', color: STRATEGIES.RTF.color, values: intervals.map(() => rtfCost), dashed: true },
        ],
        xLabel: 'Service every … hours of running',
        yFormat: money,
        xFormat: (v) => `${v} h`,
        best: { x: intervals[best], y: pmCosts[best], label: `Cheapest: every ${intervals[best]} h` },
      });
      const bestX = intervals[best];
      const beatsRtf = pmCosts[best] < rtfCost;
      $('#sweep-chart').insertAdjacentHTML('beforeend',
        `<button type="button" class="btn use-best" id="use-best">Use every ${bestX} h</button>`);
      $('#use-best').addEventListener('click', () => {
        state.config.pmInterval = bestX;
        $('#f-pmInterval').value = bestX;
        $('#o-pmInterval').textContent = `${bestX} h`;
        scheduleRun();
      });
      $('#sweep-note').innerHTML = beatsRtf
        ? `Cheapest schedule: service every <b>${bestX} h</b> for <b>${money(pmCosts[best])}</b>, vs <b>${money(rtfCost)}</b> if you only fix machines when they break. Service more often than that and you waste time and parts. Less often and machines wear out and break first.`
        : `No schedule beats fixing when broken here (best ${money(pmCosts[best])} vs ${money(rtfCost)}). That's expected when breakdowns are pure bad luck or services are expensive.`;
    });
  }

  function runCrewSweep() {
    if (state.busy) return;
    const base = fullConfig();
    const crews = [1, 2, 3, 4, 5, 6];
    const jobs = [];
    for (let k = 0; k < SWEEP_REPS; k++) {
      const seed = sim.replicationSeed(base.seed, k);
      for (const c of crews) {
        jobs.push(() => {
          const pair = sim.compareStrategies({ ...base, seed, technicians: c });
          return { c, rtf: pair.rtf.costs.total, pm: pair.pm.costs.total };
        });
      }
    }
    runChunked(jobs, $('#sweep-progress'), (out) => {
      const avg = (c, key) => stats.mean(out.filter((o) => o.c === c).map((o) => o[key]));
      const rtf = crews.map((c) => avg(c, 'rtf'));
      const pm = crews.map((c) => avg(c, 'pm'));
      let best = 0;
      pm.forEach((v, i) => { if (v < pm[best]) best = i; });
      lineChart($('#crew-chart'), {
        title: 'Average total cost by number of technicians',
        x: crews,
        series: [
          { name: 'Fix when broken', color: STRATEGIES.RTF.color, values: rtf },
          { name: 'Scheduled service', color: STRATEGIES.PM.color, values: pm },
        ],
        xLabel: 'Technicians',
        yFormat: money,
        best: { x: crews[best], y: pm[best], label: `Cheapest: ${crews[best]}` },
      });
    });
  }

  function markExperimentsStale() {
    const note = '<p class="empty">Settings changed. Press the button again to update.</p>';
    if ($('#mc-results').querySelector('table')) $('#mc-results').innerHTML = note;
    if ($('#sweep-chart svg')) { $('#sweep-chart').innerHTML = note; $('#sweep-note').textContent = ''; }
    if ($('#crew-chart svg')) $('#crew-chart').innerHTML = note;
  }

  // ------------------------------------------------------------------
  // Assumptions (always reflect the current settings)
  // ------------------------------------------------------------------
  function renderAssumptions() {
    const c = state.config;
    const k = state.costs;
    const m = sim.DEFAULT_MACHINES.map((x) => `${x.name} ${Math.round(x.speedFactor * 100)}%`).join(', ');
    const life = c.failureModel === 'weibull'
      ? `Weibull with shape β = ${c.weibullShape.toFixed(1)}, scaled so its mean equals each machine's MTBF.`
      : 'Exponential (constant failure rate, memoryless).';
    const items = [
      ['Line', `Five machines in series. Speeds relative to the design rate of ${c.productionRate}/h: ${m}. The Sorter is the slowest, so faster machines upstream keep its buffer topped up.`],
      ['Material flow', `Continuous (fluid) flow. Buffers hold ${c.bufferCapacity} units and start half full. A machine is starved when its input buffer is empty and blocked when its output buffer is full.`],
      ['Failures', `${life} Machine MTBFs: ${sim.DEFAULT_MACHINES.map((x) => `${x.name} ${Math.round(c.mtbf * x.mtbfFactor)} h`).join(', ')}. A machine ages whenever it is powered up, including while starved or blocked.`],
      ['Repairs', `Exponential repair time, mean ${c.mttr} h, after a technician arrives. A repaired machine is as good as new.`],
      ['Preventive maintenance', `After ${c.pmInterval} h since its last renewal, a machine requests PM and keeps running until a technician is free. PM takes ${c.pmDuration} h and also makes it as good as new. If it breaks first, the PM request is dropped.`],
      ['Technicians', `${c.technicians} shared technician${c.technicians > 1 ? 's' : ''}. Breakdowns are served before PM jobs; within each type, first come, first served.`],
      ['Costs', `Lost output × $${num(k.downtimePerHour)}/h + breakdowns × $${num(k.correctiveRepair)} + PM jobs × $${num(k.preventiveMaintenance)} + ${c.technicians} techs × $${num(k.technicianWage)}/h × ${num(c.durationHours)} h on shift.`],
      ['Availability', 'System availability = units shipped ÷ (design rate × time). Machine downtime = hours waiting for a tech + under repair + in PM.'],
      ['Statistics', 'Replications use different seeds. Confidence intervals use Student\'s t with n − 1 degrees of freedom; strategy differences are paired by seed.'],
    ];
    $('#assumptions').innerHTML = items.map(([t, d]) => `<div><b>${esc(t)}</b>${esc(d)}</div>`).join('');
  }

  // ------------------------------------------------------------------
  // Wiring
  // ------------------------------------------------------------------
  {
    renderControls();
    document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => {
      state.view = button.dataset.view;
      renderLine();
      renderCharts();
      drawTimelineBase();
      updatePlayback();
    }));
    $('#play').addEventListener('click', () => setPlaying(!state.playing));
    $('#scrub').addEventListener('input', (e) => {
      state.t = (Number(e.target.value) / 1000) * current().durationHours;
      updatePlayback();
    });
    $('#speed').addEventListener('change', (e) => { state.speed = Number(e.target.value); });
    const tl = $('#timeline');
    let dragging = false;
    tl.addEventListener('pointerdown', (e) => { dragging = true; tl.setPointerCapture(e.pointerId); seekFromTimeline(e); });
    tl.addEventListener('pointermove', (e) => { if (dragging) seekFromTimeline(e); });
    tl.addEventListener('pointerup', () => { dragging = false; });
    document.querySelectorAll('[data-reps]').forEach((button) => button.addEventListener('click', () => {
      state.reps = Number(button.dataset.reps);
      document.querySelectorAll('[data-reps]').forEach((b) => b.classList.toggle('on', b === button));
    }));
    $('#run-mc').addEventListener('click', runMonteCarlo);
    $('#run-sweep').addEventListener('click', runIntervalSweep);
    $('#run-crew').addEventListener('click', runCrewSweep);
    let resizeTimer = null;
    root.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (state.result) drawTimelineBase(); }, 120);
    });

    runMain();
    const reduced = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduced) setPlaying(true);
  }
})(window);
