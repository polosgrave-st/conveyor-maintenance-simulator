# Conveyor Maintenance Simulator

A simulation of a five-machine warehouse conveyor line (Induction, Merge, Sorter, Scan & Label, Outbound). Machines break down at random and technicians fix them. It answers one question: is it cheaper to fix machines when they break, or to service them on a schedule before they break?

**Live demo:** https://polosgrave-st.github.io/conveyor-maintenance-simulator

## What it shows
- Two maintenance plans, "fix when broken" and "scheduled service," run against the exact same breakdowns so the comparison is fair
- A live view of the line: machines turn red when broken, blue when being serviced, and yellow when they're stuck waiting on a neighbor
- Line uptime, packages shipped, packages lost, downtime, and total cost for each plan
- Monte Carlo runs (10 to 500 repeats) with 95% confidence intervals, to prove the result isn't luck
- A schedule finder that tries different service intervals and picks the cheapest one
- A crew-size comparison (1 to 6 technicians)

## What I found
With the default settings, over 100 runs of 12 weeks each:
- Scheduled service saved about **$852K** and raised line uptime from **71% to 84%**
- Breakdowns dropped from **123 to 52**
- The cheapest schedule was servicing every **30 hours**. Servicing more often wasted time and parts.
- When failures are pure random bad luck instead of wear-out, scheduled service **loses**. A freshly serviced machine is just as likely to break, so servicing early prevents nothing.

## How it works
It's a discrete-event simulation: instead of ticking minute by minute, the clock jumps straight to the next event, like a breakdown, a repair finishing, or a service coming due. Packages flow between machines on small buffers. When one machine stops, the buffers keep the line moving for a bit. If they run empty or fill up, the machines around it get stuck too.

Breakdowns follow a Weibull distribution (parts wear out) or an exponential one (pure bad luck). Both are scaled to the average time between failures (MTBF) you pick. Total cost = lost packages + repair parts + service parts + technician pay.

## Tests
Open `tests/index.html` or run `node tests/tests.js`. There are 10 test groups. They check the model against known answers, like single-machine uptime matching MTBF ÷ (MTBF + MTTR).

Built with plain HTML, CSS, and JavaScript. No libraries.
