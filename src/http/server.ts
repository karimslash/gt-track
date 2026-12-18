/**
 * لوحة التحكم: سيرفر HTTP صغير بدون أي إطار عمل، يقدّم الملفات الثابتة
 * وواجهة JSON بسيطة للداشبورد.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';
import { config } from '../config';
import {
  getCompany,
  listCompanies,
  listDevices,
  latestPosition,
  positionsBetween,
  getDb,
  TripRow,
} from '../db';
import { createGeofence, deleteGeofence, listGeofences, recentEvents } from '../domain/geofence';
import { dailyReport, dailyReportCsv, dayRange } from '../domain/report';
import { ingestStats } from '../ingest/server';
import { isoDate, startOfDay, endOfDay } from '../time';
import { LatLon } from '../domain/geo';
import { log } from '../log';

const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public');
const LEAFLET_DIR = path.join(__dirname, '..', '..', 'node_modules', 'leaflet', 'dist');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function serveFile(res: http.ServerResponse, filePath: string): void {
  const ext = path.extname(filePath).toLowerCase();
  fs.readFile(filePath, (error, data) => {
    if (error) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('الملف غير موجود');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1_000_000) reject(new Error('الطلب كبير جدًا'));
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function companyFrom(url: URL, req: http.IncomingMessage): string {
  const fromHeader = req.headers['x-company-id'];
  const candidate = url.searchParams.get('company') ?? (typeof fromHeader === 'string' ? fromHeader : null);
  if (candidate && getCompany(candidate)) return candidate;
  return config.defaultCompanyId;
}

interface VehicleView {
  id: string;
  imei: string;
  label: string;
  plate: string | null;
  online: boolean;
  lastSeenAt: number | null;
  position: {
    ts: number;
    lat: number;
    lon: number;
    speedKph: number;
    course: number;
    satellites: number;
    acc: boolean | null;
    source: string;
  } | null;
  todayDistanceKm: number;
}

export function createHttpServer(): http.Server {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = decodeURIComponent(url.pathname);

    try {
      if (pathname.startsWith('/vendor/leaflet/')) {
        serveFile(res, path.join(LEAFLET_DIR, pathname.replace('/vendor/leaflet/', '')));
        return;
      }
      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, url, pathname);
        return;
      }
      if (pathname === '/' || pathname === '/index.html') {
        serveFile(res, path.join(PUBLIC_DIR, 'index.html'));
        return;
      }
      serveFile(res, path.join(PUBLIC_DIR, pathname));
    } catch (error) {
      log('warn', `خطأ في الطلب ${pathname}: ${(error as Error).message}`);
      sendJson(res, 500, { error: 'خطأ غير متوقع في السيرفر' });
    }
  });
}

async function handleApi(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  pathname: string,
): Promise<void> {
  const companyId = companyFrom(url, req);
  const now = Date.now();

  if (pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      company: companyId,
      companies: listCompanies(),
      ingest: { ...ingestStats, port: config.ingestPort },
      serverTime: now,
      latestDataDate: latestDataDate(companyId),
      deviceTimeZone: config.deviceTimeZone,
      displayTimeZone: config.displayTimeZone,
    });
    return;
  }

  if (pathname === '/api/vehicles') {
    const todayStart = startOfDay(now, config.displayTimeZone);
    const devices = listDevices(companyId);
    const vehicles: VehicleView[] = devices.map((device) => {
      const position = latestPosition(companyId, device.id);
      const todayPositions = positionsBetween(companyId, device.id, todayStart, now + 60_000, 20000);
      let distance = 0;
      for (let i = 1; i < todayPositions.length; i++) {
        const a = todayPositions[i - 1];
        const b = todayPositions[i];
        if (b.ts - a.ts > 15 * 60 * 1000) continue;
        distance += haversine(a.lat, a.lon, b.lat, b.lon);
      }
      return {
        id: device.id,
        imei: device.imei,
        label: device.label,
        plate: device.plate,
        online: device.last_seen_at !== null && now - device.last_seen_at < config.offlineAfterSeconds * 1000,
        lastSeenAt: device.last_seen_at,
        position: position
          ? {
              ts: position.ts,
              lat: position.lat,
              lon: position.lon,
              speedKph: position.speed_kph,
              course: position.course,
              satellites: position.satellites,
              acc: position.acc === null ? null : position.acc === 1,
              source: position.source,
            }
          : null,
        todayDistanceKm: Math.round(distance * 100) / 100,
      };
    });
    sendJson(res, 200, { company: companyId, serverTime: now, vehicles });
    return;
  }

  const trackMatch = pathname.match(/^\/api\/vehicles\/([^/]+)\/track$/);
  if (trackMatch) {
    const deviceId = trackMatch[1];
    const date = url.searchParams.get('date') ?? isoDate(now, config.displayTimeZone);
    const { from, to } = dayRange(date);
    const points = positionsBetween(companyId, deviceId, from, to, 5000);
    sendJson(res, 200, {
      deviceId,
      date,
      points: points.map((p) => ({ ts: p.ts, lat: p.lat, lon: p.lon, speedKph: p.speed_kph })),
    });
    return;
  }

  if (pathname === '/api/trips') {
    const limit = Math.min(100, Number(url.searchParams.get('limit') ?? 25));
    const deviceId = url.searchParams.get('device');
    const statement = getDb().prepare(
      `SELECT t.*, d.label AS device_label, d.plate AS device_plate
       FROM trips t JOIN devices d ON d.id = t.device_id
       WHERE t.company_id = ? ${deviceId ? 'AND t.device_id = ?' : ''}
       ORDER BY t.started_at DESC LIMIT ?`,
    );
    const rows = (deviceId ? statement.all(companyId, deviceId, limit) : statement.all(companyId, limit)) as Array<
      TripRow & { device_label: string; device_plate: string | null }
    >;
    sendJson(res, 200, {
      trips: rows.map((trip) => ({
        id: trip.id,
        deviceId: trip.device_id,
        deviceLabel: trip.device_label,
        startedAt: trip.started_at,
        endedAt: trip.ended_at,
        distanceKm: Math.round(trip.distance_km * 100) / 100,
        avgSpeedKph: Math.round(trip.avg_speed_kph),
        maxSpeedKph: Math.round(trip.max_speed_kph),
        movingSeconds: Math.round(trip.moving_seconds),
        closed: trip.closed === 1,
      })),
    });
    return;
  }

  if (pathname === '/api/geofences' && req.method === 'GET') {
    sendJson(res, 200, {
      geofences: listGeofences(companyId).map((fence) => ({
        id: fence.id,
        name: fence.name,
        color: fence.color,
        polygon: JSON.parse(fence.polygon) as LatLon[],
        createdAt: fence.created_at,
      })),
      events: recentEvents(companyId, 15),
    });
    return;
  }

  if (pathname === '/api/geofences' && req.method === 'POST') {
    const body = JSON.parse(await readBody(req)) as { name?: string; polygon?: LatLon[]; color?: string };
    const polygon = body.polygon ?? [];
    if (polygon.length < 3) {
      sendJson(res, 400, { error: 'المضلع يحتاج 3 نقاط على الأقل' });
      return;
    }
    const fence = createGeofence(companyId, (body.name ?? 'سياج بدون اسم').slice(0, 80), polygon, body.color);
    log('http', `سياج جديد: ${fence.name} (${polygon.length} نقطة)`);
    sendJson(res, 201, { id: fence.id, name: fence.name });
    return;
  }

  const deleteMatch = pathname.match(/^\/api\/geofences\/([^/]+)$/);
  if (deleteMatch && req.method === 'DELETE') {
    const removed = deleteGeofence(companyId, deleteMatch[1]);
    sendJson(res, removed ? 200 : 404, { removed });
    return;
  }

  if (pathname === '/api/reports/daily') {
    const date = url.searchParams.get('date') ?? isoDate(now, config.displayTimeZone);
    sendJson(res, 200, dailyReport(companyId, date));
    return;
  }

  if (pathname === '/api/reports/daily.csv') {
    const date = url.searchParams.get('date') ?? isoDate(now, config.displayTimeZone);
    const csv = dailyReportCsv(companyId, date);
    res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="daily-report-${date}.csv"`,
      'cache-control': 'no-store',
    });
    res.end(csv);
    return;
  }

  sendJson(res, 404, { error: 'مسار غير معروف' });
}

function latestDataDate(companyId: string): string | null {
  const row = getDb()
    .prepare('SELECT MAX(ts) AS ts FROM positions WHERE company_id = ?')
    .get(companyId) as { ts: number | null };
  return row.ts ? isoDate(row.ts, config.displayTimeZone) : null;
}

function haversine(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371;
  const dLat = ((bLat - aLat) * Math.PI) / 180;
  const dLon = ((bLon - aLon) * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((aLat * Math.PI) / 180) * Math.cos((bLat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function startHttpServer(port = config.httpPort): http.Server {
  const server = createHttpServer();
  server.listen(port, () => {
    log('http', `لوحة التحكم على http://localhost:${port}`);
  });
  server.on('error', (error) => {
    log('warn', `تعذّر تشغيل لوحة التحكم على المنفذ ${port}: ${error.message}`);
  });
  return server;
}

export { endOfDay };
