/**
 * بروتوكول Teltonika (Codec 8 و Codec 8 Extended) — أجهزة FMB/FMC مثل FMC920.
 *
 * شكل الاتصال عبر TCP:
 *   1) المصافحة: طول (2 بايت) + IMEI نصي، ويرد السيرفر ببايت 0x01 للقبول.
 *   2) البيانات: 00000000 | طول البيانات (4) | رقم الكوديك (1) | عدد السجلات (1) |
 *      السجلات | عدد السجلات (1) | CRC-16/IBM (4)
 *   3) رد السيرفر: 4 بايت بعدد السجلات المقبولة.
 *
 * مراجع: وثيقة Teltonika "Data Acquisition Protocols" (Codec 8 / 8E)،
 * ومقارنة مع traccar لتأكيد حدود الحقول.
 */

export const CODEC_8 = 0x08;
export const CODEC_8_EXT = 0x8e;

export interface TeltonikaRecord {
  ts: number;
  lat: number;
  lon: number;
  altitude: number;
  course: number;
  satellites: number;
  speedKph: number;
  eventId: number;
  ignition: boolean | null;
  odometerKm: number | null;
  io: Record<string, number>;
}

export interface TeltonikaData {
  codec: number;
  records: TeltonikaRecord[];
  crcOk: boolean;
  raw: Buffer;
}

export type TeltonikaFrame =
  | { kind: 'handshake'; imei: string; raw: Buffer }
  | { kind: 'data'; data: TeltonikaData; raw: Buffer };

/** CRC-16/IBM (ARC): عكس البتات، بداية 0000، بلا XOR نهائي. */
export function crc16Ibm(buf: Buffer): number {
  let crc = 0x0000;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
    }
  }
  return crc & 0xffff;
}

/** رد السيرفر بعد استلام بيانات: عدد السجلات المقبولة. */
export function buildTeltonikaAck(count: number): Buffer {
  const ack = Buffer.alloc(4);
  ack.writeUInt32BE(count, 0);
  return ack;
}

/** رد المصافحة: 0x01 = مقبول. */
export function buildHandshakeAck(): Buffer {
  return Buffer.from([0x01]);
}

/**
 * يقرأ إطارات Teltonika من مخزن TCP: مصافحة أولًا ثم حزم بيانات.
 * يعيد الإطارات والبايتات غير المكتملة.
 */
export function parseTeltonikaStream(
  buffer: Buffer,
  state: { identified: boolean },
): { frames: TeltonikaFrame[]; rest: Buffer } {
  const frames: TeltonikaFrame[] = [];
  let offset = 0;

  while (offset < buffer.length) {
    const available = buffer.length - offset;

    if (!state.identified) {
      if (available < 2) break;
      const length = buffer.readUInt16BE(offset);
      if (length < 5 || length > 32) {
        offset += 1; // ليس مصافحة صحيحة
        continue;
      }
      if (available < 2 + length) break;
      const imei = buffer.subarray(offset + 2, offset + 2 + length).toString('ascii');
      if (!/^\d{6,20}$/.test(imei)) {
        offset += 1;
        continue;
      }
      frames.push({ kind: 'handshake', imei, raw: buffer.subarray(offset, offset + 2 + length) });
      state.identified = true;
      offset += 2 + length;
      continue;
    }

    if (available < 9) break; // 4 تمهيد + 4 طول + 1 كوديك
    const preamble = buffer.readUInt32BE(offset);
    if (preamble !== 0) {
      offset += 1; // بايتات غير متوقعة: نبحث عن بداية جديدة
      continue;
    }
    const dataLength = buffer.readUInt32BE(offset + 4);
    const total = 8 + dataLength + 4; // تمهيد + طول + بيانات + CRC
    if (dataLength < 3 || dataLength > 65536) {
      offset += 1;
      continue;
    }
    if (available < total) break;

    const raw = buffer.subarray(offset, offset + total);
    const dataField = raw.subarray(8, 8 + dataLength);
    const receivedCrc = raw.readUInt32BE(8 + dataLength);
    const computedCrc = crc16Ibm(dataField);
    const decoded = decodeTeltonikaData(dataField);
    if (decoded) {
      frames.push({ kind: 'data', data: { ...decoded, crcOk: receivedCrc === computedCrc, raw }, raw });
    }
    offset += total;
  }

  return { frames, rest: buffer.subarray(offset) };
}

/** يفك حزمة بيانات (بدون التمهيد والطول والـ CRC). */
export function decodeTeltonikaData(dataField: Buffer): Omit<TeltonikaData, 'crcOk' | 'raw'> | null {
  if (dataField.length < 3) return null;
  const codec = dataField[0];
  if (codec !== CODEC_8 && codec !== CODEC_8_EXT) return null;
  const extended = codec === CODEC_8_EXT;
  const count = dataField[1];
  const records: TeltonikaRecord[] = [];
  let offset = 2;

  const need = (bytes: number): boolean => offset + bytes <= dataField.length;

  for (let i = 0; i < count; i++) {
    if (!need(24)) return null;
    const ts = Number(dataField.readBigInt64BE(offset));
    offset += 8;
    offset += 1; // الأولوية

    const lon = dataField.readInt32BE(offset) / 1e7;
    offset += 4;
    const lat = dataField.readInt32BE(offset) / 1e7;
    offset += 4;
    const altitude = dataField.readInt16BE(offset);
    offset += 2;
    const course = dataField.readUInt16BE(offset);
    offset += 2;
    const satellites = dataField[offset];
    offset += 1;
    const speedKph = dataField.readUInt16BE(offset);
    offset += 2;

    const eventId = extended ? dataField.readUInt16BE(offset) : dataField[offset];
    offset += extended ? 2 : 1;
    offset += extended ? 2 : 1; // عدد عناصر IO الكلي

    const io: Record<string, number> = {};
    for (const size of [1, 2, 4, 8] as const) {
      const groupCount = extended ? dataField.readUInt16BE(offset) : dataField[offset];
      offset += extended ? 2 : 1;
      for (let j = 0; j < groupCount; j++) {
        const id = extended ? dataField.readUInt16BE(offset) : dataField[offset];
        offset += extended ? 2 : 1;
        if (!need(size)) return null;
        let value = 0;
        if (size === 1) value = dataField[offset];
        else if (size === 2) value = dataField.readUInt16BE(offset);
        else if (size === 4) value = dataField.readUInt32BE(offset);
        else value = Number(dataField.readBigUInt64BE(offset));
        offset += size;
        io[String(id)] = value;
      }
    }

    // الكوديك 8 الموسّع: عناصر متغيرة الطول
    if (extended) {
      if (!need(2)) return null;
      const xCount = dataField.readUInt16BE(offset);
      offset += 2;
      for (let j = 0; j < xCount; j++) {
        if (!need(4)) return null;
        const id = dataField.readUInt16BE(offset);
        const length = dataField.readUInt16BE(offset + 2);
        offset += 4;
        if (!need(length)) return null;
        offset += length;
        io[`x${id}`] = length;
      }
    }

    records.push({
      ts,
      lat,
      lon,
      altitude,
      course,
      satellites,
      speedKph,
      eventId,
      ignition: io['239'] !== undefined ? io['239'] === 1 : null,
      odometerKm: io['16'] !== undefined ? io['16'] / 1000 : null,
      io,
    });
  }

  return { codec, records };
}

export interface EncodeTeltonikaInput {
  records: Array<{
    ts: number;
    lat: number;
    lon: number;
    speedKph: number;
    course: number;
    satellites: number;
    ignition: boolean;
    odometerKm: number;
  }>;
  codec?: number;
}

/** بناء حزمة Codec 8/8E (يستخدمها المحاكي). */
export function encodeTeltonikaData(input: EncodeTeltonikaInput): Buffer {
  const codec = input.codec ?? CODEC_8;
  const extended = codec === CODEC_8_EXT;
  const parts: Buffer[] = [];

  const head = Buffer.from([codec, input.records.length]);
  parts.push(head);

  for (const record of input.records) {
    const fixed = Buffer.alloc(24);
    fixed.writeBigInt64BE(BigInt(record.ts), 0);
    fixed[8] = 1; // الأولوية
    fixed.writeInt32BE(Math.round(record.lon * 1e7), 9);
    fixed.writeInt32BE(Math.round(record.lat * 1e7), 13);
    fixed.writeInt16BE(0, 17); // الارتفاع
    fixed.writeUInt16BE(Math.round(record.course) % 360, 19);
    fixed[21] = record.satellites;
    fixed.writeUInt16BE(Math.round(record.speedKph), 22);
    parts.push(fixed);

    const io: Buffer[] = [];
    const odo = Buffer.alloc(4);
    odo.writeUInt32BE(Math.round(record.odometerKm * 1000), 0);

    if (extended) {
      io.push(Buffer.from([0x00, 0xf0])); // الحدث 240 = حركة
      io.push(Buffer.from([0x00, 0x05])); // إجمالي عناصر IO = 5
      io.push(Buffer.from([0x00, 0x03])); // عناصر بايت واحد: 3
      io.push(Buffer.from([0x00, 0xef, record.ignition ? 1 : 0])); // 239 = الكهرباء
      io.push(Buffer.from([0x00, 0xf0, record.speedKph > 0 ? 1 : 0])); // 240 = حركة
      io.push(Buffer.from([0x00, 0x15, 4])); // 21 = قوة الإشارة
      io.push(Buffer.from([0x00, 0x00])); // عناصر بايتين: 0
      io.push(Buffer.from([0x00, 0x01])); // عناصر 4 بايت: 1
      io.push(Buffer.from([0x00, 0x10])); // 16 = العدّاد
      io.push(odo);
      io.push(Buffer.from([0x00, 0x00])); // عناصر 8 بايت: 0
      io.push(Buffer.from([0x00, 0x00])); // عناصر متغيرة الطول: 0
    } else {
      io.push(Buffer.from([0xf0])); // الحدث 240
      io.push(Buffer.from([0x05])); // إجمالي عناصر IO = 5
      io.push(Buffer.from([0x03])); // عناصر بايت واحد: 3
      io.push(Buffer.from([0xef, record.ignition ? 1 : 0]));
      io.push(Buffer.from([0xf0, record.speedKph > 0 ? 1 : 0]));
      io.push(Buffer.from([0x15, 4]));
      io.push(Buffer.from([0x01])); // عناصر بايتين: 1
      io.push(Buffer.from([0x42, 0x2e, 0xe0])); // 66 = جهد الكهرباء 12000 mV
      io.push(Buffer.from([0x01])); // عناصر 4 بايت: 1
      io.push(Buffer.from([0x10]));
      io.push(odo);
      io.push(Buffer.from([0x00])); // عناصر 8 بايت: 0
    }
    parts.push(...io);
  }

  parts.push(Buffer.from([input.records.length])); // عدد السجلات مرة ثانية
  const dataField = Buffer.concat(parts);

  const preamble = Buffer.alloc(8);
  preamble.writeUInt32BE(0, 0);
  preamble.writeUInt32BE(dataField.length, 4);

  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc16Ibm(dataField), 0);

  return Buffer.concat([preamble, dataField, crc]);
}

/** حزمة المصافحة: طول + IMEI نصي. */
export function encodeTeltonikaHandshake(imei: string): Buffer {
  const imeiBuffer = Buffer.from(imei, 'ascii');
  const head = Buffer.alloc(2);
  head.writeUInt16BE(imeiBuffer.length, 0);
  return Buffer.concat([head, imeiBuffer]);
}
