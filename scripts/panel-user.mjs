/**
 * Panel kullanıcısı oluşturur, şifresini veya rolünü değiştirir.
 *
 *   npm run kullanici                                    → sorular sorulur (rol dahil)
 *   npm run kullanici -- --rol warehouse                 → depo kullanıcısı oluşturur/günceller
 *   npm run kullanici -- --rol-degistir <ad> <rol>       → mevcut kullanıcının rolünü değiştirir (admin | warehouse)
 *   npm run kullanici -- --liste                         → kayıtlı kullanıcıları ve rollerini gösterir
 *   npm run kullanici -- --sil <ad>                      → kullanıcıyı siler
 *   npm run kullanici -- --herkesi-cikar                 → bütün kullanıcıların bütün oturumlarını kapatır
 *   npm run kullanici -- --denemeler                     → son 30 giriş denemesini gösterir
 *
 * Şifre ekrana yazılmaz ve veritabanına düz metin olarak kaydedilmez;
 * yalnızca scrypt özeti saklanır (src/lib/auth/password.ts).
 * Şifre değişince o kullanıcının açık oturumları kapanır.
 */

import { createInterface } from 'node:readline/promises';
import { stdin, stdout, argv, exit } from 'node:process';
import { PrismaClient } from '@prisma/client';
import { hashPassword, MIN_PASSWORD_LENGTH } from '../src/lib/auth/password.ts';

const VALID_ROLES = new Set(['admin', 'warehouse']);
const prisma = new PrismaClient();

/** Şifre girilirken ekranda görünmesin. */
async function askSecret(question) {
  const rl = createInterface({ input: stdin, output: stdout, terminal: true });
  const promise = rl.question(question);
  rl.output.write = ((write) => (chunk, ...rest) => {
    if (rl.line.length && String(chunk).trim() && !String(chunk).startsWith(question)) return true;
    return write.call(rl.output, chunk, ...rest);
  })(rl.output.write);
  const answer = await promise;
  rl.close();
  stdout.write('\n');
  return answer;
}

async function ask(question) {
  const rl = createInterface({ input: stdin, output: stdout });
  const answer = await rl.question(question);
  rl.close();
  return answer;
}

async function list() {
  const users = await prisma.panelUser.findMany({ orderBy: { username: 'asc' } });
  if (!users.length) {
    console.log('Kayıtlı kullanıcı yok. `npm run kullanici` ile bir kullanıcı oluşturun.');
    return;
  }
  console.log(`${users.length} kullanıcı:`);
  for (const u of users) {
    const last = u.lastLoginAt ? u.lastLoginAt.toLocaleString('tr-TR') : 'hiç giriş yapılmadı';
    console.log(`  • ${u.username}  [${u.role}]  (son giriş: ${last})`);
  }
}

async function remove(username) {
  const deleted = await prisma.panelUser.deleteMany({ where: { username: username.trim().toLowerCase() } });
  console.log(deleted.count ? `"${username}" silindi.` : `"${username}" bulunamadı.`);
}

async function changeRole(usernameRaw, roleRaw) {
  const username = usernameRaw?.trim().toLowerCase();
  const role = roleRaw?.trim().toLowerCase();
  if (!username || !VALID_ROLES.has(role)) {
    console.error('Kullanım: npm run kullanici -- --rol-degistir <kullanıcı adı> <admin|warehouse>');
    exit(1);
  }
  const existing = await prisma.panelUser.findUnique({ where: { username } });
  if (!existing) {
    console.error(`"${username}" bulunamadı.`);
    exit(1);
  }
  await prisma.panelUser.update({
    where: { username },
    // Rol değişiminde açık oturumlar ve tanıdık tarayıcı çerezleri anında iptal edilir.
    data: { role, sessionVersion: { increment: 1 } },
  });
  console.log(`"${username}" kullanıcısının rolü "${role}" olarak güncellendi ve mevcut oturumları kapatıldı.`);
}

async function logoutEveryone() {
  const updated = await prisma.panelUser.updateMany({ data: { sessionVersion: { increment: 1 } } });
  console.log(`${updated.count} kullanıcının bütün oturumları kapatıldı.`);
}

async function attempts() {
  const rows = await prisma.loginAttempt.findMany({ orderBy: { createdAt: 'desc' }, take: 30 });
  if (!rows.length) {
    console.log('Kayıtlı giriş denemesi yok.');
    return;
  }
  for (const r of rows) {
    const when = r.createdAt.toLocaleString('tr-TR');
    const device = r.deviceId ? '  (tanıdık tarayıcı)' : '';
    console.log(`  ${r.success ? 'başarılı' : 'HATALI  '}  ${when}  ${r.username}  ${r.ip}${device}`);
  }
}

async function upsert(cliRole) {
  if (cliRole && !VALID_ROLES.has(cliRole)) {
    console.error('Geçersiz rol. Yalnızca "admin" veya "warehouse" kullanılabilir.');
    exit(1);
  }

  const usernameRaw = await ask('Kullanıcı adı: ');
  const username = usernameRaw.trim().toLowerCase();
  if (!username || /\s/.test(username)) {
    console.error('Kullanıcı adı boş olamaz ve boşluk içeremez.');
    exit(1);
  }

  const existing = await prisma.panelUser.findUnique({ where: { username } });
  if (existing) console.log(`"${username}" zaten var (mevcut rol: ${existing.role}); şifresi değiştirilecek.`);

  const defaultRole = cliRole || existing?.role || 'admin';
  let role = cliRole;
  if (!role) {
    const roleRaw = (await ask(`Rol [admin/warehouse] (varsayılan: ${defaultRole}): `)).trim().toLowerCase();
    role = roleRaw || defaultRole;
    if (!VALID_ROLES.has(role)) {
      console.error('Geçersiz rol. Yalnızca "admin" veya "warehouse" kullanılabilir.');
      exit(1);
    }
  }

  const password = await askSecret('Şifre (ekranda görünmez): ');
  if (password.length < MIN_PASSWORD_LENGTH) {
    console.error(`Şifre en az ${MIN_PASSWORD_LENGTH} karakter olmalı.`);
    exit(1);
  }
  const again = await askSecret('Şifre (tekrar): ');
  if (password !== again) {
    console.error('Şifreler aynı değil.');
    exit(1);
  }

  const passwordHash = await hashPassword(password);
  await prisma.panelUser.upsert({
    where: { username },
    // Oturum sürümü artar: eski şifreyle açılmış oturumlar ve tanıdık tarayıcılar geçersiz olur.
    update: { passwordHash, role, sessionVersion: { increment: 1 } },
    create: { username, passwordHash, role },
  });

  console.log(
    existing
      ? `"${username}" kullanıcısı güncellendi (rol: ${role}).`
      : `"${username}" kullanıcısı oluşturuldu (rol: ${role}).`
  );
}

try {
  const args = argv.slice(2);
  if (args.includes('--liste')) {
    await list();
  } else if (args.includes('--herkesi-cikar')) {
    await logoutEveryone();
  } else if (args.includes('--denemeler')) {
    await attempts();
  } else if (args.includes('--sil')) {
    const username = args[args.indexOf('--sil') + 1];
    if (!username) {
      console.error('Kullanım: npm run kullanici -- --sil <kullanıcı adı>');
      exit(1);
    }
    await remove(username);
  } else if (args.includes('--rol-degistir')) {
    const idx = args.indexOf('--rol-degistir');
    await changeRole(args[idx + 1], args[idx + 2]);
  } else {
    const roleIdx = args.indexOf('--rol');
    const cliRole = roleIdx >= 0 ? args[roleIdx + 1]?.trim().toLowerCase() : undefined;
    await upsert(cliRole);
  }
} catch (err) {
  console.error('Hata:', err.message);
  exit(1);
} finally {
  await prisma.$disconnect();
}
