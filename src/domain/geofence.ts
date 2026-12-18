/** تقييم السياجات الجغرافية: دخول وخروج، مع حفظ الحالة السابقة لكل جهاز. */
import { randomUUID } from 'node:crypto';
import { config } from '../config';
import { getDb, GeofenceRow, PositionRow } from '../db';
import { LatLon, pointInPolygon } from './geo';

export function listGeofences(companyId: string): GeofenceRow[] {
  return getDb()
    .prepare('SELECT * FROM geofences WHERE company_id = ? ORDER BY created_at')
    .all(companyId) as GeofenceRow[];
}

export function createGeofence(companyId: string, name: string, polygon: LatLon[], color?: string): GeofenceRow {
  const id = `geo_${randomUUID().replace(/-/g, '').slice(0, 10)}`;
  getDb()
    .prepare('INSERT INTO geofences (id, company_id, name, color, polygon, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, companyId, name, color ?? '#2563eb', JSON.stringify(polygon), Date.now());
  return getDb().prepare('SELECT * FROM geofences WHERE id = ?').get(id) as GeofenceRow;
}

export function deleteGeofence(companyId: string, id: string): boolean {
  const result = getDb().prepare('DELETE FROM geofences WHERE id = ? AND company_id = ?').run(id, companyId);
  return result.changes > 0;
}

/** يُستدعى بعد إدخال كل موقع: يسجّل حدث دخول/خروج عند تغيّر الحالة. */
export function evaluateGeofences(position: PositionRow): void {
  const fences = listGeofences(position.company_id);
  if (fences.length === 0) return;

  for (const fence of fences) {
    let polygon: LatLon[];
    try {
      polygon = JSON.parse(fence.polygon) as LatLon[];
    } catch {
      continue;
    }
    if (polygon.length < 3) continue;

    const inside = pointInPolygon(position.lat, position.lon, polygon);
    const state = getDb()
      .prepare('SELECT inside FROM geofence_states WHERE geofence_id = ? AND device_id = ?')
      .get(fence.id, position.device_id) as { inside: number } | undefined;

    if (!state) {
      getDb()
        .prepare('INSERT INTO geofence_states (geofence_id, device_id, inside, updated_at) VALUES (?, ?, ?, ?)')
        .run(fence.id, position.device_id, inside ? 1 : 0, position.ts);
      if (inside) recordEvent(fence, position, 'enter');
      continue;
    }

    if (Boolean(state.inside) !== inside) {
      getDb()
        .prepare('UPDATE geofence_states SET inside = ?, updated_at = ? WHERE geofence_id = ? AND device_id = ?')
        .run(inside ? 1 : 0, position.ts, fence.id, position.device_id);
      recordEvent(fence, position, inside ? 'enter' : 'exit');
    }
  }
}

function recordEvent(fence: GeofenceRow, position: PositionRow, kind: 'enter' | 'exit'): void {
  getDb()
    .prepare(
      'INSERT INTO geofence_events (company_id, geofence_id, device_id, kind, ts, lat, lon) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(fence.company_id, fence.id, position.device_id, kind, position.ts, position.lat, position.lon);
}

export function recentEvents(companyId: string, limit = 20) {
  return getDb()
    .prepare(
      `SELECT e.*, g.name AS geofence_name, d.label AS device_label
       FROM geofence_events e
       JOIN geofences g ON g.id = e.geofence_id
       JOIN devices d ON d.id = e.device_id
       WHERE e.company_id = ?
       ORDER BY e.ts DESC LIMIT ?`,
    )
    .all(companyId, limit);
}

export const DEFAULT_COMPANY = config.defaultCompanyId;
