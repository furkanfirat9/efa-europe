'use client';

import React from 'react';
import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';

// Sidebar yalnızca admin oturumunda ve panel içi sayfalarda dinamik yüklenir;
// /depo, /login ve 404 ekranlarında ne render edilir ne de istemci JS paketine girer.
const Sidebar = dynamic(() => import('@/components/Sidebar'), { ssr: false });

/** Koyu konsol dilini kullanan sayfalar; geri kalanı beyaz/açık içerik alanında açılır. */
const CONSOLE_ROUTES = ['/fiyat-endeksi'];

export default function AppLayoutShell({
  children,
  canSeeSidebar = false,
}: {
  children: React.ReactNode;
  canSeeSidebar?: boolean;
}) {
  const pathname = usePathname();
  const lowerPath = (pathname || '').toLowerCase();

  // /analitik tam ekran, bağımsız ve sidebarsız açılır
  if (lowerPath === '/analitik') {
    return <main className="w-full min-h-screen bg-canvas">{children}</main>;
  }

  // Admin oturumu yoksa (oturumsuz, warehouse rolü veya 404) ya da standalone sayfalarda menü gösterilmez.
  if (
    !canSeeSidebar ||
    lowerPath === '/login' ||
    lowerPath === '/depo' ||
    lowerPath.startsWith('/depo/') ||
    lowerPath === '/kapak-sablon/arama'
  ) {
    return <main className="w-full">{children}</main>;
  }

  const isConsole = CONSOLE_ROUTES.includes(pathname);

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      {/* min-w-0: geniş bir tablo flex öğesini şişirip sayfayı yatay
          kaydırmaya zorlamasın (varsayılan min-width: auto bunu yapıyor). */}
      <div className={`flex min-w-0 flex-1 flex-col ${isConsole ? 'bg-canvas' : 'bg-bg-page'}`}>
        {children}
      </div>
    </div>
  );
}
