/**
 * التقرير اليومي: مسافة كل مركبة، عدد رحلاتها، أقصى سرعة، ومدة الحركة.
 * اليوم محسوب بتوقيت القاهرة، لا بتوقيت السيرفر.
 */
import { config } from '../config';
import { getDb, listDevices, positionsBetween } from '../db';
import { haversineKm } from './geo';
import { zonedTimeToUtc } from '../time';

const MAX_GAP_MS = 15 * 60 * 1000;

export interface DailyRow {
  deviceId: string;
  label: string;
  plate: string | null;
  points: number;
  distanceKm: number;
  trips: number;
  movingSeconds: number;
  maxSpeedKph: number;
  firstTs: number | null;
  lastTs: number | null;
}

export interface DailyReport {
  date: string;
  companyId: string;
  from: number;
  to: number;
  rows: DailyRow[];
  totals: { distanceKm: number; trips: number; movingSeconds: number };
}

export function dayRange(date: string, timeZone = config.displayTimeZone): { from: number; to: number } {
  const [year, month, day] = date.split('-').map(Number);
  const from = zonedTimeToUtc({ year, month, day, hour: 0, minute: 0, second: 0 }, timeZone);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  const to = zonedTimeToUtc(
    { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate(), hour: 0, minute: 0, second: 0 },
    timeZone,
  );
  return { from, to };
}

export function dailyReport(companyId: string, date: string): DailyReport {
  const { from, to } = dayRange(date);
  const devices = listDevices(companyId);
  const tripStatement = getDb().prepare(
    `SELECT COUNT(*) AS trips, COALESCE(SUM(distance_km), 0) AS distance
     FROM trips WHERE company_id = ? AND device_id = ? AND started_at >= ? AND started_at < ?`,
  );

  const rows: DailyRow[] = devices.map((device) => {
    const positions = positionsBetween(companyId, device.id, from, to, 20000);
    let distanceKm = 0;
    let movingSeconds = 0;
    let maxSpeed = 0;
    for (let i = 0; i < positions.length; i++) {
      const p = positions[i];
      maxSpeed = Math.max(maxSpeed, p.speed_kph);
      if (i === 0) continue;
      const prev = positions[i - 1];
      const gap = p.ts - prev.ts;
      if (gap <= 0 || gap > MAX_GAP_MS) continue;
      distanceKm += haversineKm(prev.lat, prev.lon, p.lat, p.lon);
      if (p.speed_kph > 4) movingSeconds += gap / 1000;
    }
    const trips = tripStatement.get(companyId, device.id, from, to) as { trips: number; distance: number };
    return {
      deviceId: device.id,
      label: device.label,
      plate: device.plate,
      points: positions.length,
      distanceKm: Math.round(distanceKm * 100) / 100,
      trips: trips.trips,
      movingSeconds: Math.round(movingSeconds),
      maxSpeedKph: Math.round(maxSpeed),
      firstTs: positions.length ? positions[0].ts : null,
      lastTs: positions.length ? positions[positions.length - 1].ts : null,
    };
  });

  return {
    date,
    companyId,
    from,
    to,
    rows,
    totals: {
      distanceKm: Math.round(rows.reduce((sum, row) => sum + row.distanceKm, 0) * 100) / 100,
      trips: rows.reduce((sum, row) => sum + row.trips, 0),
      movingSeconds: rows.reduce((sum, row) => sum + row.movingSeconds, 0),
    },
  };
}

/** نفس التقرير بصيغة CSV جاهزة لإكسل (بترميز UTF-8 مع BOM). */
export function dailyReportCsv(companyId: string, date: string, timeZone = config.displayTimeZone): string {
  const report = dailyReport(companyId, date);
  const time = (ms: number | null) =>
    ms === null
      ? ''
      : new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
          timeZone,
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        }).format(new Date(ms));
  const headers = ['المركبة', 'اللوحة', 'المسافة (كم)', 'عدد الرحلات', 'مدة الحركة', 'أقصى سرعة (كم/س)', 'أول إشارة', 'آخر إشارة', 'عدد الإشارات'];
  const lines = report.rows.map((row) => [
    row.label,
    row.plate ?? '',
    row.distanceKm.toFixed(2),
    String(row.trips),
    formatDuration(row.movingSeconds),
    String(row.maxSpeedKph),
    time(row.firstTs),
    time(row.lastTs),
    String(row.points),
  ]);
  const csv = [headers, ...lines]
    .map((line) => line.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(','))
    .join('\r\n');
  return `\uFEFF${csv}\r\n`;
}

export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  if (h > 0) return `${h} س ${m} د`;
  return `${m} د`;
}
