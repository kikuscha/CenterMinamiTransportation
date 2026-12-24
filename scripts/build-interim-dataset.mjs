import fs from 'node:fs/promises';
import path from 'node:path';
import {
  haversineMeters,
  loadGeometryCache,
  queryOverpass,
  roundCoord,
  routeAlongRoadsOSRM,
  saveGeometryCache,
  simplifyPolyline,
  stitchWaysBetween,
  trimPolyline,
} from './lib/osmGeometry.mjs';

const ROOT = process.cwd();
const CACHE_PATH = path.join(ROOT, 'data', 'cache', 'osm-geometries.json');
const OUT_DIR = path.join(ROOT, 'public', 'data');

const CENTER_MINAMI_COORD = [139.5735, 35.545];

/** Authentic station & local bus stop catalog (Blue Line cut off at Shin-Yokohama B25) */
const RAW_STOPS = [
  // Central Hub
  {
    id: 'center-minami',
    nameJa: 'センター南駅',
    nameEn: 'Center Minami',
    code: 'B29 / G04',
    coord: [139.5735, 35.545],
    isHub: true,
  },
  // Subway Blue Line (B32 Azamino ↔ B25 Shin-Yokohama — cut off at Shin-Yokohama per user spec)
  { id: 'azamino', nameJa: 'あざみ野駅', nameEn: 'Azamino', code: 'B32', coord: [139.5535, 35.5685] },
  { id: 'nakagawa', nameJa: '中川駅', nameEn: 'Nakagawa', code: 'B31', coord: [139.5698, 35.5618] },
  { id: 'center-kita', nameJa: 'センター北駅', nameEn: 'Center Kita', code: 'B30 / G05', coord: [139.5778, 35.5533] },
  { id: 'nakamachidai', nameJa: '仲町台駅', nameEn: 'Nakamachidai', code: 'B28', coord: [139.589, 35.5356] },
  { id: 'nippa', nameJa: '新羽駅', nameEn: 'Nippa', code: 'B27', coord: [139.6114, 35.5249] },
  { id: 'kita-shinyokohama', nameJa: '北新横浜駅', nameEn: 'Kita-Shin-Yokohama', code: 'B26', coord: [139.6156, 35.515] },
  { id: 'shinyokohama', nameJa: '新横浜駅', nameEn: 'Shin-Yokohama', code: 'B25', coord: [139.6176, 35.5074] },

  // Subway Green Line (G01 Nakayama ↔ G10 Hiyoshi)
  { id: 'nakayama', nameJa: '中山駅', nameEn: 'Nakayama', code: 'G01', coord: [139.5396, 35.5146] },
  { id: 'kawawacho', nameJa: '川和町駅', nameEn: 'Kawawacho', code: 'G02', coord: [139.5517, 35.5266] },
  { id: 'tsuzuki-fureai', nameJa: '都筑ふれあいの丘駅', nameEn: 'Tsuzuki-Fureainooka', code: 'G03', coord: [139.5637, 35.5378] },
  { id: 'kita-yamata', nameJa: '北山田駅', nameEn: 'Kita-Yamata', code: 'G06', coord: [139.5931, 35.5608] },
  { id: 'higashi-yamata', nameJa: '東山田駅', nameEn: 'Higashi-Yamata', code: 'G07', coord: [139.6033, 35.5542] },
  { id: 'takata', nameJa: '高田駅', nameEn: 'Takata', code: 'G08', coord: [139.6157, 35.5493] },
  { id: 'hiyoshi-honcho', nameJa: '日吉本町駅', nameEn: 'Hiyoshi-Honcho', code: 'G09', coord: [139.6317, 35.5498] },
  { id: 'hiyoshi', nameJa: '日吉駅', nameEn: 'Hiyoshi', code: 'G10', coord: [139.6467, 35.5535] },

  // Local bus stops around Tsuzuki Ward & neighboring transit hubs
  { id: 'tsuzuki-ward', nameJa: '都筑区総合庁舎', nameEn: 'Tsuzuki Ward Office', coord: [139.5706, 35.5446] },
  { id: 'chigasaki-minami', nameJa: '茅ケ崎南', nameEn: 'Chigasaki-Minami', coord: [139.5748, 35.5382] },
  { id: 'chigasaki-higashi', nameJa: '茅ケ崎東', nameEn: 'Chigasaki-Higashi', coord: [139.5818, 35.5405] },
  { id: 'shimizu', nameJa: '清水', nameEn: 'Shimizu', coord: [139.5682, 35.5305] },
  { id: 'saedo', nameJa: '佐江戸', nameEn: 'Saedo', coord: [139.5568, 35.5218] },
  { id: 'hiradai', nameJa: '平台', nameEn: 'Hiradai', coord: [139.5635, 35.5322] },
  { id: 'ishibashi', nameJa: '石橋', nameEn: 'Ishibashi', coord: [139.5778, 35.5262] },
  { id: 'sasayama', nameJa: '笹山団地中央', nameEn: 'Sasayama Danchi', coord: [139.5742, 35.5125] },
  { id: 'edaminami', nameJa: '荏田南', nameEn: 'Edaminami', coord: [139.5612, 35.5476] },
  { id: 'eda-station', nameJa: '江田駅', nameEn: 'Eda Station', coord: [139.5515, 35.5582] },
  { id: 'kuzugaya', nameJa: '葛が谷', nameEn: 'Kuzugaya', coord: [139.5585, 35.5425] },
  { id: 'edanishi', nameJa: '荏田西', nameEn: 'Edanishi', coord: [139.5495, 35.5488] },
  { id: 'ichigao', nameJa: '市が尾駅', nameEn: 'Ichigao Station', coord: [139.5414, 35.5516] },
  { id: 'hayabuchi', nameJa: '早渕', nameEn: 'Hayabuchi', coord: [139.5912, 35.5446] },
  { id: 'kachida', nameJa: '勝田', nameEn: 'Kachida', coord: [139.5988, 35.5422] },
  { id: 'tsunashima', nameJa: '綱島駅', nameEn: 'Tsunashima Station', coord: [139.6348, 35.537] },
  { id: 'int-pool', nameJa: '国際プール正門前', nameEn: 'Int. Swimming Pool', coord: [139.5985, 35.5628] },
  { id: 'higashi-yamata-depot', nameJa: '東山田営業所', nameEn: 'Higashi-Yamata Depot', coord: [139.6075, 35.5612] },
  { id: 'ushikubo', nameJa: '牛久保', nameEn: 'Ushikubo', coord: [139.5786, 35.5632] },
  { id: 'sumiregaoka', nameJa: 'すみれが丘', nameEn: 'Sumiregaoka', coord: [139.5762, 35.5712] },
  { id: 'saginuma', nameJa: '鷺沼駅', nameEn: 'Saginuma Station', coord: [139.5732, 35.5797] },
  { id: 'kawawa-higashi', nameJa: '川和台', nameEn: 'Kawawadai', coord: [139.5568, 35.5364] },
];

const ROUTE_SEEDS = [
  {
    id: 'subway-blue',
    code: 'B',
    nameJa: '横浜市営地下鉄ブルーライン',
    nameEn: 'Subway Blue Line (Azamino – Shin-Yokohama)',
    operatorJa: '横浜市交通局',
    operatorEn: 'Yokohama Municipal Subway',
    category: 'subway-blue',
    geometryMode: 'osm-subway-blue',
    stops: [
      { stopId: 'azamino', offsetSec: 0, dwellSec: 35 },
      { stopId: 'nakagawa', offsetSec: 150, dwellSec: 25 },
      { stopId: 'center-kita', offsetSec: 290, dwellSec: 30 },
      { stopId: 'center-minami', offsetSec: 410, dwellSec: 35 },
      { stopId: 'nakamachidai', offsetSec: 580, dwellSec: 25 },
      { stopId: 'nippa', offsetSec: 760, dwellSec: 30 },
      { stopId: 'kita-shinyokohama', offsetSec: 890, dwellSec: 25 },
      { stopId: 'shinyokohama', offsetSec: 1030, dwellSec: 40 },
    ],
    headsignForwardJa: '新横浜・湘南台方面',
    headsignForwardEn: 'Shin-Yokohama / Shonandai',
    headsignReverseJa: 'あざみ野方面',
    headsignReverseEn: 'Azamino',
    bidirectional: true,
    phaseOffsetMin: 1,
    schedule: {
      weekday: [
        { startHour: 5.15, endHour: 7, intervalMin: 7.5 },
        { startHour: 7, endHour: 9.25, intervalMin: 4.5 },
        { startHour: 9.25, endHour: 17, intervalMin: 7.5 },
        { startHour: 17, endHour: 20.5, intervalMin: 5 },
        { startHour: 20.5, endHour: 23.9, intervalMin: 9 },
      ],
      saturday: [
        { startHour: 5.25, endHour: 8, intervalMin: 9 },
        { startHour: 8, endHour: 20, intervalMin: 7.5 },
        { startHour: 20, endHour: 23.9, intervalMin: 10 },
      ],
      holiday: [
        { startHour: 5.35, endHour: 8.5, intervalMin: 10 },
        { startHour: 8.5, endHour: 19.5, intervalMin: 8 },
        { startHour: 19.5, endHour: 23.7, intervalMin: 11 },
      ],
    },
  },
  {
    id: 'subway-green',
    code: 'G',
    nameJa: '横浜市営地下鉄グリーンライン',
    nameEn: 'Subway Green Line (Nakayama – Hiyoshi)',
    operatorJa: '横浜市交通局',
    operatorEn: 'Yokohama Municipal Subway',
    category: 'subway-green',
    geometryMode: 'osm-subway-green',
    stops: [
      { stopId: 'nakayama', offsetSec: 0, dwellSec: 35 },
      { stopId: 'kawawacho', offsetSec: 150, dwellSec: 25 },
      { stopId: 'tsuzuki-fureai', offsetSec: 290, dwellSec: 25 },
      { stopId: 'center-minami', offsetSec: 420, dwellSec: 35 },
      { stopId: 'center-kita', offsetSec: 530, dwellSec: 30 },
      { stopId: 'kita-yamata', offsetSec: 680, dwellSec: 25 },
      { stopId: 'higashi-yamata', offsetSec: 810, dwellSec: 25 },
      { stopId: 'takata', offsetSec: 940, dwellSec: 25 },
      { stopId: 'hiyoshi-honcho', offsetSec: 1080, dwellSec: 25 },
      { stopId: 'hiyoshi', offsetSec: 1230, dwellSec: 40 },
    ],
    headsignForwardJa: '日吉方面',
    headsignForwardEn: 'Hiyoshi',
    headsignReverseJa: '中山方面',
    headsignReverseEn: 'Nakayama',
    bidirectional: true,
    phaseOffsetMin: 2.5,
    schedule: {
      weekday: [
        { startHour: 5.2, endHour: 7, intervalMin: 8 },
        { startHour: 7, endHour: 9.25, intervalMin: 4 },
        { startHour: 9.25, endHour: 17, intervalMin: 7.5 },
        { startHour: 17, endHour: 20.5, intervalMin: 5 },
        { startHour: 20.5, endHour: 23.95, intervalMin: 9 },
      ],
      saturday: [
        { startHour: 5.3, endHour: 8, intervalMin: 9 },
        { startHour: 8, endHour: 20, intervalMin: 7.5 },
        { startHour: 20, endHour: 23.85, intervalMin: 10 },
      ],
      holiday: [
        { startHour: 5.45, endHour: 8.5, intervalMin: 10 },
        { startHour: 8.5, endHour: 19.5, intervalMin: 8.5 },
        { startHour: 19.5, endHour: 23.65, intervalMin: 11 },
      ],
    },
  },
  {
    id: 'ybus-73',
    code: '73',
    nameJa: '市営バス 73系統',
    nameEn: 'Municipal Bus 73',
    operatorJa: '横浜市営バス',
    operatorEn: 'Yokohama Municipal Bus',
    category: 'bus-yokohama',
    geometryMode: 'osrm-road',
    stops: [
      { stopId: 'center-minami', offsetSec: 0, dwellSec: 30, shapeDistFraction: 0 },
      { stopId: 'chigasaki-minami', offsetSec: 210, dwellSec: 20, shapeDistFraction: 0.14 },
      { stopId: 'shimizu', offsetSec: 420, dwellSec: 20, shapeDistFraction: 0.28 },
      { stopId: 'saedo', offsetSec: 650, dwellSec: 25, shapeDistFraction: 0.45 },
      { stopId: 'kawawacho', offsetSec: 840, dwellSec: 25, shapeDistFraction: 0.58 },
      { stopId: 'tsuzuki-fureai', offsetSec: 1080, dwellSec: 20, shapeDistFraction: 0.78 },
      { stopId: 'tsuzuki-ward', offsetSec: 1260, dwellSec: 20, shapeDistFraction: 0.93 },
      { stopId: 'center-minami', offsetSec: 1380, dwellSec: 30, shapeDistFraction: 1.0 },
    ],
    headsignForwardJa: '佐江戸・川和町循環',
    headsignForwardEn: 'Saedo / Kawawacho Loop',
    headsignReverseJa: 'センター南駅',
    headsignReverseEn: 'Center Minami Sta.',
    bidirectional: false,
    phaseOffsetMin: 3,
    schedule: {
      weekday: [
        { startHour: 6, endHour: 9, intervalMin: 12 },
        { startHour: 9, endHour: 17, intervalMin: 18 },
        { startHour: 17, endHour: 21.5, intervalMin: 14 },
        { startHour: 21.5, endHour: 23, intervalMin: 24 },
      ],
      saturday: [
        { startHour: 6.5, endHour: 21, intervalMin: 20 },
        { startHour: 21, endHour: 22.8, intervalMin: 30 },
      ],
      holiday: [
        { startHour: 7, endHour: 20.5, intervalMin: 24 },
        { startHour: 20.5, endHour: 22.5, intervalMin: 35 },
      ],
    },
  },
  {
    id: 'ybus-80',
    code: '80',
    nameJa: '市営バス 80系統',
    nameEn: 'Municipal Bus 80',
    operatorJa: '横浜市営バス',
    operatorEn: 'Yokohama Municipal Bus',
    category: 'bus-yokohama',
    geometryMode: 'osrm-road',
    stops: [
      { stopId: 'center-minami', offsetSec: 0, dwellSec: 30 },
      { stopId: 'tsuzuki-ward', offsetSec: 120, dwellSec: 20 },
      { stopId: 'hiradai', offsetSec: 420, dwellSec: 20 },
      { stopId: 'saedo', offsetSec: 690, dwellSec: 25 },
      { stopId: 'nakayama', offsetSec: 1020, dwellSec: 30 },
    ],
    headsignForwardJa: '中山駅北口（平台経由）',
    headsignForwardEn: 'Nakayama Sta. (via Hiradai)',
    headsignReverseJa: 'センター南駅',
    headsignReverseEn: 'Center Minami Sta.',
    bidirectional: true,
    phaseOffsetMin: 6,
    schedule: {
      weekday: [
        { startHour: 6, endHour: 9, intervalMin: 12 },
        { startHour: 9, endHour: 17, intervalMin: 20 },
        { startHour: 17, endHour: 21, intervalMin: 14 },
        { startHour: 21, endHour: 23, intervalMin: 25 },
      ],
      saturday: [{ startHour: 6.5, endHour: 22.5, intervalMin: 20 }],
      holiday: [{ startHour: 7, endHour: 22, intervalMin: 25 }],
    },
  },
  {
    id: 'ybus-124',
    code: '124',
    nameJa: '市営バス 124系統',
    nameEn: 'Municipal Bus 124',
    operatorJa: '横浜市営バス',
    operatorEn: 'Yokohama Municipal Bus',
    category: 'bus-yokohama',
    geometryMode: 'osrm-road',
    stops: [
      { stopId: 'center-minami', offsetSec: 0, dwellSec: 30 },
      { stopId: 'chigasaki-minami', offsetSec: 240, dwellSec: 20 },
      { stopId: 'ishibashi', offsetSec: 540, dwellSec: 20 },
      { stopId: 'sasayama', offsetSec: 900, dwellSec: 30 },
    ],
    headsignForwardJa: '笹山団地中央・緑車庫前',
    headsignForwardEn: 'Sasayama Danchi',
    headsignReverseJa: 'センター南駅',
    headsignReverseEn: 'Center Minami Sta.',
    bidirectional: true,
    phaseOffsetMin: 4,
    schedule: {
      weekday: [
        { startHour: 6, endHour: 9, intervalMin: 15 },
        { startHour: 9, endHour: 17, intervalMin: 22 },
        { startHour: 17, endHour: 21.5, intervalMin: 16 },
        { startHour: 21.5, endHour: 23, intervalMin: 28 },
      ],
      saturday: [{ startHour: 6.5, endHour: 22.5, intervalMin: 24 }],
      holiday: [{ startHour: 7, endHour: 22, intervalMin: 30 }],
    },
  },
  {
    id: 'ybus-302',
    code: '302',
    nameJa: '市営バス 302系統',
    nameEn: 'Municipal Bus 302',
    operatorJa: '横浜市営バス',
    operatorEn: 'Yokohama Municipal Bus',
    category: 'bus-yokohama',
    geometryMode: 'osrm-road',
    stops: [
      { stopId: 'center-minami', offsetSec: 0, dwellSec: 30 },
      { stopId: 'center-kita', offsetSec: 260, dwellSec: 25 },
      { stopId: 'higashi-yamata', offsetSec: 690, dwellSec: 25 },
      { stopId: 'kachida', offsetSec: 960, dwellSec: 20 },
      { stopId: 'nakamachidai', offsetSec: 1200, dwellSec: 30 },
    ],
    headsignForwardJa: '仲町台駅（東山田駅経由）',
    headsignForwardEn: 'Nakamachidai (via Higashi-Yamata)',
    headsignReverseJa: 'センター南駅',
    headsignReverseEn: 'Center Minami Sta.',
    bidirectional: true,
    phaseOffsetMin: 8,
    schedule: {
      weekday: [
        { startHour: 6.2, endHour: 9, intervalMin: 14 },
        { startHour: 9, endHour: 17, intervalMin: 20 },
        { startHour: 17, endHour: 21.5, intervalMin: 15 },
      ],
      saturday: [{ startHour: 6.8, endHour: 22, intervalMin: 22 }],
      holiday: [{ startHour: 7.2, endHour: 21.5, intervalMin: 28 }],
    },
  },
  {
    id: 'ybus-304',
    code: '304',
    nameJa: '市営バス 304系統',
    nameEn: 'Municipal Bus 304',
    operatorJa: '横浜市営バス',
    operatorEn: 'Yokohama Municipal Bus',
    category: 'bus-yokohama',
    geometryMode: 'osrm-road',
    stops: [
      { stopId: 'center-minami', offsetSec: 0, dwellSec: 25 },
      { stopId: 'edaminami', offsetSec: 280, dwellSec: 20 },
      { stopId: 'eda-station', offsetSec: 640, dwellSec: 30 },
    ],
    headsignForwardJa: '江田駅',
    headsignForwardEn: 'Eda Station',
    headsignReverseJa: 'センター南駅',
    headsignReverseEn: 'Center Minami Sta.',
    bidirectional: true,
    phaseOffsetMin: 2,
    schedule: {
      weekday: [
        { startHour: 6, endHour: 9.5, intervalMin: 12 },
        { startHour: 9.5, endHour: 17, intervalMin: 18 },
        { startHour: 17, endHour: 22, intervalMin: 14 },
      ],
      saturday: [{ startHour: 6.5, endHour: 22, intervalMin: 20 }],
      holiday: [{ startHour: 7, endHour: 21.5, intervalMin: 24 }],
    },
  },
  {
    id: 'ybus-306',
    code: '306',
    nameJa: '市営バス 306系統',
    nameEn: 'Municipal Bus 306',
    operatorJa: '横浜市営バス',
    operatorEn: 'Yokohama Municipal Bus',
    category: 'bus-yokohama',
    geometryMode: 'osrm-road',
    stops: [
      { stopId: 'center-minami', offsetSec: 0, dwellSec: 25 },
      { stopId: 'kuzugaya', offsetSec: 300, dwellSec: 20 },
      { stopId: 'edanishi', offsetSec: 580, dwellSec: 20 },
      { stopId: 'ichigao', offsetSec: 840, dwellSec: 30 },
    ],
    headsignForwardJa: '市が尾駅',
    headsignForwardEn: 'Ichigao Station',
    headsignReverseJa: 'センター南駅',
    headsignReverseEn: 'Center Minami Sta.',
    bidirectional: true,
    phaseOffsetMin: 7,
    schedule: {
      weekday: [
        { startHour: 6, endHour: 9, intervalMin: 11 },
        { startHour: 9, endHour: 17, intervalMin: 16 },
        { startHour: 17, endHour: 22, intervalMin: 12 },
      ],
      saturday: [{ startHour: 6.5, endHour: 22, intervalMin: 18 }],
      holiday: [{ startHour: 7, endHour: 21.5, intervalMin: 22 }],
    },
  },
  {
    id: 'ybus-318',
    code: '318',
    nameJa: '市営バス 318系統',
    nameEn: 'Municipal Bus 318',
    operatorJa: '横浜市営バス',
    operatorEn: 'Yokohama Municipal Bus',
    category: 'bus-yokohama',
    geometryMode: 'osrm-road',
    stops: [
      { stopId: 'center-minami', offsetSec: 0, dwellSec: 25 },
      { stopId: 'chigasaki-higashi', offsetSec: 240, dwellSec: 20 },
      { stopId: 'nakamachidai', offsetSec: 480, dwellSec: 30 },
    ],
    headsignForwardJa: '仲町台駅',
    headsignForwardEn: 'Nakamachidai Station',
    headsignReverseJa: 'センター南駅',
    headsignReverseEn: 'Center Minami Sta.',
    bidirectional: true,
    phaseOffsetMin: 5,
    schedule: {
      weekday: [
        { startHour: 6.5, endHour: 9.5, intervalMin: 14 },
        { startHour: 9.5, endHour: 17.5, intervalMin: 22 },
        { startHour: 17.5, endHour: 21.5, intervalMin: 15 },
      ],
      saturday: [{ startHour: 7, endHour: 21, intervalMin: 25 }],
      holiday: [{ startHour: 7.5, endHour: 20.5, intervalMin: 30 }],
    },
  },
  {
    id: 'tokyu-tsuna45',
    code: '綱45',
    nameJa: '東急バス 綱45系統',
    nameEn: 'Tokyu Bus Tsuna-45',
    operatorJa: '東急バス',
    operatorEn: 'Tokyu Bus',
    category: 'bus-tokyu',
    geometryMode: 'osrm-road',
    stops: [
      { stopId: 'eda-station', offsetSec: 0, dwellSec: 30 },
      { stopId: 'edaminami', offsetSec: 280, dwellSec: 20 },
      { stopId: 'center-minami', offsetSec: 580, dwellSec: 35 },
      { stopId: 'hayabuchi', offsetSec: 940, dwellSec: 20 },
      { stopId: 'takata', offsetSec: 1320, dwellSec: 25 },
      { stopId: 'tsunashima', offsetSec: 1740, dwellSec: 35 },
    ],
    headsignForwardJa: '綱島駅（高田駅前経由）',
    headsignForwardEn: 'Tsunashima Sta. (via Takata)',
    headsignReverseJa: '江田駅（センター南経由）',
    headsignReverseEn: 'Eda Sta. (via Center Minami)',
    bidirectional: true,
    phaseOffsetMin: 2,
    schedule: {
      weekday: [
        { startHour: 5.8, endHour: 9, intervalMin: 11 },
        { startHour: 9, endHour: 17, intervalMin: 16 },
        { startHour: 17, endHour: 21.5, intervalMin: 12 },
        { startHour: 21.5, endHour: 23.2, intervalMin: 22 },
      ],
      saturday: [{ startHour: 6.2, endHour: 22.8, intervalMin: 18 }],
      holiday: [{ startHour: 6.8, endHour: 22.5, intervalMin: 22 }],
    },
  },
  {
    id: 'tokyu-minami61',
    code: '南61',
    nameJa: '東急バス 南61系統',
    nameEn: 'Tokyu Bus Minami-61',
    operatorJa: '東急バス',
    operatorEn: 'Tokyu Bus',
    category: 'bus-tokyu',
    geometryMode: 'osrm-road',
    stops: [
      { stopId: 'center-minami', offsetSec: 0, dwellSec: 25 },
      { stopId: 'kawawa-higashi', offsetSec: 340, dwellSec: 20 },
      { stopId: 'kawawacho', offsetSec: 600, dwellSec: 25 },
      { stopId: 'nakayama', offsetSec: 960, dwellSec: 30 },
    ],
    headsignForwardJa: '中山駅北口（川和町駅経由）',
    headsignForwardEn: 'Nakayama Sta. (via Kawawacho)',
    headsignReverseJa: 'センター南駅',
    headsignReverseEn: 'Center Minami Sta.',
    bidirectional: true,
    phaseOffsetMin: 9,
    schedule: {
      weekday: [
        { startHour: 6.2, endHour: 9, intervalMin: 15 },
        { startHour: 9, endHour: 17, intervalMin: 24 },
        { startHour: 17, endHour: 21.5, intervalMin: 16 },
      ],
      saturday: [{ startHour: 6.8, endHour: 21.5, intervalMin: 25 }],
      holiday: [{ startHour: 7.2, endHour: 21, intervalMin: 30 }],
    },
  },
  {
    id: 'tokyu-minami31',
    code: '南31',
    nameJa: '東急バス 南31系統',
    nameEn: 'Tokyu Bus Minami-31',
    operatorJa: '東急バス',
    operatorEn: 'Tokyu Bus',
    category: 'bus-tokyu',
    geometryMode: 'osrm-road',
    stops: [
      { stopId: 'center-minami', offsetSec: 0, dwellSec: 25 },
      { stopId: 'center-kita', offsetSec: 240, dwellSec: 25 },
      { stopId: 'kita-yamata', offsetSec: 560, dwellSec: 20 },
      { stopId: 'int-pool', offsetSec: 740, dwellSec: 20 },
      { stopId: 'higashi-yamata-depot', offsetSec: 940, dwellSec: 30 },
    ],
    headsignForwardJa: '東山田営業所（国際プール経由）',
    headsignForwardEn: 'Higashi-Yamata Depot',
    headsignReverseJa: 'センター南駅',
    headsignReverseEn: 'Center Minami Sta.',
    bidirectional: true,
    phaseOffsetMin: 4.5,
    schedule: {
      weekday: [
        { startHour: 6, endHour: 9.5, intervalMin: 12 },
        { startHour: 9.5, endHour: 17, intervalMin: 18 },
        { startHour: 17, endHour: 22, intervalMin: 14 },
      ],
      saturday: [{ startHour: 6.5, endHour: 22, intervalMin: 20 }],
      holiday: [{ startHour: 7, endHour: 21.5, intervalMin: 24 }],
    },
  },
  {
    id: 'tokyu-sagi04',
    code: '鷺04',
    nameJa: '東急バス 鷺04系統',
    nameEn: 'Tokyu Bus Sagi-04',
    operatorJa: '東急バス',
    operatorEn: 'Tokyu Bus',
    category: 'bus-tokyu',
    geometryMode: 'osrm-road',
    stops: [
      { stopId: 'center-minami', offsetSec: 0, dwellSec: 25 },
      { stopId: 'center-kita', offsetSec: 240, dwellSec: 25 },
      { stopId: 'ushikubo', offsetSec: 480, dwellSec: 20 },
      { stopId: 'sumiregaoka', offsetSec: 720, dwellSec: 20 },
      { stopId: 'saginuma', offsetSec: 980, dwellSec: 30 },
    ],
    headsignForwardJa: '鷺沼駅（すみれが丘経由）',
    headsignForwardEn: 'Saginuma Sta. (via Sumiregaoka)',
    headsignReverseJa: 'センター南駅',
    headsignReverseEn: 'Center Minami Sta.',
    bidirectional: true,
    phaseOffsetMin: 11,
    schedule: {
      weekday: [
        { startHour: 6.2, endHour: 9, intervalMin: 16 },
        { startHour: 9, endHour: 17, intervalMin: 26 },
        { startHour: 17, endHour: 21.5, intervalMin: 18 },
      ],
      saturday: [{ startHour: 7, endHour: 21, intervalMin: 28 }],
      holiday: [{ startHour: 7.5, endHour: 20.5, intervalMin: 34 }],
    },
  },
];

function computePolylineCumDist(coords) {
  const cum = [0];
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += haversineMeters(coords[i - 1], coords[i]);
    cum.push(total);
  }
  return { cum, total };
}

function projectOntoLine(pt, coords, cum) {
  let bestSq = Infinity;
  let bestAlong = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const [ax, ay] = coords[i];
    const [bx, by] = coords[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq > 0 ? Math.max(0, Math.min(1, ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / lenSq)) : 0;
    const px = ax + t * dx;
    const py = ay + t * dy;
    const dSq = (pt[0] - px) ** 2 + (pt[1] - py) ** 2;
    if (dSq < bestSq) {
      bestSq = dSq;
      bestAlong = cum[i] + t * (cum[i + 1] - cum[i]);
    }
  }
  return bestAlong;
}

function smoothCatmullRom(points, subdivisions = 4) {
  if (points.length <= 2) return points;
  const out = [];
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    for (let s = 0; s < subdivisions; s++) {
      const t = s / subdivisions;
      const t2 = t * t;
      const t3 = t2 * t;
      const lng =
        0.5 *
        (2 * p1[0] +
          (-p0[0] + p2[0]) * t +
          (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
          (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3);
      const lat =
        0.5 *
        (2 * p1[1] +
          (-p0[1] + p2[1]) * t +
          (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
          (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
      out.push(roundCoord([lng, lat]));
    }
  }
  out.push(roundCoord(points[points.length - 1]));
  return out;
}

const BLUE_LINE_CURVED_CORRIDOR = smoothCatmullRom([
  [139.5535, 35.5685], // Azamino B32
  [139.5618, 35.5655],
  [139.5698, 35.5618], // Nakagawa B31
  [139.5754, 35.5578],
  [139.5778, 35.5533], // Center Kita B30
  [139.5762, 35.5488],
  [139.5735, 35.5450], // Center Minami B29
  [139.5795, 35.5405],
  [139.5890, 35.5356], // Nakamachidai B28
  [139.6002, 35.5304],
  [139.6114, 35.5249], // Nippa B27
  [139.6145, 35.5198],
  [139.6156, 35.5150], // Kita-Shin-Yokohama B26
  [139.6168, 35.5112],
  [139.6176, 35.5074], // Shin-Yokohama B25 (cutoff)
]);

const GREEN_LINE_CURVED_CORRIDOR = smoothCatmullRom([
  [139.5396, 35.5146], // Nakayama G01
  [139.5455, 35.5205],
  [139.5517, 35.5266], // Kawawacho G02
  [139.5578, 35.5326],
  [139.5637, 35.5378], // Tsuzuki-Fureainooka G03
  [139.5688, 35.5418],
  [139.5735, 35.5450], // Center Minami G04
  [139.5764, 35.5490],
  [139.5778, 35.5533], // Center Kita G05
  [139.5852, 35.5582],
  [139.5931, 35.5608], // Kita-Yamata G06
  [139.5988, 35.5580],
  [139.6033, 35.5542], // Higashi-Yamata G07
  [139.6095, 35.5512],
  [139.6157, 35.5493], // Takata G08
  [139.6238, 35.5490],
  [139.6317, 35.5498], // Hiyoshi-Honcho G09
  [139.6395, 35.5516],
  [139.6467, 35.5535], // Hiyoshi G10
]);

const TRY_OVERPASS = process.argv.includes('--refresh-osm');

async function fetchOsmSubwayLine(lineKey, nameRegex, startCoord, endCoord, fallbackCoords, cache) {
  if (cache[lineKey]?.length >= 2 && !TRY_OVERPASS) {
    console.log(`[cache] ${lineKey} (${cache[lineKey].length} pts)`);
    return cache[lineKey];
  }

  if (!TRY_OVERPASS) {
    console.log(`[track] Using curved rail alignment for ${lineKey} (${fallbackCoords.length} pts)`);
    return fallbackCoords;
  }

  console.log(`[Overpass] Fetching real OSM track geometry for ${lineKey}...`);
  const query = `[out:json][timeout:15];way["railway"="subway"](35.502,139.532,35.575,139.654);out geom;`;

  try {
    const data = await queryOverpass(query);
    const re = new RegExp(nameRegex, 'i');
    const ways = (data.elements || []).filter((el) => {
      if (el.type !== 'way' || !Array.isArray(el.geometry)) return false;
      const tags = el.tags || {};
      const label = `${tags.name || ''} ${tags['name:en'] || ''} ${tags.line || ''} ${tags.operator || ''}`;
      return re.test(label);
    });
    if (ways.length > 0) {
      const stitched = stitchWaysBetween(ways, startCoord, endCoord);
      const trimmed = trimPolyline(stitched, startCoord, endCoord);
      if (trimmed.length >= 6) {
        const clean = simplifyPolyline(trimmed, 0.00003);
        const startErr = haversineMeters(clean[0], startCoord);
        const endErr = haversineMeters(clean[clean.length - 1], endCoord);
        if (startErr < 800 && endErr < 800) {
          cache[lineKey] = clean;
          console.log(`[Overpass] ✓ ${lineKey}: ${clean.length} real track vertices`);
          return clean;
        }
      }
    }
  } catch (err) {
    console.warn(`[Overpass] ${lineKey} failed: ${err.message}`);
  }

  return fallbackCoords;
}

async function main() {
  const cache = await loadGeometryCache(CACHE_PATH);
  const stopsMap = {};
  for (const raw of RAW_STOPS) {
    stopsMap[raw.id] = {
      ...raw,
      categories: [],
      routeIds: [],
    };
  }

  const routes = {};
  const tripsByDay = {
    weekday: [],
    saturday: [],
    holiday: [],
  };

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  for (const seed of ROUTE_SEEDS) {
    const stopCoords = seed.stops.map((s) => stopsMap[s.stopId].coord);
    let coordinates;

    if (seed.geometryMode === 'osm-subway-blue') {
      coordinates = await fetchOsmSubwayLine(
        'subway-blue-b32-b25',
        'ブルーライン|Blue Line|3号線',
        stopCoords[0],
        stopCoords[stopCoords.length - 1],
        BLUE_LINE_CURVED_CORRIDOR,
        cache
      );
    } else if (seed.geometryMode === 'osm-subway-green') {
      coordinates = await fetchOsmSubwayLine(
        'subway-green-g01-g10',
        'グリーンライン|Green Line|4号線',
        stopCoords[0],
        stopCoords[stopCoords.length - 1],
        GREEN_LINE_CURVED_CORRIDOR,
        cache
      );
    } else {
      const cacheKey = `osrm-${seed.id}`;
      if (cache[cacheKey]?.length >= 2) {
        console.log(`[cache] ${cacheKey} (${cache[cacheKey].length} pts)`);
        coordinates = cache[cacheKey];
      } else {
        console.log(`[OSRM] Routing real roads for ${seed.code} (${seed.nameEn})...`);
        coordinates = await routeAlongRoadsOSRM(stopCoords);
        if (coordinates.length > stopCoords.length) {
          cache[cacheKey] = coordinates;
          console.log(`[OSRM] ✓ ${seed.code}: ${coordinates.length} road vertices`);
        }
        // Gentle pacing for public OSRM server
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    for (const [lng, lat] of coordinates) {
      if (lng < minLng) minLng = lng;
      if (lat < minLat) minLat = lat;
      if (lng > maxLng) maxLng = lng;
      if (lat > maxLat) maxLat = lat;
    }

    routes[seed.id] = {
      id: seed.id,
      code: seed.code,
      nameJa: seed.nameJa,
      nameEn: seed.nameEn,
      operatorJa: seed.operatorJa,
      operatorEn: seed.operatorEn,
      category: seed.category,
      coordinates,
      stops: seed.stops,
      headsignForwardJa: seed.headsignForwardJa,
      headsignForwardEn: seed.headsignForwardEn,
      headsignReverseJa: seed.headsignReverseJa,
      headsignReverseEn: seed.headsignReverseEn,
      bidirectional: seed.bidirectional,
    };

    for (const stRef of seed.stops) {
      const st = stopsMap[stRef.stopId];
      if (!st) continue;
      if (!st.categories.includes(seed.category)) st.categories.push(seed.category);
      if (!st.routeIds.includes(seed.id)) st.routeIds.push(seed.id);
    }

    const { cum, total } = computePolylineCumDist(coordinates);
    const stopDistances = seed.stops.map((ref) => {
      if (ref.shapeDistFraction !== undefined) return Math.round(ref.shapeDistFraction * total);
      return Math.round(projectOntoLine(stopsMap[ref.stopId].coord, coordinates, cum));
    });
    for (let i = 1; i < stopDistances.length; i++) {
      if (stopDistances[i] < stopDistances[i - 1]) stopDistances[i] = stopDistances[i - 1];
    }

    const totalRunSec =
      seed.stops[seed.stops.length - 1].offsetSec +
      seed.stops[seed.stops.length - 1].dwellSec;

    for (const day of ['weekday', 'saturday', 'holiday']) {
      const specs = seed.schedule[day];
      let counter = 0;

      for (const spec of specs) {
        let departSec = Math.round(spec.startHour * 3600 + seed.phaseOffsetMin * 60);
        const endSec = Math.round(spec.endHour * 3600);
        const stepSec = Math.round(spec.intervalMin * 60);

        while (departSec < endSec) {
          counter++;
          tripsByDay[day].push({
            id: `${seed.id}-${day}-0-${counter}`,
            routeId: seed.id,
            dir: 0,
            headsignJa: seed.headsignForwardJa,
            headsignEn: seed.headsignForwardEn,
            stops: seed.stops.map((st, idx) => [
              st.stopId,
              departSec + st.offsetSec,
              departSec + st.offsetSec + st.dwellSec,
              stopDistances[idx],
            ]),
          });

          if (seed.bidirectional) {
            const revDepart = departSec + Math.round(stepSec * 0.48);
            const revStops = [...seed.stops].reverse();
            const revDists = [...stopDistances].reverse();
            tripsByDay[day].push({
              id: `${seed.id}-${day}-1-${counter}`,
              routeId: seed.id,
              dir: 1,
              headsignJa: seed.headsignReverseJa,
              headsignEn: seed.headsignReverseEn,
              stops: revStops.map((st, idx) => {
                const revOffset = totalRunSec - (st.offsetSec + st.dwellSec);
                return [
                  st.stopId,
                  revDepart + revOffset,
                  revDepart + revOffset + st.dwellSec,
                  revDists[idx],
                ];
              }),
            });
          }

          departSec += stepSec;
        }
      }
    }
  }

  await saveGeometryCache(CACHE_PATH, cache);
  await fs.mkdir(OUT_DIR, { recursive: true });

  const networkJson = {
    meta: {
      source: 'osm-interim',
      sourceLabel: 'OSM Real Tracks & Roads · Interim Schedule (awaiting ODPT GTFS-JP)',
      generatedAt: new Date().toISOString(),
      blueLineCutoff: 'Shin-Yokohama (B25)',
      excludedPatterns: ['羽田空港', '成田空港', '空港連絡', '高速', 'リムジン'],
      operators: ['横浜市交通局 (Subway & Municipal Bus)', '東急バス (Tokyu Bus)'],
    },
    hubCoord: CENTER_MINAMI_COORD,
    bounds: [
      roundCoord([minLng, minLat]),
      roundCoord([maxLng, maxLat]),
    ],
    stops: stopsMap,
    routes,
  };

  await fs.writeFile(
    path.join(OUT_DIR, 'network.json'),
    JSON.stringify(networkJson),
    'utf8'
  );

  for (const day of ['weekday', 'saturday', 'holiday']) {
    const payload = {
      serviceDay: day,
      tripCount: tripsByDay[day].length,
      trips: tripsByDay[day],
    };
    await fs.writeFile(
      path.join(OUT_DIR, `trips-${day}.json`),
      JSON.stringify(payload),
      'utf8'
    );
  }

  console.log('\n✓ Wrote production dataset to public/data/:');
  console.log(`  - network.json (${Object.keys(routes).length} routes, ${Object.keys(stopsMap).length} stops)`);
  console.log(`  - trips-weekday.json (${tripsByDay.weekday.length} trips)`);
  console.log(`  - trips-saturday.json (${tripsByDay.saturday.length} trips)`);
  console.log(`  - trips-holiday.json (${tripsByDay.holiday.length} trips)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
