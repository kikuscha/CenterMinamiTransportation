import React from 'react';
import { Map as MapIcon, Box, Maximize2, Crosshair, RotateCw } from 'lucide-react';
import type { ViewMode } from '../types/transit';

interface ViewModeBarProps {
  viewMode: ViewMode;
  onChangeViewMode: (mode: ViewMode) => void;
  onFitExtent: () => void;
  onFocusHub: () => void;
  onOrbit3D: () => void;
}

export const ViewModeBar: React.FC<ViewModeBarProps> = ({
  viewMode,
  onChangeViewMode,
  onFitExtent,
  onFocusHub,
  onOrbit3D,
}) => {
  return (
    <div className={`topbar topbar--${viewMode}`}>
      <div className="mode-toggle" role="tablist" aria-label="Map View Mode">
        <button
          role="tab"
          aria-selected={viewMode === 'daylight'}
          className={`mode-btn ${viewMode === 'daylight' ? 'is-active' : ''}`}
          onClick={() => onChangeViewMode('daylight')}
          title="Minimal Daylight 2D Transit Map (Press T to toggle)"
        >
          <MapIcon size={13} />
          <span>2D Daylight</span>
        </button>
        <button
          role="tab"
          aria-selected={viewMode === 'topo3d'}
          className={`mode-btn ${viewMode === 'topo3d' ? 'is-active' : ''}`}
          onClick={() => onChangeViewMode('topo3d')}
          title="Topographic 3D Tilt with Building Silhouettes (Press T to toggle)"
        >
          <Box size={13} />
          <span>3D Topographic</span>
        </button>
      </div>

      <div className="camera-actions">
        <button
          className="cam-btn"
          onClick={onFitExtent}
          title="Fit full Center Minami transit network extent"
        >
          <Maximize2 size={13} />
          <span>Full Extent</span>
        </button>
        <button
          className="cam-btn"
          onClick={onFocusHub}
          title="Zoom to Center Minami Station"
        >
          <Crosshair size={13} />
          <span>Center Minami</span>
        </button>
        {viewMode === 'topo3d' && (
          <button
            className="cam-btn"
            onClick={onOrbit3D}
            title="Rotate 3D perspective 45°"
          >
            <RotateCw size={13} />
            <span>Orbit 3D</span>
          </button>
        )}
      </div>
    </div>
  );
};
