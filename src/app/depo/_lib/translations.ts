import type { Locale } from '@/lib/i18n/locale';
import type { WarehouseOzonStatus } from '@/lib/warehouse/parcels';

export interface WarehouseTranslations {
  brandSub: string;
  backToPanel: string;
  logout: string;
  languageLabel: string;
  searchTitle: string;
  searchPlaceholder: string;
  searchButton: string;
  clearSearch: string;
  clearAll: string;
  removeCard: string;
  refresh: string;
  drawerHandle: string;
  drawerOpenAria: string;
  drawerCloseAria: string;
  drawerTitle: string;
  tabs: {
    active: string;
    multi: string;
    all: string;
  };
  scannedCount: (n: number) => string;
  notFoundFor: (q: string) => string;
  alreadyInList: (tracking: string) => string;
  emptyListTitle: string;
  emptyListDesc: string;
  trackingLabel: string;
  copyTracking: string;
  copyOrderId: string;
  copyLsBarcode: string;
  copied: string;
  ordersCount: (n: number) => string;
  itemsCount: (n: number) => string;
  multiOrderBanner: (n: number) => string;
  cancelledBanner: string;
  ozonOrderLabel: string;
  lsBarcodeLabel: string;
  qtyAndParcelLabel: string;
  modelLabel: string;
  qtyUnit: (n: number) => string;
  qtyAttention: (n: number) => string;
  splitParcelNotice: (total: number) => string;
  otherTrackingLabel: string;
  warehouseNoteTitle: string;
  openLabel: string;
  downloadLabel: string;
  noLabel: string;
  zoomImage: string;
  close: string;
  loading: string;
  loadError: string;
  statuses: Record<WarehouseOzonStatus, string>;
  adminNote: {
    add: string;
    edit: string;
    dialogTitle: string;
    placeholder: string;
    save: string;
    saving: string;
    cancel: string;
    clear: string;
    saved: string;
    saveError: string;
  };
}

function ruPlural(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} ${one}`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} ${few}`;
  return `${n} ${many}`;
}

function plPlural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return `1 ${one}`;
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} ${few}`;
  return `${n} ${many}`;
}

export const WAREHOUSE_TRANSLATIONS: Record<Locale, WarehouseTranslations> = {
  tr: {
    brandSub: 'Depo Takip',
    backToPanel: 'Fulfillment',
    logout: 'Çıkış',
    languageLabel: 'Dil seçin',
    searchTitle: 'Kargo Barkodu Okutun',
    searchPlaceholder: 'Takip numarası',
    searchButton: 'Ekle',
    clearSearch: 'Temizle',
    clearAll: 'Listeyi temizle',
    removeCard: 'Ekrandan kaldır',
    refresh: 'Yenile',
    drawerHandle: 'Liste',
    drawerOpenAria: 'Kargo listesini aç',
    drawerCloseAria: 'Kargo listesini kapat',
    drawerTitle: 'Kargo Listesi',
    tabs: {
      active: 'Son Kargolar',
      multi: 'Birleşik Koliler',
      all: 'Tümü',
    },
    scannedCount: (n) => `${n} koli`,
    notFoundFor: (q) => `Kargo bulunamadı: ${q}`,
    alreadyInList: (tracking) => `Zaten ekranda: ${tracking}`,
    emptyListTitle: 'Gösterilecek kargo yok',
    emptyListDesc: 'Bu sekmede şu an kayıtlı kargo bulunmuyor.',
    trackingLabel: 'Takip no',
    copyTracking: 'Takip numarasını kopyala',
    copyOrderId: 'Ozon sipariş numarasını kopyala',
    copyLsBarcode: 'Sistem barkodunu kopyala',
    copied: 'Kopyalandı',
    ordersCount: (n) => `${n} Ozon siparişi`,
    itemsCount: (n) => `${n} adet`,
    multiOrderBanner: (n) =>
      `Birleşik koli: Bu kolide ${n} farklı Ozon siparişi var. Ürünleri aşağıdaki siparişlere göre ayırın.`,
    cancelledBanner: 'Dikkat: Bu kolide iptal edilmiş Ozon siparişi bulunuyor.',
    ozonOrderLabel: 'Ozon siparişi',
    lsBarcodeLabel: 'Sistem barkodu',
    qtyAndParcelLabel: 'Adet & Koli',
    modelLabel: 'Model',
    qtyUnit: (n) => `${n} adet`,
    qtyAttention: (n) => `${n} adet — DİKKAT`,
    splitParcelNotice: (total) => `Bu sipariş ${total} ayrı kolide geliyor`,
    otherTrackingLabel: 'Diğer koli:',
    warehouseNoteTitle: 'Not',
    openLabel: 'Etiket PDF',
    downloadLabel: 'PDF indir',
    noLabel: 'Etiket yok',
    zoomImage: 'Fotoğrafı büyüt',
    close: 'Kapat',
    loading: 'Yükleniyor…',
    loadError: 'Kargo listesi yüklenemedi. Yeniden deneyin.',
    statuses: {
      awaiting_packaging: 'Paketleniyor',
      awaiting_deliver: 'Gönderime hazır',
      delivering: 'Sevk edildi',
      delivered: 'Teslim edildi',
      cancelled: 'İPTAL EDİLDİ',
      other: 'Beklemede',
    },
    adminNote: {
      add: 'Not ekle',
      edit: 'Notu düzenle',
      dialogTitle: 'Not',
      placeholder: 'Not yazın…',
      save: 'Kaydet',
      saving: 'Kaydediliyor…',
      cancel: 'Vazgeç',
      clear: 'Notu sil',
      saved: 'Depo notu güncellendi.',
      saveError: 'Depo notu kaydedilemedi.',
    },
  },
  ru: {
    brandSub: 'Склад',
    backToPanel: 'Панель',
    logout: 'Выйти',
    languageLabel: 'Выбрать язык',
    searchTitle: 'Сканируйте трек-номер',
    searchPlaceholder: 'Трек-номер',
    searchButton: 'Найти',
    clearSearch: 'Очистить',
    clearAll: 'Очистить список',
    removeCard: 'Убрать с экрана',
    refresh: 'Обновить',
    drawerHandle: 'Список',
    drawerOpenAria: 'Открыть список посылок',
    drawerCloseAria: 'Закрыть список посылок',
    drawerTitle: 'Список посылок',
    tabs: {
      active: 'Последние',
      multi: 'Сборные посылки',
      all: 'Все',
    },
    scannedCount: (n) => ruPlural(n, 'посылка', 'посылки', 'посылок'),
    notFoundFor: (q) => `Посылка не найдена: ${q}`,
    alreadyInList: (tracking) => `Уже на экране: ${tracking}`,
    emptyListTitle: 'Нет посылок',
    emptyListDesc: 'В этом разделе сейчас нет записей.',
    trackingLabel: 'Трек-номер',
    copyTracking: 'Копировать трек-номер',
    copyOrderId: 'Копировать номер заказа Ozon',
    copyLsBarcode: 'Копировать код в системе',
    copied: 'Скопировано',
    ordersCount: (n) => ruPlural(n, 'заказ Ozon', 'заказа Ozon', 'заказов Ozon'),
    itemsCount: (n) => `${n} шт.`,
    multiOrderBanner: (n) =>
      `Сборная посылка: внутри ${ruPlural(n, 'заказ Ozon', 'заказа Ozon', 'заказов Ozon')}. Разделите товары по заказам ниже.`,
    cancelledBanner: 'Внимание: в этой посылке есть отменённый заказ Ozon.',
    ozonOrderLabel: 'Заказ Ozon',
    lsBarcodeLabel: 'Код в системе',
    qtyAndParcelLabel: 'Кол-во и габариты',
    modelLabel: 'Модель',
    qtyUnit: (n) => `${n} шт.`,
    qtyAttention: (n) => `${n} шт. — ВНИМАНИЕ`,
    splitParcelNotice: (total) => `Этот заказ едет в ${total} отдельных посылках`,
    otherTrackingLabel: 'Другой трек:',
    warehouseNoteTitle: 'Заметка',
    openLabel: 'Этикетка PDF',
    downloadLabel: 'Скачать PDF',
    noLabel: 'Нет этикетки',
    zoomImage: 'Увеличить фото',
    close: 'Закрыть',
    loading: 'Загрузка…',
    loadError: 'Не удалось загрузить данные. Попробуйте обновить.',
    statuses: {
      awaiting_packaging: 'Ожидает сборки',
      awaiting_deliver: 'Готов к отгрузке',
      delivering: 'В доставке',
      delivered: 'Доставлен',
      cancelled: 'ОТМЕНЁН',
      other: 'В ожидании',
    },
    adminNote: {
      add: 'Добавить заметку',
      edit: 'Изменить заметку',
      dialogTitle: 'Заметка',
      placeholder: 'Введите комментарий…',
      save: 'Сохранить',
      saving: 'Сохранение…',
      cancel: 'Отмена',
      clear: 'Удалить',
      saved: 'Комментарий обновлён.',
      saveError: 'Не удалось сохранить комментарий.',
    },
  },
  pl: {
    brandSub: 'Magazyn',
    backToPanel: 'Panel',
    logout: 'Wyloguj',
    languageLabel: 'Wybierz język',
    searchTitle: 'Zeskanuj kod przesyłki',
    searchPlaceholder: 'Numer przesyłki',
    searchButton: 'Szukaj',
    clearSearch: 'Wyczyść',
    clearAll: 'Wyczyść listę',
    removeCard: 'Usuń z ekranu',
    refresh: 'Odśwież',
    drawerHandle: 'Lista',
    drawerOpenAria: 'Otwórz listę przesyłek',
    drawerCloseAria: 'Zamknij listę przesyłek',
    drawerTitle: 'Lista przesyłek',
    tabs: {
      active: 'Ostatnie',
      multi: 'Paczki zbiorcze',
      all: 'Wszystkie',
    },
    scannedCount: (n) => plPlural(n, 'paczka', 'paczki', 'paczek'),
    notFoundFor: (q) => `Nie znaleziono: ${q}`,
    alreadyInList: (tracking) => `Już na ekranie: ${tracking}`,
    emptyListTitle: 'Brak przesyłek',
    emptyListDesc: 'W tej zakładce nie ma obecnie żadnych przesyłek.',
    trackingLabel: 'Nr przesyłki',
    copyTracking: 'Kopiuj numer przesyłki',
    copyOrderId: 'Kopiuj numer zamówienia Ozon',
    copyLsBarcode: 'Kopiuj kod w systemie',
    copied: 'Skopiowano',
    ordersCount: (n) => plPlural(n, 'zamówienie Ozon', 'zamówienia Ozon', 'zamówień Ozon'),
    itemsCount: (n) => `${n} szt.`,
    multiOrderBanner: (n) =>
      `Paczka zbiorcza: wewnątrz znajduje się ${plPlural(n, 'zamówienie Ozon', 'zamówienia Ozon', 'zamówień Ozon')}. Rozdziel produkty według zamówień poniżej.`,
    cancelledBanner: 'Uwaga: w tej paczce znajduje się anulowane zamówienie Ozon.',
    ozonOrderLabel: 'Zamówienie Ozon',
    lsBarcodeLabel: 'Kod w systemie',
    qtyAndParcelLabel: 'Ilość i wymiary',
    modelLabel: 'Model',
    qtyUnit: (n) => `${n} szt.`,
    qtyAttention: (n) => `${n} szt. — UWAGA`,
    splitParcelNotice: (total) => `To zamówienie przychodzi w ${total} osobnych paczkach`,
    otherTrackingLabel: 'Inna paczka:',
    warehouseNoteTitle: 'Notatka',
    openLabel: 'Etykieta PDF',
    downloadLabel: 'Pobierz PDF',
    noLabel: 'Brak etykiety',
    zoomImage: 'Powiększ zdjęcie',
    close: 'Zamknij',
    loading: 'Ładowanie…',
    loadError: 'Nie udało się załadować listy przesyłek. Spróbuj ponownie.',
    statuses: {
      awaiting_packaging: 'Do spakowania',
      awaiting_deliver: 'Gotowe do wysyłki',
      delivering: 'W transporcie',
      delivered: 'Dostarczono',
      cancelled: 'ANULOWANE',
      other: 'Oczekuje',
    },
    adminNote: {
      add: 'Dodaj notatkę',
      edit: 'Edytuj notatkę',
      dialogTitle: 'Notatka',
      placeholder: 'Wpisz uwagę…',
      save: 'Zapisz',
      saving: 'Zapisywanie…',
      cancel: 'Anuluj',
      clear: 'Usuń uwagę',
      saved: 'Uwaga została zapisana.',
      saveError: 'Nie udało się zapisać uwagi.',
    },
  },
};
