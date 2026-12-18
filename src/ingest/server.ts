/**
 * سيرفر استقبال الأجهزة: TCP على منفذ واحد، يدعم بروتوكولين.
 *
 *  - GT06  (كونكس GT06N وأشباهه): إطار 78 78 ... مع CRC-ITU.
 *  - Teltonika Codec 8 / 8E (FMB/FMC مثل FMC920): مصافحة IMEI ثم حزم بيانات.
 *
 * البروتوكول يُكتشف من أول بايتات الاتصال، فالجهاز يضبط على نفس العنوان
 * ونفس المنفذ بغض النظر عن نوعه.
 */
import net from 'node:net';
import { config } from '../config';
import {
  buildAck,
  decodeFrame,
  parseStream,
  Frame,
  LoginMessage,
  PositionMessage,
  StatusMessage,
} from '../protocol/gt06';
import {
  buildHandshakeAck,
  buildTeltonikaAck,
  parseTeltonikaStream,
  TeltonikaFrame,
} from '../protocol/teltonika';
import { getDeviceByImei, insertPosition, touchDevice, upsertDeviceByImei, DeviceRow } from '../db';
import { updateTrips } from '../domain/trips';
import { evaluateGeofences } from '../domain/geofence';
import { log } from '../log';

export interface IngestStats {
  connections: number;
  gt06Frames: number;
  teltonikaPackets: number;
  crcErrors: number;
  positions: number;
  logins: number;
  lastFrameAt: number | null;
}

export const ingestStats: IngestStats = {
  connections: 0,
  gt06Frames: 0,
  teltonikaPackets: 0,
  crcErrors: 0,
  positions: 0,
  logins: 0,
  lastFrameAt: null,
};

interface Session {
  socket: net.Socket;
  device: DeviceRow | null;
  remote: string;
  protocol: 'gt06' | 'teltonika' | null;
  teltonikaIdentified: boolean;
  buffer: Buffer;
}

export function startIngestServer(port = config.ingestPort): net.Server {
  const server = net.createServer((socket) => {
    ingestStats.connections += 1;
    const remote = `${socket.remoteAddress}:${socket.remotePort}`;
    const session: Session = {
      socket,
      device: null,
      remote,
      protocol: null,
      teltonikaIdentified: false,
      buffer: Buffer.alloc(0),
    };

    log('ingest', `اتصال جديد من ${remote}`);

    socket.setTimeout(10 * 60 * 1000);
    socket.on('timeout', () => {
      log('ingest', `انتهت مهلة الاتصال مع ${remote}`);
      socket.destroy();
    });

    socket.on('data', (chunk: Buffer) => {
      session.buffer = Buffer.concat([session.buffer, chunk]);
      try {
        handleData(session);
      } catch (error) {
        log('warn', `خطأ في معالجة بيانات ${remote}: ${(error as Error).message}`);
      }
    });

    socket.on('error', (error) => {
      log('warn', `خطأ في اتصال ${remote}: ${error.message}`);
    });

    socket.on('close', () => {
      log('ingest', `انقطع الاتصال مع ${remote}${session.device ? ` (${session.device.label})` : ''}`);
    });
  });

  server.listen(port, () => {
    log('ingest', `سيرفر الأجهزة يعمل على المنفذ ${port} (TCP: GT06 + Teltonika)`);
  });

  server.on('error', (error) => {
    log('warn', `تعذّر تشغيل سيرفر الأجهزة على المنفذ ${port}: ${error.message}`);
  });

  return server;
}

function handleData(session: Session): void {
  if (session.protocol === null) {
    if (session.buffer.length < 2) return;
    // GT06 يبدأ بـ 78 78 (أو 79 79 للإطارات الطويلة)
    session.protocol = session.buffer[0] === 0x78 || session.buffer[0] === 0x79 ? 'gt06' : 'teltonika';
    log('ingest', `البروتوكول المكتشف: ${session.protocol === 'gt06' ? 'GT06' : 'Teltonika'} من ${session.remote}`);
  }

  if (session.protocol === 'gt06') {
    const { frames, rest } = parseStream(session.buffer);
    session.buffer = Buffer.from(rest);
    for (const frame of frames) handleGt06Frame(session, frame);
    return;
  }

  const { frames, rest } = parseTeltonikaStream(session.buffer, { identified: session.teltonikaIdentified });
  session.buffer = Buffer.from(rest);
  for (const frame of frames) {
    if (frame.kind === 'handshake') session.teltonikaIdentified = true;
    handleTeltonikaFrame(session, frame);
  }
}

function handleGt06Frame(session: Session, frame: Frame): void {
  ingestStats.gt06Frames += 1;
  ingestStats.lastFrameAt = Date.now();

  if (!frame.crcOk) {
    ingestStats.crcErrors += 1;
    log('warn', `إطار GT06 تالف (CRC) من ${session.remote} — تم تجاهله كما يطلب البروتوكول`);
    return;
  }

  const message = decodeFrame(frame, config.deviceTimeZone);

  if (message.kind === 'login') {
    handleLogin(session, message, frame);
    return;
  }

  if (!session.device) {
    log('warn', `رسالة GT06 قبل تسجيل الدخول من ${session.remote} — تم تجاهلها`);
    return;
  }

  if (message.kind === 'position') {
    handlePosition(session, message, frame);
  } else if (message.kind === 'status') {
    handleStatus(session, message, frame);
  } else {
    log('ingest', `رسالة غير مدعومة 0x${frame.protocol.toString(16)} من ${session.device.label} — تم الرد بـ ACK`);
    session.socket.write(buildAck(frame.protocol, frame.serial));
  }
}

function handleLogin(session: Session, message: LoginMessage, frame: Frame): void {
  const device =
    getDeviceByImei(message.imei) ?? upsertDeviceByImei(message.imei, config.defaultCompanyId, 'gt06');
  session.device = device;
  ingestStats.logins += 1;
  touchDevice(device.id, Date.now());
  session.socket.write(buildAck(frame.protocol, frame.serial));
  log('ingest', `تسجيل دخول GT06: ${device.label} (IMEI ${message.imei}) من ${session.remote}`);
}

function handlePosition(session: Session, message: PositionMessage, frame: Frame): void {
  const device = session.device!;
  const position = insertPosition({
    companyId: device.company_id,
    deviceId: device.id,
    ts: message.ts,
    lat: message.lat,
    lon: message.lon,
    speedKph: message.speedKph,
    course: message.course,
    satellites: message.satellites,
    valid: message.valid,
    acc: message.acc,
    mcc: message.mcc,
    mnc: message.mnc,
    lac: message.lac,
    cellId: message.cellId,
    protocol: 'gt06',
    source: 'device',
    raw: frame.raw.toString('hex'),
  });
  ingestStats.positions += 1;
  touchDevice(device.id, Date.now());
  updateTrips(position);
  evaluateGeofences(position);
  session.socket.write(buildAck(frame.protocol, frame.serial));
  log(
    'ingest',
    `موقع GT06 من ${device.label}: ${message.lat.toFixed(5)}, ${message.lon.toFixed(5)} بسرعة ${message.speedKph} كم/س`,
  );
}

function handleStatus(session: Session, message: StatusMessage, frame: Frame): void {
  const device = session.device!;
  touchDevice(device.id, Date.now());
  session.socket.write(buildAck(frame.protocol, frame.serial));
  log('ingest', `نبضة قلب GT06 من ${device.label}${message.acc ? ' (الكهرباء متصلة)' : ''}`);
}

function handleTeltonikaFrame(session: Session, frame: TeltonikaFrame): void {
  ingestStats.teltonikaPackets += 1;
  ingestStats.lastFrameAt = Date.now();

  if (frame.kind === 'handshake') {
    const device =
      getDeviceByImei(frame.imei) ?? upsertDeviceByImei(frame.imei, config.defaultCompanyId, 'teltonika');
    session.device = device;
    ingestStats.logins += 1;
    touchDevice(device.id, Date.now());
    session.socket.write(buildHandshakeAck());
    log('ingest', `مصافحة Teltonika: ${device.label} (IMEI ${frame.imei}) من ${session.remote}`);
    return;
  }

  if (!session.device) {
    log('warn', `بيانات Teltonika قبل المصافحة من ${session.remote} — تم تجاهلها`);
    return;
  }

  if (!frame.data.crcOk) {
    ingestStats.crcErrors += 1;
    log('warn', `حزمة Teltonika تالفة (CRC) من ${session.remote} — بدون رد حتى يعيد الجهاز الإرسال`);
    return;
  }

  const device = session.device;
  for (const record of frame.data.records) {
    if (!record.satellites && (record.lat === 0 || record.lon === 0)) continue;
    const position = insertPosition({
      companyId: device.company_id,
      deviceId: device.id,
      ts: record.ts,
      lat: record.lat,
      lon: record.lon,
      speedKph: record.speedKph,
      course: record.course,
      satellites: record.satellites,
      valid: record.satellites > 0,
      acc: record.ignition,
      mcc: null,
      mnc: null,
      lac: null,
      cellId: null,
      protocol: 'teltonika',
      ignition: record.ignition,
      odometerKm: record.odometerKm,
      altitude: record.altitude,
      source: 'device',
      raw: null,
    });
    ingestStats.positions += 1;
    updateTrips(position);
    evaluateGeofences(position);
  }
  touchDevice(device.id, Date.now());
  session.socket.write(buildTeltonikaAck(frame.data.records.length));
  const first = frame.data.records[0];
  if (first) {
    log(
      'ingest',
      `موقع Teltonika (codec 0x${frame.data.codec.toString(16)}) من ${device.label}: ` +
        `${first.lat.toFixed(5)}, ${first.lon.toFixed(5)} بسرعة ${first.speedKph} كم/س · ${frame.data.records.length} سجل`,
    );
  }
}
