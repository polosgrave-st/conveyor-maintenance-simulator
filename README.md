# Conveyor Maintenance Simulator

**Live demo:** https://polosgrave-st.github.io/conveyor-maintenance-simulator/
**Tests in the browser:** https://polosgrave-st.github.io/conveyor-maintenance-simulator/tests/

A browser-based **discrete-event simulation** of a five-machine parcel sortation line in a fulfillment center. It answers one question with evidence:

> **Should we fix conveyors when they break, or service them on a schedule?**

You set the reliability of the machines, the maintenance plan, the size of the technician crew, and the costs. The simulator runs both strategies on the same random breakdowns, then shows availability, throughput, downtime, technician workload, and total cost, with Monte Carlo confidence intervals.

Built by **Yousif Abdelbagi**, Industrial & Systems Engineering, Texas A&M University. Plain HTML, CSS, and JavaScript, with no frameworks, no backend, and no libraries.

---

## What it found (default settings)

Five machines with wear-out failures (Weibull β = 2.5), base MTBF of 80 h, MTTR of 6 h, 2 technicians, 12 weeks of 24/7 operation. Figures are from 100 paired replications.

| Metric (mean ± 95% CI) | Run-to-failure | Preventive (every 50 h) | Difference |
|---|---|---|---|
| Line availability | 70.9% ± 0.5 | 84.0% ± 0.5 | **+13.1 pts** [12.6, 13.5] |
| Units shipped | 170,175 ± 1,224 | 201,532 ± 1,242 | **+31,357** |
| Breakdowns | 122.8 ± 1.0 | 51.9 ± 1.5 | **−70.9** |
| Total cost | $2.09M ± $31K | $1.24M ± $32K | **−$852K** [−$879K, −$825K] |

Three findings worth explaining in an interview:

1. **Preventive maintenance only pays when parts wear out.** With the same settings but *random* (exponential) failures, PM does **not** significantly reduce breakdowns (difference −1.3, 95% CI [−3.3, +0.7]) and costs **$126K more**. The exponential distribution is memoryless, so a freshly serviced machine is just as likely to fail as an old one. The PM stops only add downtime.
2. **There is a best PM interval, and it isn't "as often as possible."** The average cost by interval is U-shaped:

   | Interval | 10 h | 20 h | **30 h** | 40 h | 50 h | 80 h | 150 h |
   |---|---|---|---|---|---|---|---|
   | Avg total cost | $1.50M | $1.09M | **$1.02M** | $1.12M | $1.24M | $1.67M | $2.08M |

   Servicing too often wastes production time and parts. Servicing too rarely lets machines reach the steep part of the failure curve.
3. **More technicians is not always better.** Under run-to-failure, going from 1 to 2 technicians cuts the average breakdown wait from 2.2 h to 0.1 h, and 2 is the cheapest crew. With preventive maintenance, breakdowns are rarer, so 1 and 2 technicians cost about the same. A third technician adds labor cost and almost no extra uptime under either plan.

---

## Features

- **Discrete-event engine** with a simulation clock and a binary-heap event queue. Events are breakdowns, repair completions, PM requests, PM completions, buffer empty/full changes, and end of run.
- **Five machines in series** with buffers between them. Failures spread along the line: upstream stops **starve** downstream machines once a buffer runs dry, and downstream stops **block** upstream machines once a buffer fills.
- **Two maintenance strategies**, run-to-failure and preventive, compared with **common random numbers**: both see the same seed and the same random streams.
- **Pluggable failure distributions.** Exponential and Weibull are built in, and a new distribution only needs a `sample()` function.
- **Technician crew** with a repair queue: breakdowns are served before PM requests, first come, first served within each type. Tracks utilization, waiting time, jobs that queued, and repair and PM hours.
- **Cost model** with lost output, breakdown repairs, PM jobs, and crew labor. The current formula is printed on the page.
- **Dashboard:**
  - A finding headline and KPI cards.
  - An animated line view with live buffer levels.
  - A state timeline for every machine.
  - Utilization, downtime-breakdown, throughput, cost, and technician charts.
- **Monte Carlo** with 10 / 50 / 100 / 500 replications, giving mean, standard deviation, and 95% confidence intervals, plus a paired difference with a verdict.
- **Optimizers:** a PM-interval sweep (cost curve with the minimum marked and a "use this interval" button) and a crew-size sweep.
- **Reproducible.** Same seed means the same run, every time. Settings are remembered in your browser.
- **Tests:** 10 validation groups, about 70 checks, runnable in Node or the browser.

---

## Technologies

| Part | Choice | Why |
|---|---|---|
| Simulation | Vanilla JavaScript | Runs anywhere and can be tested in Node without a browser |
| UI | HTML, CSS, vanilla JS | No build step, deploys straight to GitHub Pages |
| Charts | Hand-written HTML bars and SVG | No dependency, and it keeps the simulation fully self-contained |
| Fonts | IBM Plex Sans / Mono (Google Fonts) | Falls back to system fonts offline |

---

## Run it locally

No install is needed.

```bash
git clone https://github.com/polosgrave-st/conveyor-maintenance-simulator.git
cd conveyor-maintenance-simulator
```

Then open `index.html` in a browser. Double-clicking it works, because the page loads only plain `<script>` files.

If you prefer a local server:

```bash
python3 -m http.server 8000   # then visit http://localhost:8000
```

## Deploy on GitHub Pages

1. Push the files to a GitHub repository, keeping `index.html` at the top level.
2. Open the repository's **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to *Deploy from a branch*, choose **main** and **/ (root)**, and click **Save**.
4. Wait about a minute, then open `https://<username>.github.io/<repository>/`.

The empty `.nojekyll` file tells GitHub Pages to serve the files exactly as they are.

---

## Project structure

```
conveyor-maintenance-simulator/
├── index.html          dashboard layout
├── styles.css          dark operations theme
├── js/
│   ├── random.js       seedable RNG, exponential / Weibull / fixed distributions
│   ├── eventQueue.js   binary min-heap future event list
│   ├── machine.js      machine states and per-machine statistics
│   ├── sim.js          the discrete-event engine, strategies, costs
│   ├── statistics.js   mean, sd, t critical values, confidence intervals
│   ├── charts.js       small bar and line chart helpers (UI only)
│   └── ui.js           controls, rendering, playback, Monte Carlo runner
├── tests/
│   ├── tests.js        validation suite (Node or browser)
│   └── index.html      runs the suite in the browser
└── README.md
```

The simulation files (`random`, `eventQueue`, `machine`, `sim`, `statistics`) never touch the page. `ui.js` calls `sim.compareStrategies(config)` and draws the results it gets back. That separation is why the tests can run in Node.

---

## How the simulation works

### Discrete-event simulation, in plain words

Instead of stepping the clock forward one minute at a time, the simulation jumps straight from one *event* to the next: "Sorter breaks at hour 37.2," "technician finishes at hour 41.9." All future events sit in a **priority queue** sorted by time. The main loop is:

```
schedule the first failure (and first PM request) for every machine
repeat:
    take the earliest event from the queue
    move the clock to its time, adding up statistics along the way
    apply the event (break a machine, free a technician, …)
    recalculate how fast material flows through the line
until the end of the run
```

Because nothing happens between events, this is exact and fast. A 12-week run is about 500 to 1,000 events and takes under a millisecond.

### Material flow and the series line

Material is modelled as a **continuous flow** (a "fluid" model). Between events, every machine runs at a constant rate, so each buffer level changes in a straight line. That makes it possible to calculate the exact moment a buffer will run empty or fill up, and that moment is scheduled as an event too.

At every event the engine works out each machine's real rate:

- A machine that is down runs at **0**.
- A machine whose input buffer is empty can only run as fast as the machine feeding it. It is **starved**.
- A machine whose output buffer is full can only run as fast as the machine it feeds. It is **blocked**.

The engine repeats these two rules until nothing changes. The rates only ever go down, so this always settles.

The machines have slightly different speeds (Induction 115%, Merge 110%, **Sorter 100%**, Scan & Label 110%, Outbound 115% of the design rate). The Sorter is the slowest, which is realistic. The faster upstream machines keep the Sorter's input buffer topped up, and the faster downstream machines keep its output buffer drained. The buffers then protect the Sorter from short stops on either side.

This is why the line is **not** five independent machines. In test 5, five machines that are each 95.2% available give a line that is only **78.2%** available with no buffers, because any one stop halts everything. Adding buffers raises it to **91.4%**.

### Failures (and why the distribution matters)

Each machine draws a random **lifetime** when it is new. When that much running time has passed, it breaks.

- **Exponential** lifetimes have a constant failure rate. A machine that just got serviced is exactly as likely to fail in the next hour as one that has run for weeks. This is called *memoryless*.
- **Weibull** lifetimes have a shape parameter β:
  - β = 1 is the same as exponential.
  - β > 1 means **wear-out**: the older the part, the more likely it is to fail. Belts, bearings, and rollers behave like this.
  - β < 1 means early-life failures.

Both distributions are scaled so their **mean equals the MTBF slider**. Changing the model changes the *shape* of failures, not their average.

To add a new failure model, add a function in `random.js` that returns `{ type, mean, sample(stream) }` and add a case to `makeDistribution`. The engine only calls `sample()`, so nothing else changes.

### Maintenance strategies

**Run-to-failure (RTF):** a machine runs until it breaks, waits for a technician, gets repaired (exponential time, mean = MTTR), and starts again as good as new.

**Preventive maintenance (PM):** the same, plus each machine requests service after it has run **X hours** since its last renewal. It keeps running while it waits for a technician. The PM job stops it for a fixed time and makes it as good as new, which resets the failure clock. If the machine breaks before the technician arrives, the PM request is cancelled and it becomes a normal repair.

### Technician crew

Technicians are a shared resource, like servers in a queue. When all are busy, new jobs wait. **Breakdowns are served before PM requests**, because a stopped machine costs more than a late service. Within each type, jobs are served first come, first served.

### Cost model

```
Total cost = lost output hours × downtime $/h
           + breakdowns        × $ per breakdown repair
           + PM jobs           × $ per PM job
           + technicians × wage × hours simulated
```

*Lost output hours* = units not shipped ÷ design rate. This charges the line for the production it actually lost, not for every hour some machine was down, since buffers hide many short stops. Labor counts the whole shift because technicians are paid whether or not they are busy. That is why a larger crew has a real cost.

Defaults: $3,000 per hour of lost output, $1,500 per breakdown, $250 per PM job, $40 per technician-hour. All four can be edited on the page.

### Key metrics

| Metric | Definition |
|---|---|
| System availability | units shipped ÷ (design rate × time) |
| Lost production | design capacity − units shipped |
| Machine downtime | hours waiting for a technician + under repair + in PM, summed over machines |
| Machine utilization | share of time a machine is actually producing |
| Technician utilization | busy technician-hours ÷ (crew size × time) |
| Bottleneck | the machine with the most downtime |

### Monte Carlo and confidence intervals

One run is one possible 12 weeks. Bad luck can make either strategy look good. Each **replication** reruns both strategies with a new seed. For any metric across *n* replications:

```
95% CI = mean ± t(0.975, n − 1) × s / √n
```

Here *s* is the sample standard deviation and *t* comes from Student's t distribution. Because both strategies in a replication share a seed, the page also computes the **paired difference** (PM − RTF) for each replication and puts a confidence interval on that. The verdict reads "PM better" or "PM worse" only when that whole interval is on one side of zero.

---

## Assumptions and simplifications

- Material is a continuous flow, not individual parcels. This is accurate for high-volume conveyors and keeps the event count small.
- The first machine always has parcels to work on, and the last machine is never blocked.
- Buffers start half full.
- A machine ages whenever it is powered up, including while it is starved or blocked (time-based failures). Real equipment often ages only while running.
- Repairs and PM are **perfect**: the machine is as good as new afterward.
- Repair time is exponential, and PM duration is fixed.
- Technicians are identical, always on shift, and need no travel time.
- One PM interval applies to every machine.
- Costs are linear: no overtime, spare-part stockouts, or penalty contracts.

## Testing

Run the suite in Node:

```bash
node tests/tests.js
```

Or open `tests/index.html` in a browser. Every check compares the engine with a known formula or a hand-worked scenario:

| # | Test | What it proves |
|---|---|---|
| 1 | Priority queue | 5,000 events come out in time order; ties break by priority, then first scheduled |
| 2 | Seeded randomness | same seed gives the same sequence and the same full simulation; different seeds differ |
| 3 | Failure times | exponential mean, sd, P(X > mean) = e⁻¹, memoryless property, KS goodness of fit across 200 streams, Weibull mean, gamma function |
| 4 | Single machine | long-run availability matches **MTBF / (MTBF + MTTR)** within 0.4% for exponential and Weibull |
| 5 | Five in series | perfect machines give exactly rate × time; zero buffers give A⁵; buffers raise availability; every machine-hour is accounted for |
| 6 | Starvation | a scripted failure starves M2 for 4.5 h, M3 for 4.0 h, M4 for 3.5 h, and M5 for 3.0 h, exactly as hand-calculated |
| 7 | Technician queue | with 1 technician, the second simultaneous breakdown waits exactly 5 h; breakdowns jump ahead of earlier PM requests |
| 8 | PM scheduling | PM every 20 h gives exactly 4 jobs in 100 h; PM prevents a 30 h wear-out failure; no PM under run-to-failure |
| 9 | Costs | formula checked by hand ($44,250) and in a full run |
| 10 | Confidence intervals | hand-computed CI; t table; coverage of 4,000 intervals ≈ 95%; replications contain the theoretical availability |

Latest result:

```
PASS  1. Priority queue returns events in time order
PASS  2. Seeded random numbers are reproducible
PASS  3. Exponential and Weibull failure times have the right shape
PASS  4. Single machine: availability → MTBF / (MTBF + MTTR)
PASS  5. Five machines in series interact (not independent)
PASS  6. Upstream failure starves downstream after buffers drain
PASS  7. Repairs wait in line when all technicians are busy
PASS  8. Preventive maintenance is scheduled and renews machines
PASS  9. Cost model adds up
PASS  10. Monte Carlo 95% confidence intervals

10 of 10 test groups passed
```

A note on test 3: the first version ran a single KS test at the 5% level, and it failed on one seed. A KS test at 5% *should* reject a perfect generator 1 time in 20, so a single test was the wrong check. The suite now runs the KS test on 200 independent streams and checks that the rejection rate is near 5%. It measured 4.5%, and `Math.random` gives the same rate.

## Limitations

- **Time-based aging:** machines wear while starved or blocked, which slightly overstates failures for machines that sit idle a lot.
- **Perfect maintenance only:** no "as bad as old" minimal repair or partly effective PM.
- **One PM interval for all machines.** The Sorter, the least reliable machine, would benefit from its own shorter interval.
- **No shifts, travel time, or spare-part delays** for technicians.
- **Fixed machine layout:** five stations with built-in speed and reliability factors. They can be changed in `sim.js`, but not from the page.
- **No warm-up period is discarded.** Buffers start half full, which is close to steady state, so the bias is small.
- **The fluid model** does not track individual parcels, so it can't report time-in-system per parcel.

## Future improvements

- **Imperfect maintenance:** PM restores only part of a machine's life, for example using the Kijima virtual-age model.
- **Per-machine PM intervals** optimized together.
- **Condition-based maintenance:** service when a sensor reading crosses a threshold. This links to my ZoneGuard hardware project.
- **Lognormal repair times** and spare-parts inventory with lead times.
- **Shift schedules** and overtime cost for technicians.
- **Fitting distributions to real failure logs** (maximum-likelihood Weibull fit) and importing them from CSV.
- **A Web Worker** for very large Monte Carlo runs.

---

## License

MIT. Free to use and learn from.
