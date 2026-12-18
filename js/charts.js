/*
 * charts.js — small dependency-free chart helpers.
 * Bar charts are plain HTML rows with percentage widths (crisp, responsive,
 * accessible). The sweep chart is SVG redrawn at its real width.
 */
(function (root) {
  'use strict';
  const CMS = (root.CMS = root.CMS || {});

  const esc = (value) =>
    String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /** Legend chips: [{ label, color }] */
  function legend(items) {
    return `<div class="mini-legend">${items
      .map((i) => `<span style="--c:${i.color}"><i></i>${esc(i.label)}</span>`)
      .join('')}</div>`;
  }

  /**
   * Horizontal bars, optionally stacked.
   * rows: [{ label, parts: [{ value, color, title }], text, sub, mark }]
   * max:  value that fills the full track
   */
  function bars(el, rows, { max, legendItems } = {}) {
    const top = max || Math.max(...rows.map((r) => r.parts.reduce((s, p) => s + p.value, 0)), 1e-9);
    el.innerHTML =
      `<div class="bars">${rows
        .map((row) => {
          if (row.gap) return '<div class="group-gap"></div>';
          const parts = row.parts
            .map((p) => {
              const w = Math.max(0, (p.value / top) * 100);
              return `<span style="width:${w}%;background:${p.color}" title="${esc(p.title || '')}"></span>`;
            })
            .join('');
          const mark = row.mark != null ? `<i class="mark" style="left:${(row.mark / top) * 100}%"></i>` : '';
          return `<div class="bar-row${row.sub ? ' sub' : ''}"><span class="bl" title="${esc(row.label)}">${esc(row.label)}</span><div class="track">${parts}${mark}</div><span class="bv">${esc(row.text ?? '')}</span></div>`;
        })
        .join('')}</div>` + (legendItems ? legend(legendItems) : '');
  }

  /**
   * Line chart in SVG, redrawn whenever its container is resized.
   * opts: { x: [...], series: [{ name, color, values, dashed }], xFormat, yFormat,
   *         xLabel, best: { x, y, label } }
   */
  function lineChart(el, opts) {
    el.innerHTML = `${opts.title ? `<h5>${esc(opts.title)}</h5>` : ''}<svg role="img" aria-label="${esc(opts.title || 'chart')}"></svg>${legend(
      opts.series.map((s) => ({ label: s.name, color: s.color }))
    )}`;
    const svg = el.querySelector('svg');
    const draw = () => {
      const width = svg.clientWidth || 600;
      const height = svg.clientHeight || 260;
      const pad = { l: 64, r: 14, t: 18, b: 38 };
      const all = opts.series.flatMap((s) => s.values).filter((v) => Number.isFinite(v));
      let yMin = Math.min(...all);
      let yMax = Math.max(...all);
      const span = yMax - yMin || Math.abs(yMax) || 1;
      yMin -= span * 0.08;
      yMax += span * 0.08;
      const xs = opts.x;
      const xMin = Math.min(...xs);
      const xMax = Math.max(...xs);
      const X = (v) => pad.l + ((v - xMin) / (xMax - xMin || 1)) * (width - pad.l - pad.r);
      const Y = (v) => pad.t + (1 - (v - yMin) / (yMax - yMin)) * (height - pad.t - pad.b);
      const yTicks = niceTicks(yMin, yMax, 5);
      const xTicks = xs.length <= 8 ? xs : xs.filter((_, i) => i % Math.ceil(xs.length / 8) === 0);
      const yFormat = opts.yFormat || ((v) => v.toFixed(0));
      const xFormat = opts.xFormat || ((v) => String(v));

      let out = '<g class="grid">';
      for (const t of yTicks) out += `<line x1="${pad.l}" x2="${width - pad.r}" y1="${Y(t)}" y2="${Y(t)}"/>`;
      out += '</g><g class="axis">';
      for (const t of yTicks) out += `<text x="${pad.l - 8}" y="${Y(t) + 4}" text-anchor="end">${esc(yFormat(t))}</text>`;
      for (const t of xTicks) out += `<text x="${X(t)}" y="${height - pad.b + 18}" text-anchor="middle">${esc(xFormat(t))}</text>`;
      if (opts.xLabel) out += `<text x="${(pad.l + width - pad.r) / 2}" y="${height - 4}" text-anchor="middle">${esc(opts.xLabel)}</text>`;
      out += '</g>';
      for (const s of opts.series) {
        const pts = s.values.map((v, i) => (Number.isFinite(v) ? `${X(xs[i])},${Y(v)}` : null)).filter(Boolean);
        out += `<polyline fill="none" stroke="${s.color}" stroke-width="2.2" ${s.dashed ? 'stroke-dasharray="6 5"' : ''} points="${pts.join(' ')}"/>`;
        if (!s.dashed) {
          s.values.forEach((v, i) => {
            if (Number.isFinite(v)) out += `<circle cx="${X(xs[i])}" cy="${Y(v)}" r="3" fill="${s.color}"><title>${esc(s.name)}: ${esc(xFormat(xs[i]))} → ${esc(yFormat(v))}</title></circle>`;
          });
        }
      }
      if (opts.best) {
        const bx = X(opts.best.x);
        const by = Y(opts.best.y);
        const anchor = bx > width * 0.7 ? 'end' : 'start';
        const dx = anchor === 'end' ? -10 : 10;
        out += `<circle cx="${bx}" cy="${by}" r="7" fill="none" stroke="var(--ink)" stroke-width="2"/>`;
        out += `<text class="lbl" x="${bx + dx}" y="${by + 22}" text-anchor="${anchor}" style="fill:var(--ink);paint-order:stroke;stroke:var(--panel);stroke-width:4px">${esc(opts.best.label)}</text>`;
      }
      svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
      svg.innerHTML = out;
    };
    draw();
    if (typeof ResizeObserver !== 'undefined') {
      if (el._chartObserver) el._chartObserver.disconnect();
      const observer = new ResizeObserver(draw);
      observer.observe(svg);
      el._chartObserver = observer;
    }
  }

  /** Round tick values (1, 2, 5 × 10^k steps). */
  function niceTicks(min, max, count) {
    const raw = (max - min) / count;
    const power = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) || raw;
    const ticks = [];
    for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(Number(v.toPrecision(12)));
    return ticks;
  }

  CMS.charts = { esc, legend, bars, lineChart, niceTicks };
})(typeof window !== 'undefined' ? window : globalThis);
