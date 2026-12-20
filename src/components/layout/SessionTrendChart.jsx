import React, { useMemo } from 'react';
import { formatTime } from '../../utils/timerStats';

const MAX_CHART_POINTS = 120;

function SessionTrendChart({ solves, height = 50 }) {
  const chartData = useMemo(() => {
    if (!Array.isArray(solves) || solves.length < 2) return null;

    const times = [];
    let min = Infinity;
    let max = -Infinity;
    // Iterate backwards (oldest to newest) without allocating a reversed copy
    for (let i = solves.length - 1; i >= 0; i--) {
      const s = solves[i];
      if (s && s.penalty !== 'DNF' && Number.isFinite(s.finalTime)) {
        const t = s.finalTime;
        times.push(t);
        if (t < min) min = t;
        if (t > max) max = t;
      }
    }

    if (times.length < 2) return null;

    // Downsample large sessions so SVG rendering stays instant
    let sampled = times;
    if (times.length > MAX_CHART_POINTS) {
      sampled = [];
      const step = (times.length - 1) / (MAX_CHART_POINTS - 1);
      for (let i = 0; i < MAX_CHART_POINTS; i++) {
        sampled.push(times[Math.round(i * step)]);
      }
    }

    const range = max - min || 1;
    const width = 280;
    const paddingX = 8;
    const paddingY = 6;
    const chartW = width - paddingX * 2;
    const chartH = height - paddingY * 2;

    const points = sampled.map((t, idx) => {
      const x = paddingX + (idx / (sampled.length - 1)) * chartW;
      const y = paddingY + chartH - ((t - min) / range) * chartH;
      return [x, y];
    });

    const pathData = `M ${points.map(([x, y]) => `${x},${y}`).join(' L ')}`;
    const areaData = `${pathData} L ${paddingX + chartW},${height} L ${paddingX},${height} Z`;
    const last = points[points.length - 1];

    return { width, min, max, pathData, areaData, lastX: last[0], lastY: last[1] };
  }, [solves, height]);

  if (!chartData) return null;

  return (
    <div className="session-trend-container">
      <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] mb-1 px-1">
        <span>Session Trend</span>
        <span>Min: {formatTime(chartData.min)} · Max: {formatTime(chartData.max)}</span>
      </div>
      <svg viewBox={`0 0 ${chartData.width} ${height}`} width="100%" height={height} className="overflow-visible">
        <defs>
          <linearGradient id="trend-gradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#ffffff" stopOpacity="0.12" />
            <stop offset="100%" stopColor="#ffffff" stopOpacity="0.0" />
          </linearGradient>
        </defs>
        <path d={chartData.areaData} fill="url(#trend-gradient)" />
        <path d={chartData.pathData} fill="none" stroke="rgba(255, 255, 255, 0.5)" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        <circle
          cx={chartData.lastX}
          cy={chartData.lastY}
          r="2.5"
          fill="#ededee"
          stroke="#13151b"
          strokeWidth="1.2"
        />
      </svg>
    </div>
  );
}

export default React.memo(SessionTrendChart);
