import path from 'node:path';

/**
 * إعدادات التشغيل. كل شيء قابل للتغيير من متغيرات البيئة،
 * والقيم الافتراضية كافية لتشغيل النسخة التجريبية بأمر واحد.
 */
export const config = {
  /** منفذ استقبال الأجهزة (بروتوكول GT06 عبر TCP) */
  ingestPort: Number(process.env.INGEST_PORT ?? 5023),
  /** منفذ لوحة التحكم على المتصفح */
  httpPort: Number(process.env.HTTP_PORT ?? 3000),
  /** مسار قاعدة البيانات (ملف واحد، يُنشأ تلقائيًا) */
  dbPath: process.env.DB_PATH ?? path.join(process.cwd(), 'data', 'tracker.db'),
  /** الشركة الافتراضية التي تُسجَّل عليها الأجهزة الجديدة في هذه النسخة */
  defaultCompanyId: process.env.COMPANY_ID ?? 'cmp_demo',
  defaultCompanyName: process.env.COMPANY_NAME ?? 'شركة النقل التجريبية',
  /** المنطقة الزمنية التي ترسل بها الأجهزة وقتها (مصر افتراضيًا) */
  deviceTimeZone: process.env.DEVICE_TIMEZONE ?? 'Africa/Cairo',
  /** لوحة التحكم تعرض بتوقيت القاهرة */
  displayTimeZone: process.env.DISPLAY_TIMEZONE ?? 'Africa/Cairo',
  /** جهاز يُعتبر غير متصل إذا لم يرسل شيئًا خلال هذه المدة */
  offlineAfterSeconds: Number(process.env.OFFLINE_AFTER_SECONDS ?? 120),
  /** أقل مدة توقف تُنهي الرحلة */
  tripStopMinutes: Number(process.env.TRIP_STOP_MINUTES ?? 3),
  /** فاصل إرسال المحاكي بالمللي ثانية */
  simIntervalMs: Number(process.env.SIM_INTERVAL_MS ?? 5000),
  /** تشغيل المحاكي مع السيرفر */
  withSimulator: process.argv.includes('--with-simulator'),
};
