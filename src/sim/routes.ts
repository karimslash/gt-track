/** المسارات والمركبات التجريبية: نقاط حقيقية على الطرق المصرية. */
export type LatLon = [number, number];

export interface Route {
  name: string;
  points: LatLon[];
  /** توقف مجدول على المسار: عند مسافة معينة بالكيلومتر */
  stops: Array<{ atKm: number; seconds: number; reason: string }>;
}

export const ROUTES: Record<string, Route> = {
  mitGhamrCairo: {
    name: 'ميت غمر ← القاهرة',
    points: [
      [30.7185, 31.259],
      [30.6552, 31.2413],
      [30.5836, 31.2262],
      [30.5091, 31.2052],
      [30.4641, 31.1848], // بنها
      [30.3502, 31.1958],
      [30.2461, 31.2001],
      [30.179, 31.206], // قليوب
      [30.1052, 31.2254],
      [30.0444, 31.2357], // القاهرة
    ],
    stops: [
      { atKm: 22, seconds: 55, reason: 'إشارة مرور / تحميل' },
      { atKm: 48, seconds: 40, reason: 'تفتيش طريق' },
    ],
  },
  mansouraTanta: {
    name: 'المنصورة ← طنطا',
    points: [
      [31.0409, 31.3785],
      [31.055, 31.376],
      [31.0021, 31.3012],
      [30.9667, 31.25], // سمنود
      [30.9706, 31.1669], // المحلة الكبرى
      [30.8842, 31.0842],
      [30.7865, 31.0004], // طنطا
    ],
    stops: [{ atKm: 17, seconds: 70, reason: 'تحميل بضاعة' }],
  },
  cairoLoop: {
    name: 'دائري داخل القاهرة',
    points: [
      [30.0511, 31.3656], // مدينة نصر
      [30.091, 31.34], // مصر الجديدة
      [30.09, 31.32],
      [30.0752, 31.28],
      [30.06, 31.22], // الزمالك
      [30.0444, 31.2357], // وسط البلد
      [30.0455, 31.2622],
      [30.0511, 31.3656],
    ],
    stops: [
      { atKm: 6, seconds: 60, reason: 'تسليم طلب' },
      { atKm: 14, seconds: 45, reason: 'زحمة مرورية' },
    ],
  },
};

export interface VehicleSpec {
  imei: string;
  name: string;
  protocol: 'gt06' | 'teltonika';
  route: Route;
  /** السرعة المعتادة على الطريق السريع كم/س */
  baseSpeed: number;
  /** مدة التوقف عند نهاية المسار (أطول من 3 دقائق = تُغلق الرحلة) */
  endPauseSeconds: number;
  startOffsetKm: number;
}

export const VEHICLES: VehicleSpec[] = [
  {
    imei: '864035041234501',
    name: 'عربية 1 — ميت غمر / القاهرة',
    protocol: 'gt06',
    route: ROUTES.mitGhamrCairo,
    baseSpeed: 84,
    endPauseSeconds: 240,
    startOffsetKm: 6,
  },
  {
    imei: '864035041234502',
    name: 'عربية 2 — المنصورة / طنطا',
    protocol: 'gt06',
    route: ROUTES.mansouraTanta,
    baseSpeed: 72,
    endPauseSeconds: 300,
    startOffsetKm: 2,
  },
  {
    imei: '861234567890123',
    name: 'عربية 3 — داخل القاهرة (Teltonika)',
    protocol: 'teltonika',
    route: ROUTES.cairoLoop,
    baseSpeed: 44,
    endPauseSeconds: 210,
    startOffsetKm: 1,
  },
];
