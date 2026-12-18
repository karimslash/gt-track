/**
 * بيانات تجريبية ليوم كامل (اختياري).
 *
 * يمرّر مواقع تاريخية على نفس المسارات عبر نفس منطق الاستقبال، فتشتق
 * الرحلات وأحداث السياج كما لو كانت من أجهزة حقيقية. الهدف أن يرى
 * صاحب الأسطول تقريرًا ورحلات مليئة قبل وصول أول جهاز.
 *
 * التشغيل: npm run seed
 */
import { config } from '../config';
import { DEMO_DEVICES, initDb, listDevices } from '../db';
import { insertPosition } from '../db';
import { updateTrips } from '../domain/trips';
import { createGeofence, evaluateGeofences, listGeofences } from '../domain/geofence';
import { buildPolyline, positionAt } from './polyline';
import { ROUTES } from './routes';
import { zonedTimeToUtc } from '../time';
import { log } from '../log';

interface Leg {
  /** كم دقيقة مضت من الآن تبدأ عندها الرحلة */
  minutesAgo: number;
  direction: 1 | -1;
}

const PLAN: Record<string, { route: keyof typeof ROUTES; legs: Leg[] }> = {
  '864035041234501': {
    route: 'mitGhamrCairo',
    legs: [
      { minutesAgo: 560, direction: 1 },
      { minutesAgo: 420, direction: -1 },
      { minutesAgo: 280, direction: 1 },
      { minutesAgo: 140, direction: -1 },
    ],
  },
  '864035041234502': {
    route: 'mansouraTanta',
    legs: [
      { minutesAgo: 500, direction: 1 },
      { minutesAgo: 360, direction: -1 },
      { minutesAgo: 220, direction: 1 },
    ],
  },
  '861234567890123': {
    route: 'cairoLoop',
    legs: [
      { minutesAgo: 470, direction: 1 },
      { minutesAgo: 330, direction: 1 },
      { minutesAgo: 190, direction: 1 },
    ],
  },
};

const SAMPLE_SECONDS = 20;

function minutesAgoToTs(minutesAgo: number): number {
  return Date.now() - minutesAgo * 60 * 1000;
}

function todayAt(minuteOfDay: number): number {
  const now = new Date();
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: config.displayTimeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? '0');
  return zonedTimeToUtc(
    {
      year: get('year'),
      month: get('month'),
      day: get('day'),
      hour: Math.floor(minuteOfDay / 60),
      minute: minuteOfDay % 60,
      second: 0,
    },
    config.displayTimeZone,
  );
}

export function seedDay(): void {
  initDb();
  const devices = listDevices(config.defaultCompanyId);

  if (listGeofences(config.defaultCompanyId).length === 0) {
    const warehouse = ROUTES.mitGhamrCairo.points[0];
    createGeofence(
      config.defaultCompanyId,
      'مستودع ميت غمر',
      [
        [warehouse[0] + 0.006, warehouse[1] - 0.006],
        [warehouse[0] + 0.006, warehouse[1] + 0.006],
        [warehouse[0] - 0.006, warehouse[1] + 0.006],
        [warehouse[0] - 0.006, warehouse[1] - 0.006],
      ],
      '#2563eb',
    );
    const cairo = ROUTES.mitGhamrCairo.points[ROUTES.mitGhamrCairo.points.length - 1];
    createGeofence(
      config.defaultCompanyId,
      'مدخل القاهرة',
      [
        [cairo[0] + 0.01, cairo[1] - 0.01],
        [cairo[0] + 0.01, cairo[1] + 0.01],
        [cairo[0] - 0.01, cairo[1] + 0.01],
        [cairo[0] - 0.01, cairo[1] - 0.01],
      ],
      '#dc2626',
    );
    log('db', 'أُنشئ سياجان تجريبيان: مستودع ميت غمر، مدخل القاهرة');
  }

  let total = 0;
  for (const device of devices) {
    const plan = PLAN[device.imei];
    if (!plan) continue;
    const route = ROUTES[plan.route];
    const line = buildPolyline(route.points);
    let odometer = 0;
    let inserted = 0;

    for (const leg of plan.legs) {
      let distance = leg.direction === 1 ? 0 : line.total;
      let time = minutesAgoToTs(leg.minutesAgo);
      const speedBase = plan.route === 'cairoLoop' ? 42 : plan.route === 'mansouraTanta' ? 70 : 82;

      while (distance >= 0 && distance <= line.total) {
        const point = positionAt(line, distance);
        const nearStop = route.stops.some((stop) => Math.abs(stop.atKm - distance) < 0.3);
        const speed = nearStop ? 18 : speedBase * (0.92 + Math.random() * 0.14);
        evaluateGeofences(insertPosition({
          companyId: device.company_id,
          deviceId: device.id,
          ts: time,
          lat: point.lat + (Math.random() - 0.5) * 0.00002,
          lon: point.lon + (Math.random() - 0.5) * 0.00002,
          speedKph: Math.round(speed),
          course: point.course,
          satellites: 9,
          valid: true,
          acc: true,
          mcc: 602,
          mnc: 1,
          lac: null,
          cellId: null,
          protocol: device.protocol === 'teltonika' ? 'teltonika' : 'gt06',
          source: 'simulator',
          raw: null,
        }));
        total += 1;
        inserted += 1;
        const stepKm = (speed / 3600) * SAMPLE_SECONDS;
        distance += stepKm * leg.direction;
        time += SAMPLE_SECONDS * 1000;
        odometer += stepKm;

        // توقف مجدول عند نقطة على المسار
        const stop = route.stops.find((candidate) => Math.abs(candidate.atKm - distance) < 0.12);
        if (stop) {
          for (let second = 0; second < stop.seconds; second += SAMPLE_SECONDS) {
            evaluateGeofences(insertPosition({
              companyId: device.company_id,
              deviceId: device.id,
              ts: time,
              lat: point.lat,
              lon: point.lon,
              speedKph: 0,
              course: point.course,
              satellites: 8,
              valid: true,
              acc: true,
              mcc: 602,
              mnc: 1,
              lac: null,
              cellId: null,
              protocol: device.protocol === 'teltonika' ? 'teltonika' : 'gt06',
              source: 'simulator',
              raw: null,
            }));
            total += 1;
            inserted += 1;
            time += SAMPLE_SECONDS * 1000;
          }
        }
      }

      // توقف طويل في نهاية الخط: يكفي لإغلاق الرحلة وبدء رحلة جديدة بعدها
      const endPoint = positionAt(line, distance < 0 ? 0 : line.total);
      for (let second = 0; second < 12 * 60; second += SAMPLE_SECONDS) {
        evaluateGeofences(insertPosition({
          companyId: device.company_id,
          deviceId: device.id,
          ts: time,
          lat: endPoint.lat,
          lon: endPoint.lon,
          speedKph: 0,
          course: 0,
          satellites: 8,
          valid: true,
          acc: false,
          mcc: 602,
          mnc: 1,
          lac: null,
          cellId: null,
          protocol: device.protocol === 'teltonika' ? 'teltonika' : 'gt06',
          source: 'simulator',
          raw: null,
        }));
        total += 1;
        inserted += 1;
        time += SAMPLE_SECONDS * 1000;
      }
    }
    log('db', `${device.label}: ${inserted} موقع تجريبي`);
  }

  // اشتقاق الرحلات لكل جهاز بالترتيب الزمني
  const { getDb } = require('../db') as typeof import('../db');
  const rows = getDb()
    .prepare('SELECT * FROM positions WHERE company_id = ? ORDER BY device_id, ts')
    .all(config.defaultCompanyId) as Array<import('../db').PositionRow>;
  for (const row of rows) updateTrips(row);
  log('db', `تمت معالجة ${rows.length} موقعًا واشتقاق الرحلات`);
}

if (require.main === module) {
  seedDay();
  log('db', 'بيانات اليوم التجريبية جاهزة. شغّل npm start ثم افتح http://localhost:3000');
}
