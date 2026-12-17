/** LS API'ye ölçü girilmeden görev açıldığında gönderilen geçici şablon koli değerleri. */
export const DEFAULT_PARCEL = {
  lengthMm: 300,
  widthMm: 200,
  heightMm: 150,
  weightGr: 1200,
} as const;

export function hasDefaultParcelDimensions(p: {
  lengthMm?: number | null;
  widthMm?: number | null;
  heightMm?: number | null;
  weightGr?: number | null;
}): boolean {
  return (
    p.lengthMm === DEFAULT_PARCEL.lengthMm &&
    p.widthMm === DEFAULT_PARCEL.widthMm &&
    p.heightMm === DEFAULT_PARCEL.heightMm &&
    p.weightGr === DEFAULT_PARCEL.weightGr
  );
}

/**
 * Görevin koli ölçü/ağırlığının gerçek bir ölçüm mü yoksa boş bırakıldığı için
 * atanmış geçici şablon değer mi olduğunu döner.
 */
export function isEstimatedParcel(p: {
  parcelEstimated?: boolean | null;
  lengthMm?: number | null;
  widthMm?: number | null;
  heightMm?: number | null;
  weightGr?: number | null;
}): boolean {
  if (typeof p.parcelEstimated === 'boolean') {
    return p.parcelEstimated || hasDefaultParcelDimensions(p);
  }
  return hasDefaultParcelDimensions(p);
}
