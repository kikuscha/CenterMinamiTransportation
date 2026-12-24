import type { TransitCategory, ViewMode } from '../types/transit';

export interface ViewThemeConfig {
  id: ViewMode;
  label: string;
  shortLabel: string;
  mapStyleUrl: string;
  canvasBgFallback: string;
  pitch: number;
  bearing: number;
  enable3DBuildings: boolean;
  colors: Record<TransitCategory, { stroke: string; core: string; glow: string }>;
  routeOpacity: { subway: number; bus: number };
  routeWidth: { subway: number; bus: number };
}

export const VIEW_THEMES: Record<ViewMode, ViewThemeConfig> = {
  daylight: {
    id: 'daylight',
    label: 'Minimal Daylight',
    shortLabel: '2D Daylight',
    mapStyleUrl:
      'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
    canvasBgFallback: '#F4F6F8',
    pitch: 0,
    bearing: 0,
    enable3DBuildings: false,
    colors: {
      'subway-blue': { stroke: '#0072BC', core: '#0072BC', glow: 'rgba(0,114,188,0.22)' },
      'subway-green': { stroke: '#00AC9A', core: '#00AC9A', glow: 'rgba(0,172,154,0.22)' },
      'bus-yokohama': { stroke: '#E06D1B', core: '#E06D1B', glow: 'rgba(224,109,27,0.20)' },
      'bus-tokyu': { stroke: '#C9365A', core: '#C9365A', glow: 'rgba(201,54,90,0.20)' },
    },
    routeOpacity: { subway: 0.90, bus: 0.62 },
    routeWidth: { subway: 4.1, bus: 2.1 },
  },
  topo3d: {
    id: 'topo3d',
    label: 'Topographic / 3D Tilt',
    shortLabel: '3D Tilt',
    mapStyleUrl: 'https://tiles.openfreemap.org/styles/positron',
    canvasBgFallback: '#ECE8E0',
    pitch: 56,
    bearing: -24,
    enable3DBuildings: true,
    colors: {
      'subway-blue': { stroke: '#0072BC', core: '#1EA7FD', glow: 'rgba(0,114,188,0.45)' },
      'subway-green': { stroke: '#009E8B', core: '#16D9BE', glow: 'rgba(0,172,154,0.45)' },
      'bus-yokohama': { stroke: '#D97706', core: '#F59E0B', glow: 'rgba(245,158,11,0.42)' },
      'bus-tokyu': { stroke: '#E11D48', core: '#FB7185', glow: 'rgba(225,29,72,0.40)' },
    },
    routeOpacity: { subway: 0.80, bus: 0.56 },
    routeWidth: { subway: 4.3, bus: 2.3 },
  },
};

export const CATEGORY_META: Record<
  TransitCategory,
  { labelEn: string; labelJa: string; short: string }
> = {
  'subway-blue': {
    labelEn: 'Subway Blue Line',
    labelJa: 'ブルーライン',
    short: 'Blue Line',
  },
  'subway-green': {
    labelEn: 'Subway Green Line',
    labelJa: 'グリーンライン',
    short: 'Green Line',
  },
  'bus-yokohama': {
    labelEn: 'Yokohama Municipal Bus',
    labelJa: '横浜市営バス',
    short: 'Municipal Bus',
  },
  'bus-tokyu': {
    labelEn: 'Tokyu Bus',
    labelJa: '東急バス',
    short: 'Tokyu Bus',
  },
};

export const SPEED_OPTIONS = [1, 10, 30, 60, 120] as const;
