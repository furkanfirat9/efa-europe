'use client';

import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/shadcn/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/shadcn/select';
import { Skeleton } from '@/components/shadcn/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/shadcn/table';
import { formatNumber, formatTL, formatUSD } from '@/lib/format';
import type { OrderPayoutRow } from '@/lib/orders/orderPayout';
import type { PayoutEstimate, PayoutLine } from '@/lib/ozon/pendingPayout';
import { cn } from '@/lib/utils';
import { AVAILABLE_YEARS, MONTHS, type OrderItem } from '@/app/siparisler/types';
import { OrderStatusBadge } from '@/app/siparisler/_components/OrderStatusBadge';
import { formatDate } from '@/app/siparisler/utils';

/**
 * Kâr ve Ödeme: sipariş bazında alış, satış, net kâr ve Ozon'un ödeyeceği tutar.
 * Sağ üst: seçilen ayın 15'i ve 25'indeki Ozon ödemesi için biriken tahmini tutar (src/lib/ozon/pendingPayout.ts).
 * Tablo: sipariş başına Ozon ödemesi ve net kâr (src/lib/orders/orderPayout.ts).
 */

/** Tablonun toplamları: alış (₺), ciro ($), LS payı (₺), net kâr (₺), Ozon ödemesi (₺ ve $). */
function SummaryCards({ orders, rows }: { orders: OrderItem[] | null; rows: Map<string, OrderPayoutRow> | null }) {
  const ready = orders !== null && rows !== null;
  let buy = 0;
  let revenue = 0;
  let profit = 0;
  let profitUsd = 0;
  let depot = 0;
  let payoutTry = 0;
  let payoutUsd = 0;
  let missingBuyCount = 0;
  for (const o of orders ?? []) {
    const row = rows?.get(o.postingNumber);
    const hasBuy = Number(o.buyPrice) > 0 || (row?.buyTry ?? 0) > 0;
    if (!hasBuy) missingBuyCount++;
    buy += Number(o.buyPrice) > 0 ? Number(o.buyPrice) : (row?.buyTry ?? 0);
    if (o.currency === 'USD') revenue += o.salePrice;
    profit += row?.netProfitTry ?? 0;
    profitUsd += row?.netProfitUsd ?? 0;
    depot += row?.depotTry ?? 0;
    payoutTry += row?.payoutTry ?? 0;
    payoutUsd += row?.payoutUsd ?? 0;
  }

  const cards = [
    { label: 'Toplam alış', value: formatTL(buy, false) },
    { label: 'Toplam ciro', value: formatUSD(revenue) },
    { label: 'Toplam LS payı', value: formatTL(depot, false) },
    {
      label: 'Toplam kâr',
      value: formatTL(profit, false),
      sub: missingBuyCount > 0 ? `${formatUSD(profitUsd)} · ${missingBuyCount} alış bekliyor` : formatUSD(profitUsd),
      negative: profit < 0,
    },
    { label: 'Toplam ödeme', value: formatTL(payoutTry, false), sub: formatUSD(payoutUsd) },
  ];

  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
      {cards.map((c) => (
        <Card key={c.label} className="gap-1 py-4">
          <CardHeader className="px-4">
            <CardDescription>{c.label}</CardDescription>
            <CardTitle className={cn('text-2xl font-semibold tabular-nums', c.negative && 'text-destructive')}>
              {ready ? c.value : <Skeleton className="h-8 w-28" />}
            </CardTitle>
            {ready && c.sub && <p className="text-xs text-muted-foreground tabular-nums">{c.sub}</p>}
          </CardHeader>
        </Card>
      ))}
    </div>
  );
}

function PayoutValue({ line, loading }: { line?: PayoutLine; loading: boolean }) {
  if (loading) return <Skeleton className="inline-block h-5 w-24 align-middle" />;
  if (!line) return <span>—</span>;
  if (line.status === 'paid') return <span className="text-muted-foreground">Ödendi</span>;
  if (line.usd === null) return <span>—</span>;
  return (
    <span title={line.status === 'open' ? 'Dönem sürüyor, tutar artabilir' : 'Dönem kapandı, ödeme bekleniyor'}>
      {line.tryAmount !== null ? `≈ ${formatTL(line.tryAmount, false)}` : '—'}
      <span className="ml-1.5 text-sm font-normal text-muted-foreground">{formatUSD(line.usd)}</span>
    </span>
  );
}
/** Teslim edilenler üstte; her grup kendi içinde sipariş tarihine göre (eskiden yeniye). */
function sortOrders(orders: OrderItem[]): OrderItem[] {
  const time = (o: OrderItem) => (o.inProcessAt ? Date.parse(o.inProcessAt) : 0);
  return [...orders].sort(
    (a, b) => Number(b.status === 'delivered') - Number(a.status === 'delivered') || time(a) - time(b)
  );
}

const ESTIMATE_HINT = 'Ozon kesintileri henüz kesinleşmedi; teslimattan sonra kesinleşir';

/** "2026-12-25" → "25.12" */
const shortDate = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;

/** LS payı, Net kâr ve Ödeme hücreleri. Kesintiler tahminse üzerine gelince açıklama çıkar. */
function ProfitCells({ row, loading }: { row?: OrderPayoutRow; loading: boolean }) {
  if (loading) {
    return (
      <>
        {[0, 1, 2].map((i) => (
          <TableCell key={i} className="text-right">
            <Skeleton className="ml-auto h-4 w-16" />
          </TableCell>
        ))}
      </>
    );
  }
  if (!row) {
    return (
      <>
        {[0, 1, 2].map((i) => (
          <TableCell key={i} className="text-right text-muted-foreground">
            —
          </TableCell>
        ))}
      </>
    );
  }
  const title = row.estimate ? ESTIMATE_HINT : undefined;
  return (
    <>
      <TableCell
        title="LS depo ücreti (kabul, sevk, paket), tarifeden"
        className="text-right tabular-nums"
      >
        {row.depotTry ? formatTL(row.depotTry) : '—'}
      </TableCell>
      <TableCell
        title={title}
        className={cn(
          'text-right font-medium tabular-nums',
          row.netProfitTry !== null && row.netProfitTry < 0 && 'text-destructive'
        )}
      >
        <div>{row.netProfitTry !== null ? formatTL(row.netProfitTry) : '—'}</div>
        <div className="text-xs font-normal text-muted-foreground">{formatUSD(row.netProfitUsd)}</div>
      </TableCell>
      <TableCell title={title} className="text-right tabular-nums">
        <div>{row.payoutTry !== null ? formatTL(row.payoutTry) : '—'}</div>
        <div className="text-xs text-muted-foreground">
          {formatUSD(row.payoutUsd)}
          {row.payDate && ` · ${shortDate(row.payDate)}`}
        </div>
      </TableCell>
    </>
  );
}

export default function KarVeOdemePage() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [orders, setOrders] = useState<OrderItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [payout, setPayout] = useState<PayoutEstimate | null>(null);
  const [payoutError, setPayoutError] = useState<string | null>(null);
  const [rows, setRows] = useState<Map<string, OrderPayoutRow> | null>(null);
  const [rowsError, setRowsError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setOrders(null);
    setError(null);
    fetch(`/api/siparisler?year=${year}&month=${month}&limit=1000`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        if (!data.success) throw new Error(data.error_message || 'Siparişler yüklenemedi.');
        setOrders(sortOrders((data.items as OrderItem[]).filter((o) => o.status !== 'cancelled')));
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Siparişler yüklenemedi.');
      });
    return () => {
      cancelled = true;
    };
  }, [year, month]);

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    setRowsError(null);
    fetch(`/api/kar-ve-odeme/siparisler?year=${year}&month=${month}`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        if (!data.success) throw new Error(data.error_message || 'Sipariş ödemeleri hesaplanamadı.');
        setRows(new Map((data.items as OrderPayoutRow[]).map((r) => [r.postingNumber, r])));
      })
      .catch((err) => {
        if (!cancelled) setRowsError(err instanceof Error ? err.message : 'Sipariş ödemeleri hesaplanamadı.');
      });
    return () => {
      cancelled = true;
    };
  }, [year, month]);

  useEffect(() => {
    let cancelled = false;
    setPayout(null);
    setPayoutError(null);
    fetch(`/api/kar-ve-odeme/odeme?year=${year}&month=${month}`)
      .then((res) => res.json())
      .then((data) => {
        if (cancelled) return;
        if (!data.success) throw new Error(data.error_message || 'Ozon ödemesi hesaplanamadı.');
        setPayout(data as PayoutEstimate);
      })
      .catch((err) => {
        if (!cancelled) setPayoutError(err instanceof Error ? err.message : 'Ozon ödemesi hesaplanamadı.');
      });
    return () => {
      cancelled = true;
    };
  }, [year, month]);

  return (
    <div className="flex-1 space-y-4 bg-background p-4 pt-6 text-foreground md:p-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-3">
          <h1 className="text-3xl font-bold tracking-tight">Kâr ve Ödeme</h1>
          <div className="flex gap-2">
            <Select value={String(month)} onValueChange={(v) => setMonth(Number(v))}>
              <SelectTrigger className="w-32" aria-label="Ay">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MONTHS.map((m) => (
                  <SelectItem key={m.value} value={String(m.value)}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={String(year)} onValueChange={(v) => setYear(Number(v))}>
              <SelectTrigger className="w-24" aria-label="Yıl">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {AVAILABLE_YEARS.map((y) => (
                  <SelectItem key={y} value={String(y)}>
                    {y}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="space-y-1 text-right">
          <p className="text-sm text-muted-foreground">Ozon ödemesi</p>
          {[15, 25].map((day, i) => {
            const line = payout?.lines[i];
            return (
              <div key={day} className="text-lg font-semibold tabular-nums">
                <span className="text-muted-foreground">
                  {day}.{String(month).padStart(2, '0')}.{year}
                </span>
                <span className="mx-2 text-muted-foreground">|</span>
                <PayoutValue line={line} loading={payout === null && !payoutError} />
              </div>
            );
          })}
          {payout?.total && (
            <p
              className="border-t pt-1 text-lg font-semibold tabular-nums"
              title={`Ozon'da biriken ${formatUSD(payout.total.accumulatedUsd)} + yoldaki ${payout.total.inTransitCount} siparişin beklenen ödemesi ${formatUSD(payout.total.inTransitUsd)}`}
            >
              <span className="text-muted-foreground">Toplam</span>
              <span className="mx-2 text-muted-foreground">|</span>
              {payout.total.tryAmount !== null ? `≈ ${formatTL(payout.total.tryAmount, false)}` : '—'}
              <span className="ml-1.5 text-sm font-normal text-muted-foreground">{formatUSD(payout.total.usd)}</span>
            </p>
          )}
          {payoutError ? (
            <p className="text-xs text-destructive">{payoutError}</p>
          ) : (
            payout?.usdTry && (
              <p className="text-xs text-muted-foreground">
                TCMB<span className="mx-2">|</span>
                {formatTL(payout.usdTry)}
              </p>
            )
          )}
        </div>
      </div>

      <SummaryCards orders={orders} rows={rows} />

      {rowsError && <p className="text-sm text-destructive">{rowsError}</p>}
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Tarih</TableHead>
              <TableHead className="w-16">Görsel</TableHead>
              <TableHead>Sipariş no</TableHead>
              <TableHead>Ürün model adı</TableHead>
              <TableHead className="text-right">Alış</TableHead>
              <TableHead className="text-right">Satış</TableHead>
              <TableHead className="text-right">LS payı</TableHead>
              <TableHead className="text-right">Net kâr</TableHead>
              <TableHead className="text-right">Ödeme</TableHead>
              <TableHead className="text-center">Durum</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {error ? (
              <TableRow>
                <TableCell colSpan={10} className="h-24 text-center text-destructive">
                  {error}
                </TableCell>
              </TableRow>
            ) : orders === null ? (
              Array.from({ length: 6 }).map((_, i) => (
                <TableRow key={i}>
                  <TableCell colSpan={10}>
                    <Skeleton className="h-10 w-full" />
                  </TableCell>
                </TableRow>
              ))
            ) : orders.length === 0 ? (
              <TableRow>
                <TableCell colSpan={10} className="h-24 text-center text-muted-foreground">
                  Bu dönemde sipariş yok.
                </TableCell>
              </TableRow>
            ) : (
              orders.map((o) => (
                <TableRow key={o.postingNumber}>
                  <TableCell className="whitespace-nowrap">{formatDate(o.inProcessAt)}</TableCell>
                  <TableCell>
                    {o.productImage ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={o.productImage}
                        alt=""
                        className="size-10 object-contain"
                      />
                    ) : (
                      <div className="flex size-10 items-center justify-center">
                        <ImageOff className="size-4 text-muted-foreground" />
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{o.postingNumber}</TableCell>
                  <TableCell className="max-w-64">
                    <div className="truncate font-medium">{o.productOfferId || '—'}</div>
                    <div className="truncate text-xs text-muted-foreground" title={o.productTitle}>
                      {o.productTitle}
                    </div>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {o.buyPrice ? (
                      formatTL(o.buyPrice)
                    ) : rows?.get(o.postingNumber)?.buyTry ? (
                      <span title="Karttan çekilen tutar girilmedi; €/zł alışın karşılığı">
                        {formatTL(rows.get(o.postingNumber)!.buyTry)}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {o.currency === 'USD' ? formatUSD(o.salePrice) : `${formatNumber(o.salePrice)} ${o.currency}`}
                  </TableCell>
                  <ProfitCells row={rows?.get(o.postingNumber)} loading={rows === null && !rowsError} />
                  <TableCell className="text-center">
                    <OrderStatusBadge status={o.status} statusName={o.statusName} />
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
