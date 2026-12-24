import React from 'react';
import type { ViewMode } from '../types/transit';

interface TimelineSparklineProps {
  density: number[];
  timeSec: number;
  viewMode: ViewMode;
  height?: number;
}

export const TimelineSparkline: React.FC<TimelineSparklineProps> = ({
  density,
  timeSec,
  viewMode,
  height = 18,
}) => {
  if (!density.length) return null;
  const maxVal = Math.max(1, ...density);
  const progressFrac = Math.max(0, Math.min(1, timeSec / 86400));
  const activeIdx = Math.min(
    density.length - 1,
    Math.floor(progressFrac * density.length)
  );

  return (
    <div className="sparkline-wrap" style={{ height }} aria-hidden="true">
      {density.map((val, idx) => {
        const hPct = Math.max(8, Math.round((val / maxVal) * 100));
        const isPast = idx <= activeIdx;
        const bg =
          viewMode === 'daylight'
            ? isPast
              ? 'rgba(0, 114, 188, 0.65)'
              : 'rgba(15, 23, 42, 0.10)'
            : isPast
            ? 'rgba(245, 158, 11, 0.82)'
            : 'rgba(255, 255, 255, 0.16)';
        return (
          <div
            key={idx}
            className="sparkline-bar"
            style={{ height: `${hPct}%`, background: bg }}
          />
        );
      })}
    </div>
  );
};
