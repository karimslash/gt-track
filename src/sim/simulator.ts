/**
 * محاكي أجهزة GT06 و Teltonika.
 *
 * يتصل بسيرفر الاستقبال على نفس المنفذ الذي يتصل به الجهاز الحقيقي، ويسجّل
 * الدخول بنفس رقم الـ IMEI، ثم يرسل مواقع بنفس شكل الإطار الحقيقي.
 *
 * الحركة ليست خطًا مستقيمًا: تسارع وفرملة، حدود سرعة مختلفة، وتوقفات
 * مجدولة (إشارة، تحميل، تفتيش) وتوقف طويل عند نهاية المسار — وهو ما يجعل
 * اشتقاق الرحلات من البيانات له معنى.
 */
import net from 'node:net';
import { config } from '../config';
import { encodeHeartbeat, encodeLogin, encodePosition, parseStream } from '../protocol/gt06';
import { encodeTeltonikaData, encodeTeltonikaHandshake } from '../protocol/teltonika';
import { buildPolyline, positionAt, Polyline } from './polyline';
import { VehicleSpec, VEHICLES } from './routes';
import { log } from '../log';

const MAX_ACCEL_KPH_PER_SECOND = 7;
const MAX_BRAKE_KPH_PER_SECOND = 11;

export class SimulatedVehicle {
  private line: Polyline;
  private distanceKm: number;
  private direction: 1 | -1 = 1;
  private pausedUntil = 0;
  private pausedAtKm: number | null = null;
  private serial = 0;
  private socket: net.Socket | null = null;
  private timer: NodeJS.Timeout | null = null;
  private tickCount = 0;
  private lastTick = Date.now();
  private speedKph = 0;
  private receivedAcks = 0;
  private odometerKm = 0;
  private ticking = false;

  constructor(
    private spec: VehicleSpec,
    private host: string,
    private port: number,
    private intervalMs: number,
    private speedFactor: number,
  ) {
    this.line = buildPolyline(spec.route.points);
    this.distanceKm = spec.startOffsetKm;
  }

  get stats() {
    return {
      name: this.spec.name,
      imei: this.spec.imei,
      acks: this.receivedAcks,
      distanceKm: Number(this.distanceKm.toFixed(2)),
      speedKph: Math.round(this.speedKph),
    };
  }

  start(): void {
    this.connect();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.socket?.destroy();
    this.socket = null;
  }

  private nextSerial(): number {
    this.serial = (this.serial + 1) & 0xffff;
    return this.serial;
  }

  private connect(): void {
    const socket = net.connect(this.port, this.host, () => {
      log('sim', `${this.spec.name}: اتصل بالسيرفر ${this.host}:${this.port}`);
      if (this.spec.protocol === 'teltonika') {
        socket.write(encodeTeltonikaHandshake(this.spec.imei));
      } else {
        socket.write(encodeLogin(this.spec.imei, this.nextSerial()));
        this.startTicking();
      }
    });

    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (this.spec.protocol === 'teltonika') {
        if (!this.ticking && buffer.length >= 1 && buffer[0] === 0x01) {
          buffer = buffer.subarray(1);
          this.startTicking();
        }
        while (buffer.length >= 4) {
          this.receivedAcks += buffer.readUInt32BE(0) > 0 ? 1 : 0;
          buffer = buffer.subarray(4);
        }
        return;
      }
      const { frames, rest } = parseStream(buffer);
      buffer = Buffer.from(rest);
      this.receivedAcks += frames.length;
    });

    socket.on('error', (error) => {
      log('warn', `${this.spec.name}: خطأ في الاتصال (${error.message}) — إعادة المحاولة بعد 5 ثوان`);
    });

    socket.on('close', () => {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      this.ticking = false;
      setTimeout(() => this.connect(), 5000);
    });

    this.socket = socket;
  }

  private startTicking(): void {
    if (this.ticking) return;
    this.ticking = true;
    this.lastTick = Date.now();
    this.timer = setInterval(() => this.tick(), this.intervalMs);
  }

  /** أقرب توقف مجدول في اتجاه السير، أو نهاية المسار. */
  private nextStopKm(): { km: number; seconds: number; reason: string } {
    const stops = this.spec.route.stops;
    if (this.direction === 1) {
      const upcoming = stops.filter((stop) => stop.atKm > this.distanceKm + 0.05);
      if (upcoming.length) {
        const next = upcoming.reduce((a, b) => (a.atKm < b.atKm ? a : b));
        return { km: next.atKm, seconds: next.seconds, reason: next.reason };
      }
      return { km: this.line.total, seconds: this.spec.endPauseSeconds, reason: 'نهاية الخط' };
    }
    const upcoming = stops.filter((stop) => stop.atKm < this.distanceKm - 0.05);
    if (upcoming.length) {
      const next = upcoming.reduce((a, b) => (a.atKm > b.atKm ? a : b));
      return { km: next.atKm, seconds: next.seconds, reason: next.reason };
    }
    return { km: 0, seconds: this.spec.endPauseSeconds, reason: 'نهاية الخط' };
  }

  private tick(): void {
    const now = Date.now();
    const dt = Math.min(60, (now - this.lastTick) / 1000);
    this.lastTick = now;
    this.tickCount += 1;

    const stop = this.nextStopKm();
    const distanceToStop = Math.abs(stop.km - this.distanceKm);

    let targetSpeed = 0;
    if (now >= this.pausedUntil) {
      if (this.pausedAtKm !== null) {
        // انتهى التوقف: عودة في الاتجاه الآخر إن كنا على طرف المسار
        if (distanceToStop < 0.1 && (stop.km === 0 || stop.km === this.line.total)) {
          this.direction = this.direction === 1 ? -1 : 1;
        }
        this.pausedAtKm = null;
      }
      if (distanceToStop < 0.08) {
        targetSpeed = 0;
      } else if (distanceToStop < 0.7) {
        targetSpeed = Math.min(this.spec.baseSpeed, 28); // تهدئة قبل التوقف
      } else if (this.distanceKm < 1.2 || this.distanceKm > this.line.total - 1.2) {
        targetSpeed = Math.min(this.spec.baseSpeed, 52); // داخل الكتلة السكنية
      } else {
        targetSpeed = this.spec.baseSpeed * (0.94 + Math.random() * 0.12);
      }
    }

    const delta = targetSpeed - this.speedKph;
    const limit = delta > 0 ? MAX_ACCEL_KPH_PER_SECOND * dt : MAX_BRAKE_KPH_PER_SECOND * dt;
    this.speedKph = Math.max(0, this.speedKph + Math.max(-limit, Math.min(limit, delta)));

    const stepKm = (this.speedKph / 3600) * dt * this.speedFactor;
    this.distanceKm += stepKm * this.direction;
    this.odometerKm += stepKm;

    if (this.distanceKm >= this.line.total) this.distanceKm = this.line.total;
    if (this.distanceKm <= 0) this.distanceKm = 0;

    // الوصول إلى نقطة التوقف
    if (now >= this.pausedUntil && Math.abs(stop.km - this.distanceKm) < 0.03 && this.speedKph < 3) {
      this.speedKph = 0;
      this.distanceKm = stop.km;
      this.pausedUntil = now + stop.seconds * 1000;
      this.pausedAtKm = stop.km;
      log('sim', `${this.spec.name}: توقف عند كم ${stop.km.toFixed(1)} — ${stop.reason} (${stop.seconds} ثانية)`);
    }

    const point = positionAt(this.line, this.distanceKm);
    const jitter = 0.000015;
    const lat = point.lat + (Math.random() - 0.5) * jitter;
    const lon = point.lon + (Math.random() - 0.5) * jitter;
    const satellites = this.speedKph > 0 ? 9 + Math.floor(Math.random() * 4) : 6 + Math.floor(Math.random() * 4);

    if (this.spec.protocol === 'teltonika') {
      this.socket?.write(
        encodeTeltonikaData({
          records: [
            {
              ts: now,
              lat,
              lon,
              speedKph: this.speedKph,
              course: point.course,
              satellites,
              ignition: this.speedKph > 0,
              odometerKm: this.odometerKm,
            },
          ],
        }),
      );
    } else {
      this.socket?.write(
        encodePosition({
          ts: now,
          lat,
          lon,
          speedKph: this.speedKph,
          course: point.course,
          satellites,
          acc: this.speedKph > 0,
          timeZone: config.deviceTimeZone,
          serial: this.nextSerial(),
        }),
      );
      if (this.tickCount % 6 === 0) {
        this.socket?.write(encodeHeartbeat(this.nextSerial(), 86, this.speedKph > 0));
      }
    }

    if (this.tickCount % 12 === 1) {
      log(
        'sim',
        `${this.spec.name}: ${lat.toFixed(5)}, ${lon.toFixed(5)} · ${Math.round(this.speedKph)} كم/س · ` +
          `كم ${this.distanceKm.toFixed(1)}/${this.line.total.toFixed(1)} · ردود ${this.receivedAcks}`,
      );
    }
  }
}

/** يبدأ كل المركبات التجريبية. */
export function startSimulator(options?: {
  host?: string;
  port?: number;
  intervalMs?: number;
  speedFactor?: number;
}): SimulatedVehicle[] {
  const host = options?.host ?? '127.0.0.1';
  const port = options?.port ?? config.ingestPort;
  const intervalMs = options?.intervalMs ?? config.simIntervalMs;
  const speedFactor = options?.speedFactor ?? Number(process.env.SIM_SPEED_FACTOR ?? 1);

  const vehicles = VEHICLES.map((spec) => new SimulatedVehicle(spec, host, port, intervalMs, speedFactor));
  log(
    'sim',
    `بدء المحاكي: ${vehicles.length} مركبات، إشارة كل ${intervalMs / 1000} ثانية (معامل السرعة ${speedFactor})`,
  );
  vehicles.forEach((vehicle) => vehicle.start());
  return vehicles;
}

if (require.main === module) {
  startSimulator();
  process.on('SIGINT', () => process.exit(0));
}
