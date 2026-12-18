/**
 * قاعدة البيانات: SQLite بملف واحد عبر better-sqlite3.
 *
 * كل جدول يحمل company_id من اليوم الأول، حتى لا نضيف تعدد الشركات لاحقًا
 * كترقيع. الاستعلامات كلها تفلتر بالشركة.
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from './config';

export interface CompanyRow {
  id: string;
  name: string;
  created_at: number;
}

export interface DeviceRow {
  id: string;
  company_id: string;
  imei: string;
  label: string;
  plate: string | null;
  model: string | null;
  protocol: string;
  created_at: number;
  last_seen_at: number | null;
}

export interface PositionRow {
  id: number;
  company_id: string;
  device_id: string;
  ts: number;
  lat: number;
  lon: number;
  speed_kph: number;
  course: number;
  satellites: number;
  valid: number;
  acc: number | null;
  mcc: number | null;
  mnc: number | null;
  lac: number | null;
  cell_id: number | null;
  protocol: string;
  ignition: number | null;
  odometer_km: number | null;
  altitude: number | null;
  source: string;
  raw: string | null;
  created_at: number;
}

export interface TripRow {
  id: number;
  company_id: string;
  device_id: string;
  started_at: number;
  ended_at: number;
  start_lat: number;
  start_lon: number;
  end_lat: number;
  end_lon: number;
  distance_km: number;
  max_speed_kph: number;
  avg_speed_kph: number;
  point_count: number;
  moving_seconds: number;
  closed: number;
}

export interface GeofenceRow {
  id: string;
  company_id: string;
  name: string;
  color: string;
  polygon: string;
  created_at: number;
}

export interface GeofenceEventRow {
  id: number;
  company_id: string;
  geofence_id: string;
  device_id: string;
  kind: 'enter' | 'exit';
  ts: number;
  lat: number;
  lon: number;
}

export const DEMO_DEVICES = [
  { imei: '864035041234501', label: 'عربية 1 — ميت غمر / القاهرة', plate: 'د ق ل 1234', protocol: 'gt06' },
  { imei: '864035041234502', label: 'عربية 2 — المنصورة / طنطا', plate: 'د م ن 5678', protocol: 'gt06' },
  { imei: '861234567890123', label: 'عربية 3 — القاهرة (داخل المدينة)', plate: 'أ ب ج 9012', protocol: 'teltonika' },
];

let db: Database.Database;

export function getDb(): Database.Database {
  if (!db) throw new Error('قاعدة البيانات لم تُهيأ بعد');
  return db;
}

export function initDb(dbPath = config.dbPath): Database.Database {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS companies (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS devices (
      id           TEXT PRIMARY KEY,
      company_id   TEXT NOT NULL REFERENCES companies(id),
      imei         TEXT NOT NULL UNIQUE,
      label        TEXT NOT NULL,
      plate        TEXT,
      model        TEXT,
      protocol     TEXT NOT NULL DEFAULT 'gt06',
      created_at   INTEGER NOT NULL,
      last_seen_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS positions (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id TEXT NOT NULL,
      device_id  TEXT NOT NULL REFERENCES devices(id),
      ts         INTEGER NOT NULL,
      lat        REAL NOT NULL,
      lon        REAL NOT NULL,
      speed_kph  REAL NOT NULL DEFAULT 0,
      course     REAL NOT NULL DEFAULT 0,
      satellites INTEGER NOT NULL DEFAULT 0,
      valid      INTEGER NOT NULL DEFAULT 1,
      acc        INTEGER,
      mcc        INTEGER,
      mnc        INTEGER,
      lac        INTEGER,
      cell_id    INTEGER,
      protocol   TEXT NOT NULL DEFAULT 'gt06',
      ignition   INTEGER,
      odometer_km REAL,
      altitude   REAL,
      source     TEXT NOT NULL DEFAULT 'device',
      raw        TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_positions_device_ts ON positions(company_id, device_id, ts);
    CREATE INDEX IF NOT EXISTS idx_positions_ts ON positions(company_id, ts);

    CREATE TABLE IF NOT EXISTS trips (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id     TEXT NOT NULL,
      device_id      TEXT NOT NULL REFERENCES devices(id),
      started_at     INTEGER NOT NULL,
      ended_at       INTEGER NOT NULL,
      start_lat      REAL NOT NULL,
      start_lon      REAL NOT NULL,
      end_lat        REAL NOT NULL,
      end_lon        REAL NOT NULL,
      distance_km    REAL NOT NULL DEFAULT 0,
      max_speed_kph  REAL NOT NULL DEFAULT 0,
      avg_speed_kph  REAL NOT NULL DEFAULT 0,
      point_count    INTEGER NOT NULL DEFAULT 0,
      moving_seconds INTEGER NOT NULL DEFAULT 0,
      closed         INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_trips_device ON trips(company_id, device_id, started_at);

    CREATE TABLE IF NOT EXISTS geofences (
      id         TEXT PRIMARY KEY,
      company_id TEXT NOT NULL,
      name       TEXT NOT NULL,
      color      TEXT NOT NULL DEFAULT '#2563eb',
      polygon    TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS geofence_states (
      geofence_id TEXT NOT NULL REFERENCES geofences(id) ON DELETE CASCADE,
      device_id   TEXT NOT NULL REFERENCES devices(id),
      inside      INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL,
      PRIMARY KEY (geofence_id, device_id)
    );

    CREATE TABLE IF NOT EXISTS geofence_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      company_id  TEXT NOT NULL,
      geofence_id TEXT NOT NULL REFERENCES geofences(id) ON DELETE CASCADE,
      device_id   TEXT NOT NULL REFERENCES devices(id),
      kind        TEXT NOT NULL,
      ts          INTEGER NOT NULL,
      lat         REAL NOT NULL,
      lon         REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_geo_events ON geofence_events(company_id, ts);
  `);

  migrate();
  seed();
  return db;
}

/** إضافة أعمدة جديدة لقاعدة بيانات قديمة (بدون فقدان بيانات). */
function migrate(): void {
  const columns: Array<[string, string, string]> = [
    ['devices', 'protocol', "TEXT NOT NULL DEFAULT 'gt06'"],
    ['positions', 'protocol', "TEXT NOT NULL DEFAULT 'gt06'"],
    ['positions', 'ignition', 'INTEGER'],
    ['positions', 'odometer_km', 'REAL'],
    ['positions', 'altitude', 'REAL'],
  ];
  for (const [table, column, definition] of columns) {
    const existing = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!existing.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }
}

function seed(): void {
  const now = Date.now();
  const company = db.prepare('SELECT id FROM companies WHERE id = ?').get(config.defaultCompanyId);
  if (!company) {
    db.prepare('INSERT INTO companies (id, name, created_at) VALUES (?, ?, ?)').run(
      config.defaultCompanyId,
      config.defaultCompanyName,
      now,
    );
  }
  const insertDevice = db.prepare(
    'INSERT OR IGNORE INTO devices (id, company_id, imei, label, plate, model, protocol, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  for (const [index, device] of DEMO_DEVICES.entries()) {
    insertDevice.run(
      `dev_demo_${index + 1}`,
      config.defaultCompanyId,
      device.imei,
      device.label,
      device.plate,
      device.protocol === 'teltonika' ? 'FMC920' : 'GT06N',
      device.protocol,
      now,
    );
  }
}

export function getCompany(companyId: string): CompanyRow | undefined {
  return getDb().prepare('SELECT * FROM companies WHERE id = ?').get(companyId) as CompanyRow | undefined;
}

export function listCompanies(): CompanyRow[] {
  return getDb().prepare('SELECT * FROM companies ORDER BY created_at').all() as CompanyRow[];
}

/** يسجّل جهازًا جديدًا عند أول اتصال، أو يعيد الجهاز الموجود. */
export function upsertDeviceByImei(imei: string, companyId: string, protocol = 'gt06'): DeviceRow {
  const existing = getDb().prepare('SELECT * FROM devices WHERE imei = ?').get(imei) as DeviceRow | undefined;
  if (existing) {
    if (existing.protocol !== protocol) {
      getDb().prepare('UPDATE devices SET protocol = ? WHERE id = ?').run(protocol, existing.id);
    }
    return { ...existing, protocol };
  }
  const id = `dev_${imei}`;
  getDb()
    .prepare(
      'INSERT INTO devices (id, company_id, imei, label, plate, model, protocol, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(id, companyId, imei, `جهاز ${imei}`, null, null, protocol, Date.now());
  return getDb().prepare('SELECT * FROM devices WHERE id = ?').get(id) as DeviceRow;
}

export function getDeviceByImei(imei: string): DeviceRow | undefined {
  return getDb().prepare('SELECT * FROM devices WHERE imei = ?').get(imei) as DeviceRow | undefined;
}

export function listDevices(companyId: string): DeviceRow[] {
  return getDb().prepare('SELECT * FROM devices WHERE company_id = ? ORDER BY created_at, label').all(companyId) as DeviceRow[];
}

export function touchDevice(deviceId: string, ts: number): void {
  getDb().prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(ts, deviceId);
}

export function insertPosition(input: {
  companyId: string;
  deviceId: string;
  ts: number;
  lat: number;
  lon: number;
  speedKph: number;
  course: number;
  satellites: number;
  valid: boolean;
  acc: boolean | null;
  mcc: number | null;
  mnc: number | null;
  lac: number | null;
  cellId: number | null;
  protocol?: 'gt06' | 'teltonika';
  ignition?: boolean | null;
  odometerKm?: number | null;
  altitude?: number | null;
  source: 'device' | 'simulator';
  raw?: string | null;
}): PositionRow {
  const result = getDb()
    .prepare(
      `INSERT INTO positions
       (company_id, device_id, ts, lat, lon, speed_kph, course, satellites, valid, acc, mcc, mnc, lac, cell_id,
        protocol, ignition, odometer_km, altitude, source, raw, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.companyId,
      input.deviceId,
      input.ts,
      input.lat,
      input.lon,
      input.speedKph,
      input.course,
      input.satellites,
      input.valid ? 1 : 0,
      input.acc === null ? null : input.acc ? 1 : 0,
      input.mcc,
      input.mnc,
      input.lac,
      input.cellId,
      input.protocol ?? 'gt06',
      input.ignition === null || input.ignition === undefined ? null : input.ignition ? 1 : 0,
      input.odometerKm ?? null,
      input.altitude ?? null,
      input.source,
      input.raw ?? null,
      Date.now(),
    );
  return getDb().prepare('SELECT * FROM positions WHERE id = ?').get(result.lastInsertRowid) as PositionRow;
}

export function latestPosition(companyId: string, deviceId: string): PositionRow | undefined {
  return getDb()
    .prepare('SELECT * FROM positions WHERE company_id = ? AND device_id = ? ORDER BY ts DESC LIMIT 1')
    .get(companyId, deviceId) as PositionRow | undefined;
}

export function previousPosition(companyId: string, deviceId: string, beforeTs: number): PositionRow | undefined {
  return getDb()
    .prepare('SELECT * FROM positions WHERE company_id = ? AND device_id = ? AND ts < ? ORDER BY ts DESC LIMIT 1')
    .get(companyId, deviceId, beforeTs) as PositionRow | undefined;
}

export function positionsBetween(
  companyId: string,
  deviceId: string,
  from: number,
  to: number,
  limit = 2000,
): PositionRow[] {
  return getDb()
    .prepare(
      'SELECT * FROM positions WHERE company_id = ? AND device_id = ? AND ts >= ? AND ts < ? ORDER BY ts LIMIT ?',
    )
    .all(companyId, deviceId, from, to, limit) as PositionRow[];
}

export function lastPositionsOfAll(companyId: string, since: number): PositionRow[] {
  return getDb()
    .prepare(
      `SELECT p.* FROM positions p
       JOIN (SELECT device_id, MAX(ts) AS ts FROM positions WHERE company_id = ? AND ts >= ? GROUP BY device_id) m
         ON m.device_id = p.device_id AND m.ts = p.ts
       WHERE p.company_id = ?`,
    )
    .all(companyId, since, companyId) as PositionRow[];
}

export function closeDb(): void {
  if (db) db.close();
}
