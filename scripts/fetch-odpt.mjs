/**
 * Optional helper to download official static GTFS-JP ZIP archives from ODPT
 * using your free developer access token (ODPT_API_KEY in .env).
 *
 * Usage:
 *   1. Copy .env.example -> .env and set ODPT_API_KEY=your_token
 *   2. Run: npm run sync-odpt
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import 'dotenv/config';

const RAW_DIR = path.join(process.cwd(), 'data', 'raw');
const TOKEN = process.env.ODPT_API_KEY || process.env.ODPT_CONSUMER_KEY;

// Official ODPT GTFS-JP feed endpoints (Yokohama Municipal Subway/Bus & Tokyu Bus)
const ODPT_GTFS_FEEDS = [
  {
    name: 'YokohamaMunicipal-Train.zip',
    url: 'https://api.odpt.org/api/v4/files/YokohamaMunicipal/data/YokohamaMunicipal-Train-GTFS.zip',
  },
  {
    name: 'YokohamaMunicipal-Bus.zip',
    url: 'https://api.odpt.org/api/v4/files/YokohamaMunicipal/data/YokohamaMunicipal-Bus-GTFS.zip',
  },
  {
    name: 'TokyuBus.zip',
    url: 'https://api.odpt.org/api/v4/files/TokyuBus/data/TokyuBus-GTFS.zip',
  },
];

async function main() {
  if (!TOKEN) {
    console.error('Missing ODPT_API_KEY in .env.');
    console.error('Copy .env.example to .env and paste your free ODPT developer token,');
    console.error('or manually place downloaded GTFS-JP .zip files in ./data/raw/ and run: npm run ingest-gtfs');
    process.exit(1);
  }

  await fs.mkdir(RAW_DIR, { recursive: true });

  for (const feed of ODPT_GTFS_FEEDS) {
    const fullUrl = `${feed.url}?acl:consumerKey=${encodeURIComponent(TOKEN)}`;
    console.log(`Downloading ${feed.name}...`);
    const res = await fetch(fullUrl);
    if (!res.ok) {
      console.warn(`  Warning: ${feed.name} returned HTTP ${res.status}. You can download it manually from https://ckan.odpt.org/ into data/raw/`);
      continue;
    }
    const arrayBuf = await res.arrayBuffer();
    await fs.writeFile(path.join(RAW_DIR, feed.name), Buffer.from(arrayBuf));
    console.log(`  ✓ Saved ${feed.name} (${Math.round(arrayBuf.byteLength / 1024)} KB)`);
  }

  console.log('\nRunning GTFS-JP ingestion...');
  execFileSync(process.execPath, [path.join(process.cwd(), 'scripts', 'ingest-gtfs.mjs')], {
    stdio: 'inherit',
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
