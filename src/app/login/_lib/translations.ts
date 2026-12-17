import type { Locale } from '@/lib/i18n/locale';

export type LoginErrorCode =
  | 'MISSING_CREDENTIALS'
  | 'INVALID_CREDENTIALS'
  | 'RATE_LIMITED'
  | 'SERVER_ERROR';

export interface LoginTranslations {
  title: string;
  subtitle: string;
  usernameLabel: string;
  usernamePlaceholder: string;
  passwordLabel: string;
  showPassword: string;
  hidePassword: string;
  capsLockOn: string;
  submit: string;
  submitting: string;
  lockedTitle: string;
  /** Geri sayım zamanının önünde ve arkasında gösterilecek metin parçaları. */
  lockedBeforeTime: string;
  lockedAfterTime: string;
  remainingAttempts: (n: number) => string;
  errors: Record<LoginErrorCode, string>;
  languageLabel: string;
  weatherSource: string;
  cities: Record<string, string>;
}

function russianRemainingAttempts(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `Осталась ${n} попытка.`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `Осталось ${n} попытки.`;
  return `Осталось ${n} попыток.`;
}

function polishRemainingAttempts(n: number): string {
  if (n === 1) return 'Pozostała 1 próba.';
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `Pozostały ${n} próby.`;
  return `Pozostało ${n} prób.`;
}

export const LOGIN_TRANSLATIONS: Record<Locale, LoginTranslations> = {
  tr: {
    title: 'Giriş yap',
    subtitle: 'Yönetim paneline devam etmek için bilgilerinizi girin.',
    usernameLabel: 'Kullanıcı adı',
    usernamePlaceholder: 'kullanıcı adınız',
    passwordLabel: 'Şifre',
    showPassword: 'Şifreyi göster',
    hidePassword: 'Şifreyi gizle',
    capsLockOn: 'Caps Lock açık',
    submit: 'Giriş yap',
    submitting: 'Giriş yapılıyor…',
    lockedTitle: 'Çok fazla hatalı deneme yapıldı',
    lockedBeforeTime: '',
    lockedAfterTime: ' sonra tekrar deneyebilirsiniz.',
    remainingAttempts: (n) => `${n} deneme hakkınız kaldı.`,
    errors: {
      MISSING_CREDENTIALS: 'Kullanıcı adı ve şifre gerekli.',
      INVALID_CREDENTIALS: 'Kullanıcı adı ya da şifre hatalı.',
      RATE_LIMITED: 'Çok fazla hatalı deneme yapıldı.',
      SERVER_ERROR: 'Giriş yapılamadı.',
    },
    languageLabel: 'Dil seçin',
    weatherSource: 'Hava durumu: MET Norway',
    cities: {
      istanbul: 'İstanbul',
      frankfurt: 'Frankfurt',
      londra: 'Londra',
      moskova: 'Moskova',
      washington: 'Washington',
      varsova: 'Varşova',
      pekin: 'Pekin',
    },
  },
  ru: {
    title: 'Вход',
    subtitle: 'Введите данные для входа в панель управления.',
    usernameLabel: 'Имя пользователя',
    usernamePlaceholder: 'ваш логин',
    passwordLabel: 'Пароль',
    showPassword: 'Показать пароль',
    hidePassword: 'Скрыть пароль',
    capsLockOn: 'Включён Caps Lock',
    submit: 'Войти',
    submitting: 'Вход…',
    lockedTitle: 'Слишком много неудачных попыток',
    lockedBeforeTime: 'Повторите попытку через ',
    lockedAfterTime: '.',
    remainingAttempts: russianRemainingAttempts,
    errors: {
      MISSING_CREDENTIALS: 'Введите имя пользователя и пароль.',
      INVALID_CREDENTIALS: 'Неверное имя пользователя или пароль.',
      RATE_LIMITED: 'Слишком много неудачных попыток.',
      SERVER_ERROR: 'Не удалось войти.',
    },
    languageLabel: 'Выбрать язык',
    weatherSource: 'Погода: MET Norway',
    cities: {
      istanbul: 'Стамбул',
      frankfurt: 'Франкфурт',
      londra: 'Лондон',
      moskova: 'Москва',
      washington: 'Вашингтон',
      varsova: 'Варшава',
      pekin: 'Пекин',
    },
  },
  pl: {
    title: 'Zaloguj się',
    subtitle: 'Wprowadź dane, aby przejść do panelu.',
    usernameLabel: 'Nazwa użytkownika',
    usernamePlaceholder: 'twoja nazwa użytkownika',
    passwordLabel: 'Hasło',
    showPassword: 'Pokaż hasło',
    hidePassword: 'Ukryj hasło',
    capsLockOn: 'Włączony Caps Lock',
    submit: 'Zaloguj się',
    submitting: 'Logowanie…',
    lockedTitle: 'Zbyt wiele nieudanych prób',
    lockedBeforeTime: 'Spróbuj ponownie za ',
    lockedAfterTime: '.',
    remainingAttempts: polishRemainingAttempts,
    errors: {
      MISSING_CREDENTIALS: 'Wymagana jest nazwa użytkownika i hasło.',
      INVALID_CREDENTIALS: 'Nieprawidłowa nazwa użytkownika lub hasło.',
      RATE_LIMITED: 'Zbyt wiele nieudanych prób.',
      SERVER_ERROR: 'Nie udało się zalogować.',
    },
    languageLabel: 'Wybierz język',
    weatherSource: 'Pogoda: MET Norway',
    cities: {
      istanbul: 'Stambuł',
      frankfurt: 'Frankfurt',
      londra: 'Londyn',
      moskova: 'Moskwa',
      washington: 'Waszyngton',
      varsova: 'Warszawa',
      pekin: 'Pekin',
    },
  },
};
