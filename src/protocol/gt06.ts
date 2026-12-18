/**
 * بروتوكول GT06 (كونكس / جيمي وغيرها من أجهزة التتبع الصينية الشائعة).
 *
 * شكل الإطار:
 *   78 78 | الطول (1 بايت) | رقم البروتوكول (1) | المحتوى (N) |
 *   الرقم التسلسلي (2) | CRC-ITU (2) | 0D 0A
 *
 * الطول = رقم البروتوكول + المحتوى + الرقم التسلسلي + الـ CRC  (أي N + 5)
 * الـ CRC محسوب بطريقة CRC-16/X25 على البايتات من "الطول" حتى "الرقم التسلسلي".
 *
 * مراجع: مواصفات Concox GT06 v1.8.1 (القسم 4 و5)، ومرجع traccar للمقارنة.
 */
import { zonedTimeToUtc, toZonedParts } from '../time';

export const MSG = {
  LOGIN: 0x01,
  GPS: 0x10,
  GPS_LBS_1: 0x12,
  STATUS: 0x13,
  SATELLITE: 0x14,
  STRING: 0x15,
  ALARM: 0x16,
  LBS_STATUS: 0x18,
  GPS_LBS_2: 0x22,
  HEARTBEAT: 0x23,
  GPS_LBS_STATUS_2: 0x26,
  GPS_LBS_STATUS_3: 0x27,
} as const;

export const START = 0x7878;
export const START_EXTENDED = 0x7979;

/** الرسائل التي تحمل موقعًا */
const POSITION_MESSAGES = new Set<number>([
  MSG.GPS,
  MSG.GPS_LBS_1,
  MSG.ALARM,
  MSG.GPS_LBS_2,
  MSG.GPS_LBS_STATUS_2,
  MSG.GPS_LBS_STATUS_3,
]);

export interface Frame {
  protocol: number;
  content: Buffer;
  serial: number;
  crcOk: boolean;
  raw: Buffer;
  extended: boolean;
}

export interface PositionMessage {
  kind: 'position';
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
  alarm: string | null;
}

export interface LoginMessage {
  kind: 'login';
  imei: string;
  model: string | null;
}

export interface StatusMessage {
  kind: 'status';
  acc: boolean;
  batteryPercent: number | null;
  alarm: string | null;
}

export interface UnknownMessage {
  kind: 'unknown';
  protocol: number;
}

export type DecodedMessage = PositionMessage | LoginMessage | StatusMessage | UnknownMessage;

/** CRC-ITU = CRC-16/X25: بداية FFFF، عكس البتات، XOR نهائي FFFF. */
export function crc16x25(buf: Buffer): number {
  let crc = 0xffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0x8408 : crc >>> 1;
    }
  }
  return ~crc & 0xffff;
}

/** يبني إطارًا كاملًا جاهزًا للإرسال. */
export function buildFrame(protocol: number, content: Buffer, serial: number): Buffer {
  const length = content.length + 5;
  const head = Buffer.alloc(3);
  head[0] = 0x78;
  head[1] = 0x78;
  head[2] = length;
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(serial & 0xffff, 0);
  const withoutCrc = Buffer.concat([head, Buffer.from([protocol]), content, tail.subarray(0, 2)]);
  const crc = Buffer.alloc(2);
  crc.writeUInt16BE(crc16x25(withoutCrc.subarray(2)), 0);
  return Buffer.concat([withoutCrc, crc, Buffer.from([0x0d, 0x0a])]);
}

/** رد السيرفر: نفس رقم البروتوكول ونفس الرقم التسلسلي بدون محتوى. */
export function buildAck(protocol: number, serial: number): Buffer {
  return buildFrame(protocol, Buffer.alloc(0), serial);
}

/**
 * يقرأ أكبر عدد ممكن من الإطارات من مخزن TCP، ويعيد الإطارات
 * والبايتات المتبقية التي لم يكتمل إطارها بعد.
 */
export function parseStream(buffer: Buffer): { frames: Frame[]; rest: Buffer } {
  const frames: Frame[] = [];
  let offset = 0;

  while (offset + 3 <= buffer.length) {
    // البحث عن بداية إطار: 78 78 عادي، أو 79 79 لإطار بطول 2 بايت
    if (buffer[offset] !== 0x78 && buffer[offset] !== 0x79) {
      offset += 1;
      continue;
    }
    if (buffer[offset] !== buffer[offset + 1] || (buffer[offset] !== 0x78 && buffer[offset] !== 0x79)) {
      offset += 1;
      continue;
    }

    const extended = buffer[offset] === 0x79;
    const headerLen = extended ? 4 : 3; // بايتا البداية + الطول (1 أو 2)
    if (offset + headerLen > buffer.length) break;

    const length = extended ? buffer.readUInt16BE(offset + 2) : buffer[offset + 2];
    const total = headerLen + length + 2; // + بايتا النهاية
    if (length < 5 || total > 4096) {
      offset += 1; // طول غير منطقي: تخطي بايت والبحث من جديد
      continue;
    }
    if (offset + total > buffer.length) break; // الإطار لم يكتمل بعد

    const raw = buffer.subarray(offset, offset + total);
    const stopOk = raw[total - 2] === 0x0d && raw[total - 1] === 0x0a;
    const crcIndex = headerLen + length - 2;
    const receivedCrc = raw.readUInt16BE(crcIndex);
    const computedCrc = crc16x25(raw.subarray(2, crcIndex));
    const protocol = raw[headerLen];
    const serial = raw.readUInt16BE(crcIndex - 2);
    const content = raw.subarray(headerLen + 1, crcIndex - 2);

    if (stopOk) {
      frames.push({
        protocol,
        content: Buffer.from(content),
        serial,
        crcOk: receivedCrc === computedCrc,
        raw: Buffer.from(raw),
        extended,
      });
      offset += total;
    } else {
      offset += 1;
    }
  }

  return { frames, rest: buffer.subarray(offset) };
}

function alarmName(code: number): string {
  const names: Record<number, string> = {
    0x01: 'زر الطوارئ',
    0x02: 'انقطاع الكهرباء',
    0x03: 'اهتزاز',
    0x04: 'دخول سياج جغرافي',
    0x05: 'خروج من سياج جغرافي',
    0x06: 'تجاوز السرعة',
    0x09: 'اهتزاز',
    0x0e: 'بطارية ضعيفة',
    0x0f: 'بطارية ضعيفة',
    0x19: 'بطارية ضعيفة',
    0x11: 'إيقاف الجهاز',
    0x18: 'نزع الجهاز',
  };
  return names[code] ?? `إنذار 0x${code.toString(16).padStart(2, '0')}`;
}

/** فك محتوى رسالة موقع (0x12 وأخواتها). */
export function decodePosition(content: Buffer, timeZone: string): PositionMessage | null {
  if (content.length < 18) return null;

  const parts = {
    year: 2000 + content[0],
    month: content[1],
    day: content[2],
    hour: content[3],
    minute: content[4],
    second: content[5],
  };
  if (parts.month < 1 || parts.month > 12 || parts.day < 1 || parts.day > 31) return null;
  const ts = zonedTimeToUtc(parts, timeZone);

  const lengthAndSatellites = content[6];
  const satellites = lengthAndSatellites & 0x0f;

  const latRaw = content.readUInt32BE(7);
  const lonRaw = content.readUInt32BE(11);
  const speedKph = content[15];
  const flags = content.readUInt16BE(16);

  const course = flags & 0x03ff;
  const south = (flags >> 10) & 1;
  const west = (flags >> 11) & 1;
  const valid = ((flags >> 12) & 1) === 1;

  const lat = (latRaw / 1_800_000) * (south ? -1 : 1);
  const lon = (lonRaw / 1_800_000) * (west ? -1 : 1);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180 || (latRaw === 0 && lonRaw === 0)) return null;

  // معلومات الشبكة (اختيارية): MCC 2، MNC 1، LAC 2، Cell ID 3
  let mcc: number | null = null;
  let mnc: number | null = null;
  let lac: number | null = null;
  let cellId: number | null = null;
  let cursor = 18;
  if (content.length >= cursor + 8) {
    mcc = content.readUInt16BE(cursor);
    mnc = content[cursor + 2];
    lac = content.readUInt16BE(cursor + 3);
    cellId = (content[cursor + 5] << 16) | (content[cursor + 6] << 8) | content[cursor + 7];
    cursor += 8;
  }

  // بايت الحالة (ACC وغيره) إن وُجد
  let acc: boolean | null = null;
  if (content.length > cursor) {
    acc = (content[cursor] & 0x02) !== 0;
  }

  return {
    kind: 'position',
    ts,
    lat,
    lon,
    speedKph,
    course,
    satellites,
    valid,
    acc,
    mcc,
    mnc,
    lac,
    cellId,
    alarm: null,
  };
}

/** فك رسالة تسجيل الدخول: أول 8 بايتات = رقم الـ IMEI بصيغة BCD. */
export function decodeLogin(content: Buffer): LoginMessage | null {
  if (content.length < 8) return null;
  const hex = content.subarray(0, 8).toString('hex');
  const imei = hex.length === 16 && hex.startsWith('0') ? hex.slice(1) : hex;
  let model: string | null = null;
  // بعض الأجهزة تضيف بايتين لنوع الجهاز ثم منطقة زمنية
  if (content.length >= 10) {
    model = null;
  }
  return { kind: 'login', imei, model };
}

/** فك رسالة الحالة (نبضة القلب 0x13). */
export function decodeStatus(content: Buffer): StatusMessage {
  const status = content.length > 0 ? content[0] : 0;
  const alarmCode = (status >> 3) & 0x07;
  let batteryPercent: number | null = null;
  if (content.length >= 2) {
    const battery = content[1];
    if (battery <= 6) batteryPercent = Math.round((battery * 100) / 6);
    else if (battery <= 100) batteryPercent = battery;
  }
  return {
    kind: 'status',
    acc: (status & 0x02) !== 0,
    batteryPercent,
    alarm: alarmCode === 0 ? null : alarmName(alarmCode),
  };
}

export function decodeFrame(frame: Frame, timeZone: string): DecodedMessage {
  switch (frame.protocol) {
    case MSG.LOGIN: {
      const login = decodeLogin(frame.content);
      return login ?? { kind: 'unknown', protocol: frame.protocol };
    }
    case MSG.STATUS:
    case MSG.HEARTBEAT:
      return decodeStatus(frame.content);
    default: {
      if (POSITION_MESSAGES.has(frame.protocol)) {
        const pos = decodePosition(frame.content, timeZone);
        if (pos) return pos;
      }
      return { kind: 'unknown', protocol: frame.protocol };
    }
  }
}

/** ترميز تسجيل الدخول (يستخدمه المحاكي). */
export function encodeLogin(imei: string, serial: number): Buffer {
  const digits = imei.replace(/\D/g, '').padStart(16, '0').slice(-16);
  const content = Buffer.from(digits, 'hex');
  return buildFrame(MSG.LOGIN, content, serial);
}

export interface EncodePositionInput {
  ts: number;
  lat: number;
  lon: number;
  speedKph: number;
  course: number;
  satellites: number;
  acc: boolean;
  timeZone: string;
  serial: number;
  protocol?: number;
}

/** ترميز رسالة موقع (يستخدمها المحاكي). */
export function encodePosition(input: EncodePositionInput): Buffer {
  const p = toZonedParts(input.ts, input.timeZone);
  const content = Buffer.alloc(27);
  content[0] = p.year - 2000;
  content[1] = p.month;
  content[2] = p.day;
  content[3] = p.hour;
  content[4] = p.minute;
  content[5] = p.second;
  content[6] = 0xc0 | (input.satellites & 0x0f); // طول معلومات GPS = 12، وعدد الأقمار

  const lat = Math.abs(input.lat);
  const lon = Math.abs(input.lon);
  content.writeUInt32BE(Math.round(lat * 1_800_000), 7);
  content.writeUInt32BE(Math.round(lon * 1_800_000), 11);
  content[15] = Math.max(0, Math.min(255, Math.round(input.speedKph)));

  const course = Math.round(input.course) % 360;
  let flags = course & 0x03ff;
  flags |= 1 << 12; // الموقع صالح
  if (input.lat < 0) flags |= 1 << 10; // جنوب
  if (input.lon < 0) flags |= 1 << 11; // غرب
  content.writeUInt16BE(flags, 16);

  content.writeUInt16BE(602, 18); // MCC لمصر
  content[20] = 1; // MNC
  content.writeUInt16BE(0x28, 21); // LAC
  content[23] = 0x1f;
  content[24] = 0xb8;
  content[25] = 0x00;
  content[26] = input.acc ? 0x02 : 0x00; // حالة ACC (البِت الثاني)

  return buildFrame(input.protocol ?? MSG.GPS_LBS_1, content, input.serial);
}

/** ترميز نبضة قلب/حالة (0x13). */
export function encodeHeartbeat(serial: number, batteryPercent: number, acc: boolean): Buffer {
  const content = Buffer.from([acc ? 0x02 : 0x01, Math.max(0, Math.min(100, batteryPercent)), 0x50, 0x0b]);
  return buildFrame(MSG.STATUS, content, serial);
}
