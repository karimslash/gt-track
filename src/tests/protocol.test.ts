/**
 * اختبارات البروتوكول: نتأكد أن فك الإطارات وبناء الردود مطابق للمواصفات،
 * باستخدام أمثلة حقيقية من وثيقة Concox GT06، وأمثلة مبنية لـ Teltonika.
 *
 * التشغيل: npm test
 */
import assert from 'node:assert/strict';
import {
  buildAck,
  crc16x25,
  decodeFrame,
  encodeLogin,
  encodePosition,
  parseStream,
} from '../protocol/gt06';
import {
  crc16Ibm,
  encodeTeltonikaData,
  encodeTeltonikaHandshake,
  parseTeltonikaStream,
} from '../protocol/teltonika';

const TZ = 'Africa/Cairo';
let passed = 0;

function check(name: string, fn: () => void): void {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    console.error(`  ✗ ${name}`);
    throw error;
  }
}

function hex(value: string): Buffer {
  return Buffer.from(value.replace(/\s+/g, ''), 'hex');
}

console.log('GT06');

check('CRC-ITU يطابق مثال تسجيل الدخول في المواصفات', () => {
  const frame = hex('78 78 0D 01 01 23 45 67 89 01 23 45 00 01 8C DD 0D 0A');
  const computed = crc16x25(frame.subarray(2, frame.length - 4));
  assert.equal(computed, 0x8cdd);
});

check('فك إطار تسجيل الدخول: IMEI صحيح و CRC سليم', () => {
  const frame = hex('78 78 0D 01 01 23 45 67 89 01 23 45 00 01 8C DD 0D 0A');
  const { frames } = parseStream(frame);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].crcOk, true);
  assert.equal(frames[0].serial, 1);
  const message = decodeFrame(frames[0], TZ);
  assert.equal(message.kind, 'login');
  if (message.kind === 'login') assert.equal(message.imei, '123456789012345');
});

check('رد السيرفر على تسجيل الدخول مطابق للمواصفات', () => {
  const expected = hex('78 78 05 01 00 01 D9 DC 0D 0A');
  assert.deepEqual(buildAck(0x01, 1), expected);
});

check('فك مثال الموقع من وثيقة Concox (تحويل الإحداثيات)', () => {
  // ملاحظة: الـ CRC المطبوع في مثال الوثيقة لا يطابق بايتات المثال نفسه،
  // لذلك نتحقق هنا من تحويل الإحداثيات فقط، والـ CRC مُختبَر أدناه على
  // إطارات حقيقية ملتقطة من أجهزة.
  const frame = hex(
    '78 78 1F 12 0B 08 1D 11 2E 10 CC 02 7A C7 EB 0C 46 58 49 00 14 8F 01 CC 00 28 7D 00 1F B8 00 03 80 81 0D 0A',
  );
  const { frames } = parseStream(frame);
  assert.equal(frames.length, 1);
  const message = decodeFrame(frames[0], TZ);
  assert.equal(message.kind, 'position');
  if (message.kind !== 'position') return;
  // القيم محسوبة من بايتات المثال نفسه: 0x027AC7EB / 1,800,000 و 0x0C465849 / 1,800,000
  assert.ok(Math.abs(message.lat + 23.111668) < 0.001, `lat=${message.lat}`);
  assert.ok(Math.abs(message.lon - 114.409285) < 0.001, `lon=${message.lon}`);
  assert.equal(message.speedKph, 0);
  assert.equal(message.course, 143);
  assert.equal(message.satellites, 12);
  assert.equal(message.valid, true);
  assert.equal(message.mcc, 460);
});

check('CRC لإطارات حقيقية ملتقطة من أجهزة GT06', () => {
  const captured = [
    '787805120099abec0d0a',
    '78780D01086471700328358100093F040D0A',
    '787813111a0b070d1a310281f7007a0099e015165e3f0d0a',
    '78782616170A080C0E24C0027C58AD0C2B8B0100454E0901CC0025030328E7A0005D4B13021EC373170D0A',
    '78780a130604ea04000006bc8a0d0a',
  ];
  for (const packet of captured) {
    const { frames, rest } = parseStream(hex(packet));
    assert.equal(frames.length, 1, `إطار واحد متوقع من ${packet}`);
    assert.equal(rest.length, 0);
    assert.equal(frames[0].crcOk, true, `CRC غير مطابق في ${packet}`);
  }
});

check('IMEI من إطار تسجيل دخول حقيقي', () => {
  const { frames } = parseStream(hex('78780D01086471700328358100093F040D0A'));
  const message = decodeFrame(frames[0], TZ);
  assert.equal(message.kind, 'login');
  if (message.kind === 'login') assert.equal(message.imei, '864717003283581');
});

check('إطار تالف يُرفض ولا يوقف القراءة', () => {
  const good = hex('78 78 0D 01 01 23 45 67 89 01 23 45 00 01 8C DD 0D 0A');
  const bad = Buffer.from(good);
  bad[9] = 0xff; // تغيير بايت من الـ IMEI
  const { frames } = parseStream(Buffer.concat([bad, good]));
  assert.equal(frames.length, 2);
  assert.equal(frames[0].crcOk, false);
  assert.equal(frames[1].crcOk, true);
});

check('دورة كاملة: ترميز موقع ثم فكه', () => {
  const ts = Date.UTC(2026, 11, 18, 6, 30, 0);
  const buffer = encodePosition({
    ts,
    lat: 30.7185,
    lon: 31.259,
    speedKph: 72,
    course: 128,
    satellites: 10,
    acc: true,
    timeZone: TZ,
    serial: 7,
  });
  const { frames } = parseStream(buffer);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].crcOk, true);
  const message = decodeFrame(frames[0], TZ);
  assert.equal(message.kind, 'position');
  if (message.kind !== 'position') return;
  assert.ok(Math.abs(message.lat - 30.7185) < 0.00001);
  assert.ok(Math.abs(message.lon - 31.259) < 0.00001);
  assert.equal(message.speedKph, 72);
  assert.equal(message.course, 128);
  assert.equal(message.acc, true);
  // الوقت المحلي المحفوظ = نفس اللحظة (فارق توقيت القاهرة)
  assert.ok(Math.abs(message.ts - ts) <= 2000, `${message.ts} مقابل ${ts}`);
});

check('ترميز تسجيل الدخول يعطي نفس الـ IMEI', () => {
  const buffer = encodeLogin('864035041234501', 3);
  const { frames } = parseStream(buffer);
  const message = decodeFrame(frames[0], TZ);
  assert.equal(message.kind, 'login');
  if (message.kind === 'login') assert.equal(message.imei, '864035041234501');
});

console.log('Teltonika');

check('CRC-16/IBM معروف (اختبار ASCII 123456789)', () => {
  // CRC-16/IBM لقيمة "123456789" = 0xBB3D
  assert.equal(crc16Ibm(Buffer.from('123456789', 'ascii')), 0xbb3d);
});

check('مصافحة Teltonika: الطول + IMEI', () => {
  const buffer = encodeTeltonikaHandshake('861234567890123');
  assert.equal(buffer.readUInt16BE(0), 15);
  assert.equal(buffer.subarray(2).toString('ascii'), '861234567890123');
  const { frames } = parseTeltonikaStream(buffer, { identified: false });
  assert.equal(frames.length, 1);
  assert.equal(frames[0].kind, 'handshake');
});

for (const codec of [0x08, 0x8e]) {
  check(`Codec 0x${codec.toString(16)}: ترميز ثم فك`, () => {
    const ts = Date.UTC(2026, 11, 18, 6, 30, 0);
    const packet = encodeTeltonikaData({
      codec,
      records: [
        {
          ts,
          lat: 30.0444,
          lon: 31.2357,
          speedKph: 65,
          course: 220,
          satellites: 11,
          ignition: true,
          odometerKm: 123.456,
        },
      ],
    });
    const { frames } = parseTeltonikaStream(packet, { identified: true });
    assert.equal(frames.length, 1);
    if (frames[0].kind !== 'data') throw new Error('لم تُقرأ كحزمة بيانات');
    assert.equal(frames[0].data.crcOk, true);
    assert.equal(frames[0].data.codec, codec);
    const record = frames[0].data.records[0];
    assert.equal(record.ts, ts);
    assert.ok(Math.abs(record.lat - 30.0444) < 0.0000001);
    assert.ok(Math.abs(record.lon - 31.2357) < 0.0000001);
    assert.equal(record.speedKph, 65);
    assert.equal(record.satellites, 11);
    assert.equal(record.ignition, true);
    assert.ok(Math.abs((record.odometerKm ?? 0) - 123.456) < 0.001);
  });
}

check('حزمة Teltonika تالفة تُكتشف', () => {
  const packet = encodeTeltonikaData({
    records: [
      { ts: Date.now(), lat: 30, lon: 31, speedKph: 10, course: 0, satellites: 5, ignition: false, odometerKm: 1 },
    ],
  });
  packet[12] ^= 0xff;
  const { frames } = parseTeltonikaStream(packet, { identified: true });
  assert.equal(frames.length, 1);
  if (frames[0].kind !== 'data') throw new Error('لم تُقرأ كحزمة بيانات');
  assert.equal(frames[0].data.crcOk, false);
});

console.log(`\nنجح ${passed} اختبارًا.`);
