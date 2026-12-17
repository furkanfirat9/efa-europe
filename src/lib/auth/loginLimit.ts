import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db/prisma';

/**
 * Art arda hatalı giriş sınırı. Hatalı denemeler üç anahtarla sayılır:
 *   - IP adresi (başka bir kullanıcının başarılı girişiyle sıfırlanmaz!)
 *   - kullanıcı adı (saldırgan IP değiştirse de aynı hesaba yapılan denemeler sayılır)
 *   - tanıdık tarayıcı (daha önce giriş yapılmış tarayıcının çerezindeki kimlik)
 *
 * TOCTOU yarışını önlemek için deneme scrypt doğrulamasından ÖNCE `reserveAttempt` ile
 * `success: false` olarak kaydedilir; parola doğruysa `markAttemptSuccess` ile `true` olur.
 */

export const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60 * 1000;
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

export type LimitKey = { ip: string } | { username: string } | { deviceId: string };

export interface LimitState {
  /** Kilit kalkana kadar kalan süre (ms); kilit yoksa 0 */
  retryAfterMs: number;
  /** Kilitlenmeden önce kalan hatalı deneme hakkı */
  remaining: number;
}

const isIpKey = (key: LimitKey): key is { ip: string } => 'ip' in key;

async function keyState(key: LimitKey): Promise<LimitState> {
  const now = Date.now();
  const where = key as Prisma.LoginAttemptWhereInput;
  const windowStart = new Date(now - WINDOW_MS);

  // { ip } anahtarı başka bir hesabın (ör. warehouse) başarılı girişiyle sıfırlanamaz;
  // aksi halde aynı IP'den kendi hesabına girip admin deneme sayacını sıfırlamak mümkün olur.
  let since = windowStart;
  if (!isIpKey(key)) {
    const lastSuccess = await prisma.loginAttempt.findFirst({
      where: { ...where, success: true, createdAt: { gte: windowStart } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (lastSuccess?.createdAt) since = lastSuccess.createdAt;
  }

  const failures = await prisma.loginAttempt.findMany({
    where: { ...where, success: false, createdAt: { gt: since } },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
    take: MAX_FAILURES,
  });

  const lockedUntil = failures.length >= MAX_FAILURES ? failures[0].createdAt.getTime() + WINDOW_MS : 0;
  return {
    retryAfterMs: Math.max(lockedUntil - now, 0),
    remaining: MAX_FAILURES - failures.length,
  };
}

/** Anahtarlardan herhangi biri kilitliyse giriş kilitlidir; kalan hak en azı kadardır. */
export async function checkLimit(keys: LimitKey[]): Promise<LimitState> {
  const states = await Promise.all(keys.map(keyState));
  return {
    retryAfterMs: Math.max(0, ...states.map((s) => s.retryAfterMs)),
    remaining: Math.min(MAX_FAILURES, ...states.map((s) => s.remaining)),
  };
}

/** scrypt öncesi denemeyi rezerve eder (paralel istek yarışını kapatır). */
export async function reserveAttempt(attempt: {
  ip: string;
  username: string;
  deviceId: string | null;
}): Promise<string> {
  const row = await prisma.loginAttempt.create({
    data: { ...attempt, success: false },
    select: { id: true },
  });
  return row.id;
}

export async function markAttemptSuccess(attemptId: string): Promise<void> {
  await prisma.loginAttempt.update({
    where: { id: attemptId },
    data: { success: true },
  });
  // Kayıtlar inceleme için 90 gün tutulur.
  await prisma.loginAttempt.deleteMany({
    where: { createdAt: { lt: new Date(Date.now() - RETENTION_MS) } },
  });
}
