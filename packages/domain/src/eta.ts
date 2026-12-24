import { DomainError } from './domain-error.js';

export const EARTH_RADIUS_KM = 6_371;
export const ROAD_CIRCUITY_FACTOR = 1.25;
export const AVERAGE_SPEED_KMH = 20;

export interface Coordinates {
  lat: number;
  lng: number;
}

function assertCoordinates(point: Coordinates, field: string): void {
  if (
    !Number.isFinite(point.lat) ||
    !Number.isFinite(point.lng) ||
    point.lat < -90 ||
    point.lat > 90 ||
    point.lng < -180 ||
    point.lng > 180
  ) {
    throw new DomainError('INVALID_ARGUMENT', `${field} must contain valid coordinates.`, {
      field,
    });
  }
}

export function haversineKm(a: Coordinates, b: Coordinates): number {
  assertCoordinates(a, 'origin');
  assertCoordinates(b, 'destination');

  const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLng * sinLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function computeTravelMinutes(restaurant: Coordinates, destination: Coordinates): number {
  const distanceKm = haversineKm(restaurant, destination);
  const roadKm = distanceKm * ROAD_CIRCUITY_FACTOR;
  const rawMinutes = (roadKm / AVERAGE_SPEED_KMH) * 60;
  return Math.max(1, Math.ceil(rawMinutes));
}

export interface EtaResult {
  prepMinutes: number;
  travelMinutes: number;
  etaMinutes: number;
}

export function computeEtaMinutes(
  restaurant: Coordinates,
  destination: Coordinates,
  dishPrepMinutes: readonly number[] | number,
): EtaResult {
  const prepValues = Array.isArray(dishPrepMinutes) ? dishPrepMinutes : [dishPrepMinutes];
  if (prepValues.length === 0) {
    throw new DomainError('CART_EMPTY', 'Cannot compute an ETA for an empty cart.');
  }

  for (const prep of prepValues) {
    if (!Number.isInteger(prep) || prep <= 0) {
      throw new DomainError('INVALID_ARGUMENT', 'Preparation minutes must be positive integers.', {
        field: 'prepMinutes',
      });
    }
  }

  const prepMinutes = Math.max(...prepValues);
  const travelMinutes = computeTravelMinutes(restaurant, destination);
  return {
    prepMinutes,
    travelMinutes,
    etaMinutes: prepMinutes + travelMinutes,
  };
}

export function assertWithinEta(etaMinutes: number, maxEtaMinutes?: number | null): void {
  if (!Number.isInteger(etaMinutes) || etaMinutes <= 0) {
    throw new DomainError('INVALID_ARGUMENT', 'ETA minutes must be a positive integer.', {
      field: 'etaMinutes',
    });
  }

  if (maxEtaMinutes === undefined || maxEtaMinutes === null) {
    return;
  }

  if (!Number.isInteger(maxEtaMinutes) || maxEtaMinutes < 1 || maxEtaMinutes > 180) {
    throw new DomainError('INVALID_ARGUMENT', 'ETA limit must be an integer from 1 to 180.', {
      field: 'maxEtaMinutes',
    });
  }

  if (etaMinutes > maxEtaMinutes) {
    throw new DomainError('ETA_EXCEEDED', 'Estimated delivery time exceeds the requested limit.', {
      etaMinutes,
      maxEtaMinutes,
    });
  }
}
