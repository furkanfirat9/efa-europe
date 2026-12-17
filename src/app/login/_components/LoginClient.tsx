'use client';

import React, { Suspense, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertCircle,
  ArrowBigUpDash,
  Check,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Lock,
  LogIn,
  ShoppingBag,
  User,
} from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/shadcn/alert';
import { Button } from '@/components/shadcn/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import { Input } from '@/components/shadcn/input';
import { Label } from '@/components/shadcn/label';
import { canRoleAccessPath, defaultHomeForRole, normalizeRole } from '@/lib/auth/roles';
import {
  detectLocaleFromNavigator,
  LOCALE_META,
  persistLocaleCookie,
  SUPPORTED_LOCALES,
  type Locale,
} from '@/lib/i18n/locale';
import { LOGIN_TRANSLATIONS, type LoginErrorCode } from '../_lib/translations';
import { EuropeMap } from './EuropeMap';
import { ShootingStars, SkyGlow, StarField } from './NightSky';
import { WorldClocks } from './WorldClocks';

/** Girişten sonra yalnızca bu uygulamanın içindeki güvenli bir sayfa adresine dönülür. */
const safeNext = (value: string | null): string | null => {
  if (!value || !value.startsWith('/') || value.startsWith('//') || value.includes('\\') || /[\u0000-\u001f]/.test(value)) {
    return null;
  }
  try {
    const parsed = new URL(value, 'https://local.invalid');
    if (parsed.origin !== 'https://local.invalid') return null;
    if (parsed.pathname.toLowerCase().startsWith('/api/')) return null;
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return null;
  }
};

/** Kalan hak bu sayıya inince kullanıcı uyarılır (3. hatalı denemeden sonra). */
const WARN_REMAINING = 2;

const formatCountdown = (ms: number) => {
  const total = Math.ceil(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const KNOWN_ERROR_CODES = new Set<LoginErrorCode>([
  'MISSING_CREDENTIALS',
  'INVALID_CREDENTIALS',
  'RATE_LIMITED',
  'SERVER_ERROR',
]);

type LoginError = { code?: LoginErrorCode; fallbackMessage?: string; remaining?: number };

function LanguageSwitcher({ locale, onChange }: { locale: Locale; onChange: (next: Locale) => void }) {
  const t = LOGIN_TRANSLATIONS[locale];

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 gap-1.5 px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          aria-label={t.languageLabel}
        >
          <Globe className="size-3.5" aria-hidden="true" />
          <span>{LOCALE_META[locale].code}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-36">
        {SUPPORTED_LOCALES.map((loc) => (
          <DropdownMenuItem
            key={loc}
            onSelect={() => onChange(loc)}
            className="flex cursor-pointer items-center justify-between gap-3"
          >
            <span>{LOCALE_META[loc].label}</span>
            {loc === locale && <Check className="size-3.5 text-primary" aria-hidden="true" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function LoginForm({ locale }: { locale: Locale }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const next = safeNext(searchParams.get('next'));
  const t = LOGIN_TRANSLATIONS[locale];

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [error, setError] = useState<LoginError | null>(null);
  const [lockedUntil, setLockedUntil] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  // Tanıdık tarayıcıda kullanıcı adı önceden doldurulur, imleç şifreye geçer.
  useEffect(() => {
    fetch('/api/auth/device')
      .then((res) => res.json())
      .then((data) => {
        if (!data?.username) return;
        setUsername((current) => current || data.username);
        passwordRef.current?.focus();
      })
      .catch(() => {});
  }, []);

  // Kilit geri sayımı.
  useEffect(() => {
    if (!lockedUntil) return;
    const timer = setInterval(() => {
      const time = Date.now();
      setNow(time);
      if (time >= lockedUntil) setLockedUntil(null);
    }, 1000);
    return () => clearInterval(timer);
  }, [lockedUntil]);

  const locked = lockedUntil !== null && lockedUntil > now;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (locked) return;
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const data = await res.json();

      if (res.status === 429 && typeof data.retry_after === 'number') {
        const time = Date.now();
        setNow(time);
        setLockedUntil(time + data.retry_after * 1000);
        setPassword('');
        setLoading(false);
        return;
      }
      if (!res.ok || !data.success) {
        const code =
          typeof data.error_code === 'string' && KNOWN_ERROR_CODES.has(data.error_code as LoginErrorCode)
            ? (data.error_code as LoginErrorCode)
            : undefined;
        setError({
          code,
          fallbackMessage: typeof data.error_message === 'string' ? data.error_message : undefined,
          remaining: data.remaining,
        });
        setPassword('');
        setLoading(false);
        passwordRef.current?.focus();
        return;
      }

      const role = normalizeRole(data.role);
      const safeRedirect = typeof data.redirectTo === 'string' ? safeNext(data.redirectTo) : null;
      const target =
        next && canRoleAccessPath(role, next)
          ? next
          : safeRedirect && canRoleAccessPath(role, safeRedirect)
            ? safeRedirect
            : defaultHomeForRole(role);

      router.replace(target);
      router.refresh();
    } catch {
      setError({ code: 'SERVER_ERROR' });
      setLoading(false);
    }
  };

  const updateCapsLock = (e: React.KeyboardEvent<HTMLInputElement>) => setCapsLock(e.getModifierState('CapsLock'));

  const resolvedErrorMessage = error
    ? error.code
      ? t.errors[error.code]
      : error.fallbackMessage || t.errors.SERVER_ERROR
    : null;

  return (
    <form onSubmit={submit} className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">{t.title}</h1>
        <p className="text-sm text-muted-foreground">{t.subtitle}</p>
      </div>

      {locked ? (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertTitle>{t.lockedTitle}</AlertTitle>
          <AlertDescription>
            <span>
              {t.lockedBeforeTime}
              <span className="font-medium tabular-nums">{formatCountdown(lockedUntil! - now)}</span>
              {t.lockedAfterTime}
            </span>
          </AlertDescription>
        </Alert>
      ) : (
        error && (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertTitle>{resolvedErrorMessage}</AlertTitle>
            {error.remaining !== undefined && error.remaining <= WARN_REMAINING && (
              <AlertDescription>{t.remainingAttempts(error.remaining)}</AlertDescription>
            )}
          </Alert>
        )
      )}

      <div className="flex flex-col gap-4">
        <div className="grid gap-2">
          <Label htmlFor="username">{t.usernameLabel}</Label>
          <div className="relative">
            <User className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              autoComplete="username"
              autoFocus
              required
              disabled={loading}
              className="pl-9"
              placeholder={t.usernamePlaceholder}
            />
          </div>
        </div>

        <div className="grid gap-2">
          <Label htmlFor="password">{t.passwordLabel}</Label>
          <div className="relative">
            <Lock className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={passwordRef}
              id="password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={updateCapsLock}
              onKeyUp={updateCapsLock}
              onBlur={() => setCapsLock(false)}
              autoComplete="current-password"
              required
              disabled={loading}
              className="px-9"
              placeholder="••••••••"
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="absolute right-1 top-1/2 size-7 -translate-y-1/2 text-muted-foreground"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? t.hidePassword : t.showPassword}
              tabIndex={-1}
            >
              {showPassword ? <EyeOff /> : <Eye />}
            </Button>
          </div>
          {capsLock && (
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
              <ArrowBigUpDash className="size-3.5" />
              {t.capsLockOn}
            </p>
          )}
        </div>
      </div>

      <Button type="submit" className="w-full" disabled={loading || locked}>
        {loading ? <Loader2 className="animate-spin" /> : <LogIn />}
        {loading ? t.submitting : t.submit}
      </Button>
    </form>
  );
}

export function LoginClient({
  initialLocale,
  hasSavedLocale,
}: {
  initialLocale: Locale;
  hasSavedLocale: boolean;
}) {
  const [locale, setLocale] = useState<Locale>(initialLocale);

  // Kayıtlı manuel seçim yoksa ve tarayıcı navigator.languages daha net bir dil veriyorsa senkronize et.
  useEffect(() => {
    if (hasSavedLocale) return;
    const detected = detectLocaleFromNavigator(navigator.languages, navigator.language);
    if (detected && detected !== initialLocale) {
      setLocale(detected);
    }
  }, [hasSavedLocale, initialLocale]);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  const handleLocaleChange = (nextLocale: Locale) => {
    setLocale(nextLocale);
    persistLocaleCookie(nextLocale);
  };

  return (
    <div className="grid min-h-svh bg-background text-foreground lg:grid-cols-2">
      <div className="flex flex-col gap-4 p-6 md:p-10">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-medium">
            <div className="flex size-7 items-center justify-center rounded-md bg-primary text-primary-foreground">
              <ShoppingBag className="size-4" />
            </div>
            EFA Europe
          </div>
          <LanguageSwitcher locale={locale} onChange={handleLocaleChange} />
        </div>
        <div className="flex flex-1 items-center justify-center">
          <div className="w-full max-w-xs">
            <Suspense fallback={<Loader2 className="mx-auto size-5 animate-spin text-muted-foreground" />}>
              <LoginForm locale={locale} />
            </Suspense>
          </div>
        </div>
      </div>

      <div className="relative hidden flex-col justify-center gap-12 overflow-hidden bg-primary p-10 text-primary-foreground lg:flex">
        <StarField />
        <EuropeMap className="relative w-full" />
        <ShootingStars />
        <SkyGlow />
        <div className="relative">
          <WorldClocks locale={locale} />
        </div>
      </div>
    </div>
  );
}
