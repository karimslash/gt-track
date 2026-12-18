/** أدوات المسار: مسافات تراكمية، موضع عند مسافة، اتجاه. */
import { bearingDeg, haversineKm } from '../domain/geo';
import { LatLon } from './routes';

export interface Polyline {
  points: LatLon[];
  cumulative: number[];
  total: number;
}

export function buildPolyline(points: LatLon[]): Polyline {
  const cumulative = [0];
  for (let i = 1; i < points.length; i++) {
    cumulative.push(cumulative[i - 1] + haversineKm(points[i - 1][0], points[i - 1][1], points[i][0], points[i][1]));
  }
  return { points, cumulative, total: cumulative[cumulative.length - 1] };
}

export function positionAt(line: Polyline, distanceKm: number): { lat: number; lon: number; course: number } {
  const d = Math.max(0, Math.min(line.total, distanceKm));
  for (let i = 1; i < line.points.length; i++) {
    if (d <= line.cumulative[i]) {
      const segment = line.cumulative[i] - line.cumulative[i - 1] || 1e-9;
      const ratio = (d - line.cumulative[i - 1]) / segment;
      const [aLat, aLon] = line.points[i - 1];
      const [bLat, bLon] = line.points[i];
      return {
        lat: aLat + (bLat - aLat) * ratio,
        lon: aLon + (bLon - aLon) * ratio,
        course: bearingDeg(aLat, aLon, bLat, bLon),
      };
    }
  }
  const last = line.points[line.points.length - 1];
  return { lat: last[0], lon: last[1], course: 0 };
}
