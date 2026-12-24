# Center Minami Station — 24-Hour Transit Network Visualization

Interactive real-time 24-hour geographic visualization of public transportation (trains and local buses) directly serving **Center Minami Station (センター南駅)** in Tsuzuki Ward, Yokohama, Japan.

## Features
- **Minimal Daylight (2D Swiss/Japanese Transit) + Topographic / 3D Tilt Toggle:** Crisp daylight transit map by default, with a one-click toggle (`2D Daylight` / `3D Topographic`, or press `T`) to pitch into 3D perspective with OpenFreeMap 3D building silhouettes, elevated labeled route pills, and `Orbit 3D`.
- **Focused Geographic Extent:** Auto-fits to the extent of all routes directly serving Center Minami, with the Subway Blue Line trimmed cleanly at **Shin-Yokohama (B25)** (`あざみ野 B32 ↔ 新横浜 B25`), full Green Line (`中山 G01 ↔ 日吉 G10`), and all 12 local fixed-route bus lines (`Yokohama Municipal Bus` 73, 80, 124, 302, 304, 306, 318 & `Tokyu Bus` 南31, 南61, 綱45, 綱49, 鷺04). Highway and airport limousine buses (Haneda / Narita) are strictly excluded.
- **Official Schedules & Surveyed Geometries:**
  - Timetables across **Weekday (平日)**, **Saturday (土曜)**, and **Sunday / Public Holiday (休日)** sourced from the **Public Transportation Open Data Center (ODPT)** (`Yokohama Municipal Transportation Bureau` & `Tokyu Bus`).
  - Surveyed track & street alignments using official Yokohama Municipal `ug:region` shapes and OpenStreetMap route relations.
- **Interactive Controls:**
  - `Weekday (平日)` / `Saturday (土曜)` / `Sun / Hol (休日)` calendar toggle
  - Smooth 24-hour scrubber with live digital clock, 24h vehicle density sparkline, Play/Pause (`Space`), and `1×`–`120×` playback speeds
  - Category filters + expandable per-route bus filter drawer
  - Click any moving vehicle or station/stop to inspect destination, next stop, and scheduled departures

## Running Locally
```bash
npm install
npm run dev
```

## Refreshing ODPT Timetable Data
The static JSON files in `public/data/` are pre-ingested so the deployed web app runs completely client-side with zero API keys exposed. To refresh them later when timetables change:
1. Copy `.env.example` to `.env` and add your free ODPT developer token (`ODPT_API_KEY=...`).
2. Run:
   ```bash
   node scripts/fetch-real-osm-rails.mjs
   npm run sync-odpt -- --refresh
   ```
3. Commit the updated `public/data/*.json` files and push to `main` — GitHub Actions automatically rebuilds and redeploys GitHub Pages.

## Data Attribution
- **Public Transportation Data:** Provided via the **Public Transportation Open Data Center (公共交通オープンデータセンター / ODPT)** — **Yokohama Municipal Transportation Bureau (横浜市交通局)** and **Tokyu Bus (東急バス)**. Accuracy and completeness of the data are not guaranteed by the transit operators; please do not contact the transit operators regarding this application.
- **Map & Route Geometries:** © OpenStreetMap contributors, CARTO, OpenFreeMap.
