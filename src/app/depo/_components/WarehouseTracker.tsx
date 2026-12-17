'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  ArrowLeft,
  ArrowUpRight,
  Barcode,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Globe,
  Loader2,
  LogOut,
  Package,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/shadcn/alert';
import { Badge } from '@/components/shadcn/badge';
import { Button } from '@/components/shadcn/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/shadcn/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/shadcn/dropdown-menu';
import { Input } from '@/components/shadcn/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/shadcn/tabs';
import { Textarea } from '@/components/shadcn/textarea';
import { cn } from '@/lib/utils';
import { EfaLogo } from '@/components/EfaLogo';
import {
  detectLocaleFromNavigator,
  LOCALE_META,
  persistLocaleCookie,
  SUPPORTED_LOCALES,
  type Locale,
} from '@/lib/i18n/locale';
import type {
  WarehouseOrderEntry,
  WarehouseParcelGroup,
  WarehouseParcelsResponse,
  WarehouseScope,
} from '@/lib/warehouse/parcels';
import { WAREHOUSE_TRANSLATIONS } from '../_lib/translations';

interface WarehouseTrackerProps {
  initialLocale: Locale;
  hasSavedLocale: boolean;
  username: string;
  isAdmin: boolean;
  initialData: WarehouseParcelsResponse;
}

function formatWeight(grams: number): string {
  if (grams >= 1000) {
    const kg = grams / 1000;
    return `${Number.isInteger(kg) ? kg : kg.toFixed(2).replace(/0$/, '')} kg`;
  }
  return `${grams} g`;
}

function formatDimensionsCm(l: number, w: number, h: number): string {
  const cm = (mm: number) => Math.round(mm / 10);
  return `${cm(l)}×${cm(w)}×${cm(h)} cm`;
}

function formatDate(iso: string, locale: Locale): string {
  try {
    return new Intl.DateTimeFormat(LOCALE_META[locale].intl, {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

/**
 * Tek girişte birden fazla barkod / Ozon sipariş no / model kodu girilmişse ayırır.
 * Örn: "PX2344284191, 36477115598" veya "PX2344284191 36477115598" → ["PX2344284191", "36477115598"].
 * Ürün adı aramalarını ("Tefal Toast") tek sorgu olarak korur.
 */
function splitMultiQueries(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  if (/[\n,;]+/.test(trimmed)) {
    const parts = trimmed
      .split(/[\n,;]+/)
      .flatMap((chunk) => {
        const words = chunk.trim().split(/\s+/).filter(Boolean);
        const allCodeLike =
          words.length > 1 && words.every((w) => w.length >= 5 && /\d/.test(w));
        return allCodeLike ? words : chunk.trim() ? [chunk.trim()] : [];
      })
      .filter(Boolean);
    return Array.from(new Set(parts));
  }

  const words = trimmed.split(/\s+/).filter(Boolean);
  if (words.length > 1 && words.every((w) => w.length >= 5 && /\d/.test(w))) {
    return Array.from(new Set(words));
  }

  return [trimmed];
}

export function WarehouseTracker({
  initialLocale,
  hasSavedLocale,
  username,
  isAdmin,
  initialData,
}: WarehouseTrackerProps) {
  const router = useRouter();
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [loggingOut, setLoggingOut] = useState(false);

  // Ardışık tarama yığını: okutulan her koli en üste eklenir, önceki koliler ekranda kalır.
  const [query, setQuery] = useState('');
  const [scannedGroups, setScannedGroups] = useState<WarehouseParcelGroup[]>([]);
  const [highlightState, setHighlightState] = useState<{ tracking: string; nonce: number } | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  // Sağ yan panel (sidepanel) bağımsız liste durumu
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [scope, setScope] = useState<WarehouseScope>('active');
  const [drawerGroups, setDrawerGroups] = useState<WarehouseParcelGroup[]>(initialData.groups);
  const [counts, setCounts] = useState(initialData.counts);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [drawerError, setDrawerError] = useState<string | null>(null);

  const [copiedValue, setCopiedValue] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<{ src: string; title: string } | null>(null);

  // Admin-only hızlı depo notu düzenleme penceresi
  const [noteTarget, setNoteTarget] = useState<WarehouseOrderEntry | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  const searchInputRef = useRef<HTMLInputElement>(null);
  const isFirstDrawerFetchRef = useRef(true);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scannedGroupsRef = useRef<WarehouseParcelGroup[]>([]);
  scannedGroupsRef.current = scannedGroups;

  // Global barkod okuyucu tamponu (input odakta değilken)
  const scanBufRef = useRef('');
  const captureUntilRef = useRef(0);
  const globalIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Input odaktayken Enter göndermeyen termal okuyucular için hız bazlı otomatik tetikleme
  const lastInputKeyTimeRef = useRef(0);
  const fastKeyStreakRef = useRef(0);
  const inputAutoSubmitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightCountRef = useRef(0);

  const t = WAREHOUSE_TRANSLATIONS[locale];
  const hasCards = scannedGroups.length > 0;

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

  const flashCard = useCallback((tracking: string) => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    const nonce = Date.now();
    setHighlightState({ tracking, nonce });
    flashTimerRef.current = setTimeout(() => {
      setHighlightState((prev) => (prev?.nonce === nonce ? null : prev));
      flashTimerRef.current = null;
    }, 2050);
  }, []);

  /**
   * Bulunan kolileri ekrandaki okutulanlar yığınının en üstüne ekler (zaten varsa en üste taşır).
   */
  const prependGroups = useCallback(
    (incoming: WarehouseParcelGroup[]) => {
      if (incoming.length === 0) return;
      const alreadyExists =
        incoming.length === 1 &&
        scannedGroupsRef.current.some((g) => g.tracking === incoming[0].tracking);
      if (alreadyExists) {
        toast.info(t.alreadyInList(incoming[0].tracking), {
          id: `depo-already-${incoming[0].tracking}`,
        });
      }
      setScannedGroups((prev) => {
        const incomingKeys = new Set(incoming.map((g) => g.tracking));
        const rest = prev.filter((g) => !incomingKeys.has(g.tracking));
        return [...incoming, ...rest];
      });
    },
    [t]
  );

  /**
   * Bir veya birden fazla barkodu/sorguyu sunucudan çekip ekrandaki listeye ekler.
   * İstek başlar başlamaz input temizlenir; böylece ilk yanıt gelmeden 2. ve 3. paket
   * ardışık olarak okutulabilir.
   */
  const lookupAndAdd = useCallback(
    async (rawInput: string) => {
      const queries = splitMultiQueries(rawInput);
      if (queries.length === 0) return;

      if (inputAutoSubmitTimerRef.current) {
        clearTimeout(inputAutoSubmitTimerRef.current);
        inputAutoSubmitTimerRef.current = null;
      }
      if (globalIdleTimerRef.current) {
        clearTimeout(globalIdleTimerRef.current);
        globalIdleTimerRef.current = null;
      }
      captureUntilRef.current = 0;
      scanBufRef.current = '';
      fastKeyStreakRef.current = 0;

      // Sıradaki tarama/yapıştırma için kutuyu beklemeden hemen temizle.
      setQuery('');
      searchInputRef.current?.focus();

      inFlightCountRef.current += 1;
      setSearchLoading(true);
      setSearchError(null);

      try {
        const responses = await Promise.all(
          queries.map(async (q) => {
            const params = new URLSearchParams({ q });
            const res = await fetch(`/api/depo?${params.toString()}`, { cache: 'no-store' });
            if (res.status === 401) {
              return { q, unauthorized: true as const };
            }
            const data = await res.json();
            if (!res.ok || !data.success) {
              throw new Error(data.error_message || 'Search error');
            }
            return {
              q,
              unauthorized: false as const,
              groups: (data.groups || []) as WarehouseParcelGroup[],
              counts: data.counts as WarehouseParcelsResponse['counts'] | undefined,
            };
          })
        );

        if (responses.some((r) => r.unauthorized)) {
          router.replace('/login?next=/depo');
          return;
        }

        const collected: WarehouseParcelGroup[] = [];
        const seenTrackings = new Set<string>();
        const missing: string[] = [];
        let latestCounts: WarehouseParcelsResponse['counts'] | undefined;

        for (const r of responses) {
          if (r.unauthorized) continue;
          if (r.counts) latestCounts = r.counts;
          if (r.groups.length === 0) {
            missing.push(r.q);
            continue;
          }
          for (const g of r.groups) {
            if (!seenTrackings.has(g.tracking)) {
              seenTrackings.add(g.tracking);
              collected.push(g);
            }
          }
        }

        if (latestCounts) setCounts(latestCounts);

        if (collected.length > 0) {
          prependGroups(collected);

          // Çevre animasyonu yalnızca tek ve tam barkod girildiğinde o karta uygulanır.
          if (queries.length === 1 && collected.length === 1) {
            const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, '');
            const qNorm = norm(queries[0]);
            const matched = collected[0];
            const isExactBarcode =
              norm(matched.tracking) === qNorm ||
              matched.orders.some((o) => norm(o.lsBarcode) === qNorm);
            if (isExactBarcode) {
              flashCard(matched.tracking);
            }
          }
        }

        for (const q of missing) {
          toast.error(t.notFoundFor(q), { id: `depo-missing-${q}` });
        }
      } catch {
        setSearchError(t.loadError);
      } finally {
        inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
        if (inFlightCountRef.current === 0) {
          setSearchLoading(false);
        }
        setTimeout(() => {
          searchInputRef.current?.focus();
        }, 0);
      }
    },
    [flashCard, prependGroups, router, t]
  );

  // Global barkod yakalayıcı: input odakta olmasa da doğrudan tarar ve ardışık listeye ekler.
  useEffect(() => {
    const flushGlobalBuffer = () => {
      if (globalIdleTimerRef.current) {
        clearTimeout(globalIdleTimerRef.current);
        globalIdleTimerRef.current = null;
      }
      captureUntilRef.current = 0;
      const scanned = scanBufRef.current.trim();
      scanBufRef.current = '';
      if (scanned) {
        lookupAndAdd(scanned);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (noteTarget || e.ctrlKey || e.altKey || e.metaKey) return;

      const target = e.target as HTMLElement | null;
      const inputEl = searchInputRef.current;
      const inSearchInput = Boolean(inputEl && target === inputEl);
      const inOtherEditable =
        !inSearchInput &&
        Boolean(
          target &&
            (target.tagName === 'INPUT' ||
              target.tagName === 'TEXTAREA' ||
              target.isContentEditable)
        );
      if (inOtherEditable) return;

      const now = Date.now();
      const inActiveCapture = captureUntilRef.current > now;

      if (e.key === 'Escape') {
        if (globalIdleTimerRef.current) {
          clearTimeout(globalIdleTimerRef.current);
          globalIdleTimerRef.current = null;
        }
        captureUntilRef.current = 0;
        scanBufRef.current = '';
        if (previewImage) {
          e.preventDefault();
          setPreviewImage(null);
          inputEl?.focus();
          return;
        }
        if (drawerOpen) {
          e.preventDefault();
          setDrawerOpen(false);
          inputEl?.focus();
          return;
        }
        if (query) {
          e.preventDefault();
          setQuery('');
          inputEl?.focus();
        }
        return;
      }

      if (inActiveCapture && (e.key === 'Enter' || e.key === 'Tab')) {
        e.preventDefault();
        flushGlobalBuffer();
        return;
      }

      const isBarcodeChar = e.key.length === 1 && !/\s/.test(e.key);
      if (isBarcodeChar && (!inSearchInput || inActiveCapture)) {
        if (e.key === '/' && !inActiveCapture) {
          e.preventDefault();
          inputEl?.focus();
          inputEl?.select();
          return;
        }

        e.preventDefault();
        const nextBuf = inActiveCapture ? scanBufRef.current + e.key : e.key;
        scanBufRef.current = nextBuf;
        captureUntilRef.current = now + 220;

        if (drawerOpen) setDrawerOpen(false);
        if (previewImage) setPreviewImage(null);

        setQuery(nextBuf);
        inputEl?.focus();

        // Okuyucu Enter göndermiyorsa 240ms sessizlik sonrası 5+ karakterlik barkodu otomatik ekle.
        if (globalIdleTimerRef.current) clearTimeout(globalIdleTimerRef.current);
        if (nextBuf.length >= 5) {
          globalIdleTimerRef.current = setTimeout(() => {
            flushGlobalBuffer();
          }, 240);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      if (globalIdleTimerRef.current) clearTimeout(globalIdleTimerRef.current);
    };
  }, [query, drawerOpen, noteTarget, previewImage, lookupAndAdd]);

  // Başka sekmeden (LS veya PDF) geri dönüldüğünde arama kutusu otomatik hazır olur.
  useEffect(() => {
    const onWindowFocus = () => {
      if (noteTarget || previewImage || drawerOpen) return;
      searchInputRef.current?.focus();
    };
    window.addEventListener('focus', onWindowFocus);
    return () => window.removeEventListener('focus', onWindowFocus);
  }, [noteTarget, previewImage, drawerOpen]);

  const fetchDrawerList = useCallback(
    async (targetScope: WarehouseScope = scope) => {
      setDrawerLoading(true);
      setDrawerError(null);
      try {
        const params = new URLSearchParams({ scope: targetScope });
        const res = await fetch(`/api/depo?${params.toString()}`, { cache: 'no-store' });
        if (res.status === 401) {
          router.replace('/login?next=/depo');
          return;
        }
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error_message || 'Load error');
        }
        setDrawerGroups(data.groups || []);
        if (data.counts) setCounts(data.counts);
      } catch {
        setDrawerError(t.loadError);
      } finally {
        setDrawerLoading(false);
      }
    },
    [scope, router, t.loadError]
  );

  useEffect(() => {
    if (isFirstDrawerFetchRef.current) {
      isFirstDrawerFetchRef.current = false;
      return;
    }
    fetchDrawerList(scope);
  }, [scope, fetchDrawerList]);

  const handleLocaleChange = (nextLocale: Locale) => {
    setLocale(nextLocale);
    persistLocaleCookie(nextLocale);
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } finally {
      router.replace('/login');
      router.refresh();
    }
  };

  const handleCopy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedValue(value);
      toast.success(`${t.copied}: ${value}`, { id: 'depo-copied' });
      setTimeout(() => {
        setCopiedValue((prev) => (prev === value ? null : prev));
      }, 1600);
      searchInputRef.current?.focus();
    } catch {
      // Kopyalama izin verilmezse sessiz geç
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setQuery(val);

    // Input odaktayken Enter göndermeyen termal okuyucuyu hızından (<45ms/karakter) tanı.
    const now = Date.now();
    const delta = now - lastInputKeyTimeRef.current;
    lastInputKeyTimeRef.current = now;

    if (val.trim().length > 0 && delta > 0 && delta < 45) {
      fastKeyStreakRef.current += 1;
    } else {
      fastKeyStreakRef.current = 0;
    }

    if (inputAutoSubmitTimerRef.current) {
      clearTimeout(inputAutoSubmitTimerRef.current);
      inputAutoSubmitTimerRef.current = null;
    }

    if (fastKeyStreakRef.current >= 5 && val.trim().length >= 6) {
      const snapshot = val.trim();
      inputAutoSubmitTimerRef.current = setTimeout(() => {
        lookupAndAdd(snapshot);
      }, 220);
    }
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || (e.key === 'Tab' && query.trim().length >= 5)) {
      e.preventDefault();
      if (query.trim()) {
        lookupAndAdd(query);
      }
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (query.trim()) {
      lookupAndAdd(query);
    }
  };

  const handleInputPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData.getData('text');
    // Çok satırlı barkod listesi yapıştırıldığında satır sonları kaybolup kodlar birbirine yapışmasın.
    if (/[\r\n]/.test(pasted)) {
      e.preventDefault();
      const joined = pasted
        .split(/[\r\n]+/)
        .map((line) => line.trim())
        .filter(Boolean)
        .join(' ');
      if (joined) {
        setQuery((prev) => (prev.trim() ? `${prev.trim()} ${joined}` : joined));
      }
    }
  };

  const selectParcelFromList = (group: WarehouseParcelGroup) => {
    prependGroups([group]);
    setDrawerOpen(false);
    setTimeout(() => {
      searchInputRef.current?.focus();
    }, 50);
  };

  const removeCard = (tracking: string) => {
    setScannedGroups((prev) => prev.filter((g) => g.tracking !== tracking));
    searchInputRef.current?.focus();
  };

  const clearAllCards = () => {
    setScannedGroups([]);
    setQuery('');
    setSearchError(null);
    searchInputRef.current?.focus();
  };

  const openNoteDialog = (entry: WarehouseOrderEntry) => {
    setNoteTarget(entry);
    setNoteDraft(entry.warehouseNote || '');
  };

  const saveWarehouseNote = async (clear = false) => {
    if (!noteTarget) return;
    setSavingNote(true);
    try {
      const nextNote = clear ? null : noteDraft.trim() || null;
      const res = await fetch('/api/fulfillment/orders', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ozonOrderId: noteTarget.ozonOrderId,
          warehouseNote: nextNote,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error_message || t.adminNote.saveError);
      }
      toast.success(t.adminNote.saved, { id: 'depo-note-saved' });
      // Ekrandaki kartları da anında güncelle
      setScannedGroups((prev) =>
        prev.map((group) => {
          const orders = group.orders.map((o) =>
            o.ozonOrderId === noteTarget.ozonOrderId ? { ...o, warehouseNote: nextNote } : o
          );
          return { ...group, orders, hasNote: orders.some((o) => Boolean(o.warehouseNote)) };
        })
      );
      setNoteTarget(null);
      await fetchDrawerList(scope);
    } catch (err: any) {
      toast.error(err?.message || t.adminNote.saveError, { id: 'depo-note-error' });
    } finally {
      setSavingNote(false);
    }
  };

  const scannedTrackingSet = new Set(scannedGroups.map((g) => g.tracking));

  return (
    <div className="flex min-h-svh flex-col bg-bg-page text-foreground">
      {/* Üst Bar */}
      <header className="sticky top-0 z-20 border-b border-border bg-background">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <button
            type="button"
            onClick={clearAllCards}
            className="inline-flex items-center transition-opacity hover:opacity-85"
            aria-label="EFA"
          >
            <EfaLogo />
          </button>

          <div className="flex items-center gap-1.5 sm:gap-2">
            {isAdmin && (
              <Button variant="ghost" size="sm" asChild className="h-8 gap-1.5 px-2.5 text-xs">
                <Link href="/fulfillment">
                  <ArrowLeft className="size-3.5" />
                  <span className="hidden sm:inline">{t.backToPanel}</span>
                </Link>
              </Button>
            )}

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
                    onSelect={() => handleLocaleChange(loc)}
                    className="flex cursor-pointer items-center justify-between gap-3"
                  >
                    <span>{LOCALE_META[loc].label}</span>
                    {loc === locale && <Check className="size-3.5 text-primary" aria-hidden="true" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <span className="hidden text-xs text-muted-foreground sm:inline">{username}</span>

            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 px-2.5 text-xs"
              onClick={handleLogout}
              disabled={loggingOut}
            >
              <LogOut className="size-3.5" />
              <span className="hidden sm:inline">{t.logout}</span>
            </Button>
          </div>
        </div>
      </header>

      {/* Merkez Sahne: Boşken yalnızca ortalanmış barkod okuma, okutuldukça ardışık kartlar */}
      <main
        className={cn(
          'mx-auto flex w-full flex-1 flex-col px-4 pr-14 sm:px-6 sm:pr-16',
          hasCards ? 'max-w-6xl gap-5 py-6' : 'max-w-4xl items-center justify-center py-16'
        )}
      >
        <section className={cn('w-full', hasCards ? 'max-w-[820px]' : 'max-w-lg')}>
          {!hasCards && (
            <h1 className="mb-4 text-center text-xl font-semibold tracking-tight text-foreground">
              {t.searchTitle}
            </h1>
          )}

          <form onSubmit={handleFormSubmit} className="flex items-center gap-2">
            <div className="relative flex-1">
              {searchLoading ? (
                <Loader2
                  className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 animate-spin text-muted-foreground"
                  aria-hidden="true"
                />
              ) : (
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                  aria-hidden="true"
                />
              )}
              <Input
                ref={searchInputRef}
                value={query}
                onChange={handleInputChange}
                onKeyDown={handleSearchKeyDown}
                onPaste={handleInputPaste}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                placeholder={t.searchPlaceholder}
                className={cn(
                  'bg-background pl-10 pr-9 font-mono',
                  hasCards ? 'h-10 text-sm' : 'h-12 text-sm sm:text-base'
                )}
              />
              {query ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="absolute right-1 top-1/2 size-8 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setQuery('');
                    searchInputRef.current?.focus();
                  }}
                  aria-label={t.clearSearch}
                >
                  <X className="size-4" />
                </Button>
              ) : (
                <Barcode
                  className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/70"
                  aria-hidden="true"
                />
              )}
            </div>

            {query.trim() && (
              <Button
                type="submit"
                size="sm"
                className={cn('shrink-0 px-4', hasCards ? 'h-10' : 'h-12')}
                disabled={searchLoading}
              >
                {t.searchButton}
              </Button>
            )}
          </form>

          {hasCards && (
            <div className="mt-2.5 flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground tabular-nums">
                {t.scannedCount(scannedGroups.length)}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
                onClick={clearAllCards}
              >
                <Trash2 className="size-3.5" />
                <span>{t.clearAll}</span>
              </Button>
            </div>
          )}
        </section>

        {searchError && (
          <Alert variant="destructive" className={cn(!hasCards && 'mt-4 max-w-lg')}>
            <AlertCircle className="size-4" />
            <AlertDescription>{searchError}</AlertDescription>
          </Alert>
        )}

        {/* Ardışık Okutulan Kargolar */}
        {hasCards && (
          <div className="flex flex-col gap-5">
            {scannedGroups.map((group) => {
              const isHighlighted = highlightState?.tracking === group.tracking;
              const notedOrders = group.orders
                .map((order, idx) => ({ order, idx }))
                .filter((x) => Boolean(x.order.warehouseNote));

              return (
              <div
                key={group.tracking}
                className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,820px)_minmax(260px,1fr)] lg:items-start lg:gap-5"
              >
              <div
                className={cn(
                  'relative overflow-hidden rounded-xl border border-border bg-card shadow-xs',
                  group.isMultiOrder && 'border-l-[3px] border-l-[#132a52]',
                  group.hasCancelled && 'border-l-[3px] border-l-destructive'
                )}
              >
                {isHighlighted && highlightState && (
                  <svg
                    key={`border-timer-${highlightState.nonce}`}
                    className="pointer-events-none absolute inset-0 z-10 size-full"
                    aria-hidden="true"
                  >
                    <rect
                      x="1"
                      y="1"
                      rx="11"
                      ry="11"
                      fill="none"
                      stroke="var(--foreground)"
                      strokeWidth="2"
                      strokeLinecap="round"
                      pathLength={100}
                      strokeDasharray="100 100"
                      style={{ width: 'calc(100% - 2px)', height: 'calc(100% - 2px)' }}
                      className="depo-card-border-countdown"
                    />
                  </svg>
                )}
                {/* Koli Başlık Şeridi */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-muted/30 px-4 py-2.5 sm:px-5">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                      {t.trackingLabel}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy(group.tracking)}
                      className="group inline-flex items-center gap-1.5 rounded-md bg-background px-2.5 py-0.5 font-mono text-sm font-semibold tracking-tight text-foreground ring-1 ring-border transition-colors hover:border-foreground/30 hover:bg-accent"
                      title={t.copyTracking}
                    >
                      <span>{group.tracking}</span>
                      {copiedValue === group.tracking ? (
                        <Check className="size-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="size-3 text-muted-foreground opacity-55 transition-opacity group-hover:opacity-100" />
                      )}
                    </button>

                    {group.isMultiOrder ? (
                      <span className="inline-flex items-center rounded-md bg-[#132a52] px-2 py-0.5 text-xs font-semibold text-white tabular-nums">
                        {t.ordersCount(group.orderCount)}
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {t.ordersCount(group.orderCount)}
                      </span>
                    )}

                    <span className="text-xs text-muted-foreground/60">·</span>
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {t.itemsCount(group.totalItems)}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {formatDate(group.latestCreatedAt, locale)}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-6 text-muted-foreground hover:text-foreground"
                      onClick={() => removeCard(group.tracking)}
                      aria-label={t.removeCard}
                      title={t.removeCard}
                    >
                      <X className="size-3.5" />
                    </Button>
                  </div>
                </div>

                {/* Birleşik Koli Uyarı Satırı */}
                {group.isMultiOrder && (
                  <div className="border-b border-[#c8d6eb] bg-[#eef3fa] px-4 py-2 text-xs font-medium text-[#0f2347] sm:px-5">
                    {t.multiOrderBanner(group.orderCount)}
                  </div>
                )}

                {/* İptal Uyarı Satırı */}
                {group.hasCancelled && (
                  <div className="flex items-center gap-2 border-b border-destructive/20 bg-destructive/5 px-4 py-2 text-xs font-medium text-destructive sm:px-5">
                    <AlertCircle className="size-3.5 shrink-0" />
                    <span>{t.cancelledBanner}</span>
                  </div>
                )}

                {/* Kolinin İçindeki Ozon Siparişleri */}
                <div className="divide-y divide-border">
                  {group.orders.map((order, idx) => {
                    const isCancelled = order.ozonStatus === 'cancelled';
                    const primaryImage = order.items.find((it) => it.image)?.image || null;
                    const primaryItem = order.items[0];
                    const primaryTitle = primaryItem?.name || order.ozonOrderId;
                    const hasSplitBarcode = order.lsBarcode !== group.tracking;
                    const isMultiQty = order.totalQuantity > 1;

                    return (
                      <div
                        key={`${order.ozonOrderId}-${order.lsBarcode}`}
                        className={cn(
                          'flex flex-col sm:flex-row sm:items-stretch',
                          isCancelled && 'bg-destructive/[0.03]'
                        )}
                      >
                        {/* Sol: Boydan Ürün Görseli */}
                        <div className="relative flex h-44 w-full shrink-0 items-center justify-center border-b border-border bg-white p-4 sm:h-auto sm:min-h-48 sm:w-44 sm:border-r sm:border-b-0 md:w-48">
                          {group.isMultiOrder && (
                            <span className="pointer-events-none absolute top-3 left-3 z-10 inline-flex size-6 items-center justify-center rounded-md bg-[#132a52] text-xs font-semibold text-white tabular-nums">
                              {idx + 1}
                            </span>
                          )}
                          {primaryImage ? (
                            <button
                              type="button"
                              onClick={() => setPreviewImage({ src: primaryImage, title: primaryTitle })}
                              className="group flex size-full cursor-zoom-in items-center justify-center"
                              aria-label={t.zoomImage}
                            >
                              <img
                                src={primaryImage}
                                alt={primaryTitle}
                                className="max-h-40 max-w-full object-contain transition-transform duration-150 group-hover:scale-[1.03] sm:max-h-48"
                                loading="lazy"
                              />
                            </button>
                          ) : (
                            <div className="flex size-full items-center justify-center text-muted-foreground/50">
                              <Package className="size-10 stroke-[1.25]" />
                            </div>
                          )}
                        </div>

                        {/* Sağ: 3 Katmanlı Düzenli Bilgi Akışı */}
                        <div className="flex min-w-0 flex-1 flex-col gap-3.5 p-4 sm:p-5">
                          {/* Katman 1: Ürün Başlığı (Marka · Model + Ürün Adı) */}
                          <div className="flex flex-col gap-1.5">
                            {order.items.map((item, itemIdx) => {
                              const showPart =
                                item.partNumber &&
                                item.partNumber.trim().toLowerCase() !==
                                  (item.offerId || '').trim().toLowerCase();
                              const itemMultiQty = item.quantity > 1;

                              return (
                                <div
                                  key={`${order.ozonOrderId}-item-${itemIdx}`}
                                  className={cn(
                                    'flex flex-col gap-1',
                                    itemIdx > 0 && 'border-t border-border/60 pt-2'
                                  )}
                                >
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                                    {item.brand && (
                                      <span className="font-semibold tracking-wide text-muted-foreground uppercase">
                                        {item.brand}
                                      </span>
                                    )}
                                    {item.brand && item.offerId && (
                                      <span className="text-border">·</span>
                                    )}
                                    {item.offerId && (
                                      <span className="font-mono font-semibold text-foreground">
                                        {item.offerId}
                                      </span>
                                    )}
                                    {showPart && (
                                      <span className="font-mono text-muted-foreground">
                                        ({item.partNumber})
                                      </span>
                                    )}
                                    {order.items.length > 1 && (
                                      <span
                                        className={cn(
                                          'ml-auto font-medium tabular-nums',
                                          itemMultiQty ? 'text-destructive' : 'text-muted-foreground'
                                        )}
                                      >
                                        ×{item.quantity}
                                      </span>
                                    )}
                                    {itemIdx === 0 && isCancelled && (
                                      <Badge variant="destructive" className="ml-auto h-5 px-1.5 text-[10px]">
                                        {t.statuses.cancelled}
                                      </Badge>
                                    )}
                                  </div>
                                  <p className="text-sm font-medium leading-snug text-foreground">
                                    {item.name}
                                  </p>
                                </div>
                              );
                            })}
                          </div>

                          {/* Katman 2: Hizalı Bilgi Izgarası (Ozon Sipariş No | Adet & Ölçü | Sistem Barkodu) */}
                          <div
                            className={cn(
                              'grid grid-cols-1 gap-3 rounded-lg border border-border/80 bg-muted/30 p-3 sm:gap-4',
                              hasSplitBarcode ? 'sm:grid-cols-3' : 'sm:grid-cols-2'
                            )}
                          >
                            {/* Ozon Sipariş No */}
                            <div className="flex min-w-0 flex-col gap-1">
                              <span className="text-[11px] font-medium text-muted-foreground">
                                {t.ozonOrderLabel}
                              </span>
                              <div>
                                <button
                                  type="button"
                                  onClick={() => handleCopy(order.ozonOrderId)}
                                  className="group inline-flex max-w-full items-center gap-1.5 rounded-md bg-brand-soft px-2 py-0.5 font-mono text-sm font-semibold text-brand transition-colors hover:bg-brand/15"
                                  title={t.copyOrderId}
                                >
                                  <span className="truncate">{order.ozonOrderId}</span>
                                  {copiedValue === order.ozonOrderId ? (
                                    <Check className="size-3.5 shrink-0 text-emerald-600" />
                                  ) : (
                                    <Copy className="size-3 shrink-0 opacity-60 group-hover:opacity-100" />
                                  )}
                                </button>
                              </div>
                            </div>

                            {/* Birleşik Koli Sistem Barkodu (-1 / -2) */}
                            {hasSplitBarcode && (
                              <div className="flex min-w-0 flex-col gap-1">
                                <span className="text-[11px] font-medium text-muted-foreground">
                                  {t.lsBarcodeLabel}
                                </span>
                                <div>
                                  <button
                                    type="button"
                                    onClick={() => handleCopy(order.lsBarcode)}
                                    className="group inline-flex max-w-full items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 font-mono text-xs font-medium text-foreground transition-colors hover:border-foreground/40"
                                    title={t.copyLsBarcode}
                                  >
                                    {order.splitIndex !== null ? (
                                      <>
                                        <span className="truncate">{group.tracking}</span>
                                        <span className="shrink-0 rounded bg-[#132a52] px-1 py-0.25 text-[11px] font-bold text-white tabular-nums">
                                          -{order.splitIndex}
                                        </span>
                                      </>
                                    ) : (
                                      <span className="truncate">{order.lsBarcode}</span>
                                    )}
                                    {copiedValue === order.lsBarcode ? (
                                      <Check className="size-3 shrink-0 text-emerald-600" />
                                    ) : (
                                      <Copy className="size-3 shrink-0 text-muted-foreground opacity-60 group-hover:opacity-100" />
                                    )}
                                  </button>
                                </div>
                              </div>
                            )}

                            {/* Adet & Ölçü */}
                            <div className="flex min-w-0 flex-col gap-1">
                              <span className="text-[11px] font-medium text-muted-foreground">
                                {t.qtyAndParcelLabel}
                              </span>
                              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                {isMultiQty ? (
                                  <span className="inline-flex items-center rounded bg-destructive/10 px-1.5 py-0.5 text-xs font-semibold text-destructive tabular-nums">
                                    {t.qtyAttention(order.totalQuantity)}
                                  </span>
                                ) : (
                                  <span className="text-sm font-semibold text-foreground tabular-nums">
                                    {t.qtyUnit(order.totalQuantity)}
                                  </span>
                                )}
                                {!order.parcelEstimated && (
                                  <span className="text-xs text-muted-foreground tabular-nums">
                                    {formatWeight(order.weightGr)} ·{' '}
                                    {formatDimensionsCm(order.lengthMm, order.widthMm, order.heightMm)}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Parçalı Koli Bilgisi */}
                          {order.totalParcelsForOrder > 1 && (
                            <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-brand/20 bg-brand-soft px-3 py-1.5 text-xs text-foreground">
                              <span className="font-medium">
                                {t.splitParcelNotice(order.totalParcelsForOrder)}
                              </span>
                              {order.otherTrackings.length > 0 && (
                                <span className="inline-flex flex-wrap items-center gap-1 text-muted-foreground">
                                  <span>· {t.otherTrackingLabel}</span>
                                  {order.otherTrackings.map((other) => (
                                    <button
                                      key={other}
                                      type="button"
                                      onClick={() => lookupAndAdd(other)}
                                      className="font-mono font-semibold text-brand underline underline-offset-2 hover:opacity-80"
                                    >
                                      {other}
                                    </button>
                                  ))}
                                </span>
                              )}
                            </div>
                          )}

                          {/* Depoya Özel Not (yalnızca lg altı dar ekranlarda kart içinde) */}
                          {order.warehouseNote && (
                            <div
                              className="relative overflow-hidden rounded-lg border border-[#e6cf7a] bg-[#fefce8] shadow-[0_4px_12px_-4px_rgba(113,63,18,0.18)] lg:hidden"
                              style={{
                                backgroundImage:
                                  'repeating-linear-gradient(to bottom, transparent, transparent 23px, rgba(180, 140, 40, 0.11) 23px, rgba(180, 140, 40, 0.11) 24px)',
                              }}
                            >
                              <div className="flex items-center justify-between gap-2 border-b border-[#e6cf7a]/80 bg-[#fef08a]/55 px-3 py-1.5">
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#713f12]">
                                  {t.warehouseNoteTitle}
                                </span>
                                {isAdmin && (
                                  <button
                                    type="button"
                                    onClick={() => openNoteDialog(order)}
                                    className="text-[#713f12]/70 transition-colors hover:text-[#422006]"
                                    aria-label={t.adminNote.edit}
                                  >
                                    <Pencil className="size-3" />
                                  </button>
                                )}
                              </div>
                              <p className="whitespace-pre-wrap px-3 py-2.5 text-[13px] leading-6 text-[#422006]">
                                {order.warehouseNote}
                              </p>
                            </div>
                          )}

                          {/* Katman 3: Alt Aksiyon Satırı */}
                          <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
                            {order.hasLabel ? (
                              <div className="flex items-center gap-1.5">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  asChild
                                  className="h-8 gap-1.5 whitespace-nowrap text-xs"
                                >
                                  <a
                                    href={`/api/depo/label/${encodeURIComponent(order.ozonOrderId)}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                  >
                                    <span>{t.openLabel}</span>
                                    <ArrowUpRight className="size-3.5 text-muted-foreground" />
                                  </a>
                                </Button>
                                <Button
                                  variant="outline"
                                  size="icon"
                                  asChild
                                  className="size-8 shrink-0"
                                  title={t.downloadLabel}
                                  aria-label={t.downloadLabel}
                                >
                                  <a
                                    href={`/api/depo/label/${encodeURIComponent(order.ozonOrderId)}?download=1`}
                                  >
                                    <Download className="size-3.5" />
                                  </a>
                                </Button>
                              </div>
                            ) : (
                              <span className="text-xs text-muted-foreground">{t.noLabel}</span>
                            )}

                            {isAdmin && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="h-8 gap-1.5 whitespace-nowrap px-2.5 text-xs text-muted-foreground hover:text-foreground"
                                onClick={() => openNoteDialog(order)}
                              >
                                <Pencil className="size-3" />
                                <span>{order.warehouseNote ? t.adminNote.edit : t.adminNote.add}</span>
                              </Button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Sağ Sütun (Masaüstü): Kartın Sağında Yatay Not Kağıdı */}
              {notedOrders.length > 0 && (
                <div className="hidden flex-col gap-3 pt-1 lg:flex">
                  {notedOrders.map(({ order, idx }) => (
                    <div
                      key={`sticky-${order.ozonOrderId}-${order.lsBarcode}`}
                      className="relative overflow-hidden rounded-lg border border-[#e6cf7a] bg-[#fefce8] shadow-[0_8px_20px_-8px_rgba(113,63,18,0.24),0_1px_3px_rgba(0,0,0,0.06)] transition-transform duration-150 lg:rotate-[0.4deg] lg:hover:rotate-0"
                      style={{
                        backgroundImage:
                          'repeating-linear-gradient(to bottom, transparent, transparent 23px, rgba(180, 140, 40, 0.11) 23px, rgba(180, 140, 40, 0.11) 24px)',
                      }}
                    >
                      {/* Yapışkan üst bant */}
                      <div className="flex items-center justify-between gap-2 border-b border-[#e6cf7a]/80 bg-[#fef08a]/60 px-3.5 py-2">
                        <div className="flex min-w-0 items-center gap-2">
                          {group.isMultiOrder && (
                            <span className="inline-flex size-5 shrink-0 items-center justify-center rounded bg-[#132a52] text-[11px] font-semibold text-white tabular-nums">
                              {idx + 1}
                            </span>
                          )}
                          <span className="truncate text-[11px] font-semibold uppercase tracking-wider text-[#713f12]">
                            {t.warehouseNoteTitle}
                          </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono text-[11px] font-medium text-[#713f12]/80">
                            {order.ozonOrderId}
                          </span>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => openNoteDialog(order)}
                              className="rounded p-0.5 text-[#713f12]/70 transition-colors hover:bg-[#eab308]/20 hover:text-[#422006]"
                              title={t.adminNote.edit}
                              aria-label={t.adminNote.edit}
                            >
                              <Pencil className="size-3" />
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Çizgili not kağıdı metni */}
                      <div className="relative px-3.5 py-3">
                        <p className="whitespace-pre-wrap text-[13px] leading-6 font-normal text-[#422006]">
                          {order.warehouseNote}
                        </p>
                        {/* Sağ alt hafif kâğıt kıvrımı */}
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute right-0 bottom-0 size-4 bg-gradient-to-tl from-[#e6cf7a]/60 via-[#fef08a]/70 to-transparent"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
              </div>
              );
            })}
          </div>
        )}
      </main>

      {/* Sidepanel açıkken arka plan tıklamasıyla kapatma */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-25 bg-black/15 transition-opacity"
          onClick={() => setDrawerOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sağ Kenar Kuyruğu + Kompakt Yan Panel */}
      <div
        className={cn(
          'fixed inset-y-0 right-0 z-30 w-[min(88vw,400px)] transition-transform duration-200 ease-out',
          drawerOpen ? 'translate-x-0' : 'translate-x-full'
        )}
      >
        <button
          type="button"
          onClick={() => setDrawerOpen((open) => !open)}
          aria-expanded={drawerOpen}
          aria-label={drawerOpen ? t.drawerCloseAria : t.drawerOpenAria}
          className="absolute -left-9 top-1/2 flex w-9 -translate-y-1/2 flex-col items-center gap-2 rounded-l-lg border border-r-0 border-border bg-background px-1 py-3 text-muted-foreground shadow-sm transition-colors hover:bg-muted hover:text-foreground"
        >
          {drawerOpen ? (
            <ChevronRight className="size-4 shrink-0" />
          ) : (
            <ChevronLeft className="size-4 shrink-0" />
          )}
          <span className="[writing-mode:vertical-rl] rotate-180 text-[11px] font-medium tracking-wide">
            {t.drawerHandle}
          </span>
          <span className="text-[10px] font-semibold tabular-nums text-foreground">
            {counts.active}
          </span>
        </button>

        {/* Sidepanel Gövdesi */}
        <aside className="flex h-full flex-col border-l border-border bg-background shadow-lg">
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <h2 className="text-sm font-semibold tracking-tight">{t.drawerTitle}</h2>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground"
                onClick={() => fetchDrawerList(scope)}
                disabled={drawerLoading}
                aria-label={t.refresh}
                title={t.refresh}
              >
                <RefreshCw className={cn('size-3.5', drawerLoading && 'animate-spin')} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground"
                onClick={() => setDrawerOpen(false)}
                aria-label={t.drawerCloseAria}
              >
                <X className="size-4" />
              </Button>
            </div>
          </div>

          <div className="border-b border-border px-3 py-2">
            <Tabs value={scope} onValueChange={(val) => setScope(val as WarehouseScope)}>
              <TabsList className="grid h-auto w-full grid-cols-3">
                <TabsTrigger value="active" className="gap-1 px-1.5 py-1.5 text-[11px]">
                  <span className="truncate">{t.tabs.active}</span>
                  <span className="text-[10px] text-muted-foreground tabular-nums">{counts.active}</span>
                </TabsTrigger>
                <TabsTrigger value="multi" className="gap-1 px-1.5 py-1.5 text-[11px]">
                  <span className="truncate">{t.tabs.multi}</span>
                  <span className="text-[10px] text-muted-foreground tabular-nums">{counts.multi}</span>
                </TabsTrigger>
                <TabsTrigger value="all" className="gap-1 px-1.5 py-1.5 text-[11px]">
                  <span className="truncate">{t.tabs.all}</span>
                  <span className="text-[10px] text-muted-foreground tabular-nums">{counts.all}</span>
                </TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          {/* Kompakt Kargo Listesi */}
          <div className="flex-1 overflow-y-auto bg-bg-page p-2.5">
            {drawerError && (
              <div className="mb-2.5">
                <Alert variant="destructive">
                  <AlertCircle className="size-4" />
                  <AlertDescription className="text-xs">{drawerError}</AlertDescription>
                </Alert>
              </div>
            )}

            {drawerLoading && drawerGroups.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                <span>{t.loading}</span>
              </div>
            ) : drawerGroups.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
                <p className="text-xs font-medium text-foreground">{t.emptyListTitle}</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">{t.emptyListDesc}</p>
              </div>
            ) : (
              <div className={cn('flex flex-col gap-2 transition-opacity', drawerLoading && 'opacity-60')}>
                {drawerGroups.map((group) => {
                  const isOnScreen = scannedTrackingSet.has(group.tracking);
                  const firstOrder = group.orders[0];
                  const firstItem = firstOrder?.items[0];
                  const thumb = firstOrder?.items.find((it) => it.image)?.image || null;

                  return (
                    <button
                      key={group.tracking}
                      type="button"
                      onClick={() => selectParcelFromList(group)}
                      className={cn(
                        'flex w-full items-start gap-2.5 rounded-lg border border-border bg-card p-2.5 text-left shadow-2xs transition-colors hover:border-foreground/30',
                        isOnScreen && 'border-foreground ring-1 ring-foreground/15',
                        group.isMultiOrder && 'border-l-[3px] border-l-[#132a52]'
                      )}
                    >
                      {thumb ? (
                        <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded border border-border bg-white p-0.5">
                          <img
                            src={thumb}
                            alt=""
                            className="max-h-full max-w-full object-contain"
                            loading="lazy"
                          />
                        </div>
                      ) : (
                        <div className="flex size-10 shrink-0 items-center justify-center rounded border border-border bg-muted/40 text-muted-foreground">
                          <Package className="size-4 stroke-[1.5]" />
                        </div>
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate font-mono text-xs font-semibold text-foreground">
                            {group.tracking}
                          </span>
                          <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
                            {formatDate(group.latestCreatedAt, locale)}
                          </span>
                        </div>

                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {group.isMultiOrder && (
                            <span className="inline-flex h-4 items-center rounded bg-[#132a52] px-1.5 text-[10px] font-semibold text-white">
                              {t.ordersCount(group.orderCount)}
                            </span>
                          )}
                          {group.hasCancelled && (
                            <Badge variant="destructive" className="h-4 px-1.5 text-[10px]">
                              {t.statuses.cancelled}
                            </Badge>
                          )}
                          {firstItem?.offerId && (
                            <span className="truncate font-mono text-[11px] text-muted-foreground">
                              {firstItem.offerId}
                            </span>
                          )}
                        </div>

                        <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                          {group.isMultiOrder
                            ? group.orders.map((o) => o.ozonOrderId).join(' · ')
                            : firstItem?.name || firstOrder?.ozonOrderId}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Ürün Fotoğrafı Büyütme Modalı */}
      <Dialog open={Boolean(previewImage)} onOpenChange={(open) => !open && setPreviewImage(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="line-clamp-2 pr-6 text-sm font-medium">
              {previewImage?.title}
            </DialogTitle>
          </DialogHeader>
          {previewImage && (
            <div className="flex items-center justify-center rounded-md border border-border bg-white p-4">
              <img
                src={previewImage.src}
                alt={previewImage.title}
                className="max-h-[65vh] max-w-full object-contain"
              />
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Yalnızca Admin: Hızlı Depo Notu Düzenleme */}
      {isAdmin && (
        <Dialog open={Boolean(noteTarget)} onOpenChange={(open) => !open && setNoteTarget(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>
                {t.adminNote.dialogTitle} ·{' '}
                <span className="font-mono text-sm">{noteTarget?.ozonOrderId}</span>
              </DialogTitle>
            </DialogHeader>
            <Textarea
              rows={4}
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              placeholder={t.adminNote.placeholder}
              disabled={savingNote}
            />
            <DialogFooter className="flex-row justify-between sm:justify-between">
              {noteTarget?.warehouseNote ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  onClick={() => saveWarehouseNote(true)}
                  disabled={savingNote}
                >
                  {t.adminNote.clear}
                </Button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setNoteTarget(null)}
                  disabled={savingNote}
                >
                  {t.adminNote.cancel}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => saveWarehouseNote(false)}
                  disabled={savingNote}
                >
                  {savingNote ? (
                    <>
                      <Loader2 className="size-3.5 animate-spin" />
                      {t.adminNote.saving}
                    </>
                  ) : (
                    t.adminNote.save
                  )}
                </Button>
              </div>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
