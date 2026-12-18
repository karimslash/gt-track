/**
 * نقطة التشغيل: قاعدة البيانات + سيرفر الأجهزة + لوحة التحكم،
 * ومعها المحاكي إن طُلب (npm run demo).
 */
import { config } from './config';
import { getDb, initDb, listCompanies } from './db';
import { startIngestServer } from './ingest/server';
import { startHttpServer } from './http/server';
import { closeStaleTrips } from './domain/trips';
import { startSimulator } from './sim/simulator';
import { log } from './log';

initDb();
closeStaleTrips();

// ملء يوم تجريبي تلقائيًا عند أول تشغيل (أو بعد إعادة نشر على استضافة قرصها مؤقت).
// يمكن إيقافه بمتغير البيئة SEED_ON_START=0.
const positionCount = (getDb().prepare('SELECT COUNT(*) AS count FROM positions').get() as { count: number }).count;
if (positionCount === 0 && process.env.SEED_ON_START !== '0') {
  const { seedDay } = require('./sim/seed') as typeof import('./sim/seed');
  log('db', 'قاعدة البيانات فارغة: توليد يوم تجريبي قبل التشغيل');
  seedDay();
}

const companies = listCompanies();
log('db', `قاعدة البيانات جاهزة: ${config.dbPath}`);
for (const company of companies) log('db', `الشركة: ${company.name} (${company.id})`);

const ingest = startIngestServer();
const httpServer = startHttpServer();

if (config.withSimulator) {
  setTimeout(() => startSimulator(), 700);
  log('sim', 'المحاكي سيعمل تلقائيًا (3 مركبات: GT06 ×2 و Teltonika ×1)');
} else {
  log('http', 'للتجربة بدون أجهزة: npm run demo (يشغّل المحاكي مع السيرفر)');
}

function shutdown(): void {
  log('http', 'إيقاف السيرفرات...');
  httpServer.close();
  ingest.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
