/**
 * اشتقاق الرحلات من تدفق المواقع.
 *
 * الرحلة تبدأ عند أول حركة بعد سكون، وتُغلق بعد توقف أطول من tripStopMinutes.
 * تُحدَّث مع كل موقع جديد، فلا نحتاج مهمة مجدولة منفصلة.
 */
import { config } from '../config';
import { getDb, PositionRow, TripRow, previousPosition } from '../db';
import { haversineKm } from './geo';

const MOVING_SPEED_KPH = 4;
const MAX_GAP_MS = 15 * 60 * 1000; // فجوة أطول من كذا تُعتبر انقطاع إشارة ولا تُحسب مسافة

export function openTrip(companyId: string, deviceId: string): TripRow | undefined {
  return getDb()
    .prepare('SELECT * FROM trips WHERE company_id = ? AND device_id = ? AND closed = 0 ORDER BY id DESC LIMIT 1')
    .get(companyId, deviceId) as TripRow | undefined;
}

/** يُستدعى بعد إدخال كل موقع جديد. */
export function updateTrips(position: PositionRow): void {
  const prev = previousPosition(position.company_id, position.device_id, position.ts);
  const trip = openTrip(position.company_id, position.device_id);
  const stopMs = config.tripStopMinutes * 60 * 1000;

  const distance = prev ? haversineKm(prev.lat, prev.lon, position.lat, position.lon) : 0;
  const gapMs = prev ? position.ts - prev.ts : Infinity;
  const moving = position.speed_kph > MOVING_SPEED_KPH || (distance > 0.03 && gapMs < MAX_GAP_MS);

  if (!trip) {
    if (!moving) return;
    if (prev && gapMs < MAX_GAP_MS && distance < 0.03 && position.speed_kph <= MOVING_SPEED_KPH) return;
    getDb()
      .prepare(
        `INSERT INTO trips
         (company_id, device_id, started_at, ended_at, start_lat, start_lon, end_lat, end_lon,
          distance_km, max_speed_kph, avg_speed_kph, point_count, moving_seconds, closed)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 1, 0, 0)`,
      )
      .run(
        position.company_id,
        position.device_id,
        position.ts,
        position.ts,
        position.lat,
        position.lon,
        position.lat,
        position.lon,
        position.speed_kph,
      );
    return;
  }

  if (moving) {
    const addDistance = gapMs < MAX_GAP_MS ? distance : 0;
    const addSeconds = gapMs < MAX_GAP_MS ? Math.min(gapMs, 10 * 60 * 1000) / 1000 : 0;
    const newDistance = trip.distance_km + addDistance;
    const newSeconds = trip.moving_seconds + addSeconds;
    const maxSpeed = Math.max(trip.max_speed_kph, position.speed_kph);
    getDb()
      .prepare(
        `UPDATE trips SET ended_at = ?, end_lat = ?, end_lon = ?, distance_km = ?,
         max_speed_kph = ?, moving_seconds = ?, point_count = point_count + 1,
         avg_speed_kph = ? WHERE id = ?`,
      )
      .run(
        position.ts,
        position.lat,
        position.lon,
        newDistance,
        maxSpeed,
        newSeconds,
        newSeconds > 0 ? newDistance / (newSeconds / 3600) : 0,
        trip.id,
      );
  } else if (position.ts - trip.ended_at > stopMs) {
    getDb().prepare('UPDATE trips SET closed = 1 WHERE id = ?').run(trip.id);
  }
}

/** يغلق الرحلات المفتوحة القديمة (مثلًا عند إعادة تشغيل السيرفر). */
export function closeStaleTrips(now = Date.now()): void {
  const stopMs = config.tripStopMinutes * 60 * 1000;
  getDb()
    .prepare('UPDATE trips SET closed = 1 WHERE closed = 0 AND ended_at < ?')
    .run(now - stopMs);
}
