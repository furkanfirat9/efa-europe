import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import type {
  LSSettingsResponse,
  LSOrderItem,
  LSOrderListItem,
  LSStockItem,
} from './types';

const BASE_URL = process.env.LS_API_BASE_URL || 'https://lpw.betta.ru:8084/grh/api';
const DEFAULT_PARTNER_ID = process.env.LS_PARTNER_ID || '6117';
const DEFAULT_PASSWORD = process.env.LS_PASSWORD || '305:1v[(73y6Bd?';

const LS_TIMEOUT_MS = 20000;

interface ProxyConfig {
  host: string;
  port: number;
  user?: string;
  pass?: string;
}

/**
 * `LS_PROXY_URL` ortam değişkenini ayrıştırır.
 * İki biçimi de kabul eder:
 *  - `http://user:pass@host:port` (veya `http://host:port`)
 *  - `host:port:user:pass` (isp_proxies.env biçimi) ya da `host:port`
 */
function parseProxyConfig(raw: string): ProxyConfig {
  const trimmed = raw.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    const u = new URL(trimmed);
    const port = Number(u.port) || 80;
    if (!u.hostname || !Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error('LS_PROXY_URL geçersiz (host veya port okunamadı).');
    }
    return {
      host: u.hostname,
      port,
      ...(u.username ? { user: decodeURIComponent(u.username) } : {}),
      ...(u.password ? { pass: decodeURIComponent(u.password) } : {}),
    };
  }

  const parts = trimmed.split(':');
  if (parts.length >= 2) {
    const [host, portStr, user, ...passParts] = parts;
    const port = Number(portStr);
    if (host && Number.isInteger(port) && port >= 1 && port <= 65535) {
      return {
        host,
        port,
        ...(user ? { user } : {}),
        ...(passParts.length > 0 ? { pass: passParts.join(':') } : {}),
      };
    }
  }

  throw new Error('LS_PROXY_URL biçimi tanınamadı (http://user:pass@host:port veya host:port:user:pass bekleniyor).');
}

interface HttpResult {
  ok: boolean;
  status: number;
  text: string;
}

/**
 * HTTP CONNECT tüneli üzerinden hedef URL'ye istek gönderir.
 * Vercel (AWS) IP'leri lpw.betta.ru:8084 tarafından düşürüldüğü için canlıda `LS_PROXY_URL` ile kullanılır.
 */
function requestViaProxy(
  url: string,
  method: 'GET' | 'POST',
  headers: Record<string, string>,
  bodyText: string | undefined,
  proxy: ProxyConfig,
  timeoutMs: number
): Promise<HttpResult> {
  const target = new URL(url);
  const isHttps = target.protocol === 'https:';
  const targetHost = target.hostname;
  const targetPort = Number(target.port) || (isHttps ? 443 : 80);
  const targetAuthority = `${targetHost}:${targetPort}`;

  return new Promise<HttpResult>((resolve, reject) => {
    let settled = false;
    let tunnelSocket: import('node:net').Socket | null = null;
    let tlsSocket: tls.TLSSocket | null = null;
    let apiReq: http.ClientRequest | null = null;

    const cleanup = () => {
      tlsSocket?.destroy();
      tunnelSocket?.destroy();
    };

    const finish = (err: Error | null, res?: HttpResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      if (err) reject(err);
      else resolve(res!);
    };

    const connectHeaders: Record<string, string> = { Host: targetAuthority };
    if (proxy.user || proxy.pass) {
      connectHeaders['Proxy-Authorization'] =
        'Basic ' + Buffer.from(`${proxy.user ?? ''}:${proxy.pass ?? ''}`).toString('base64');
    }

    const proxyReq = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: targetAuthority,
      headers: connectHeaders,
    });

    const timer = setTimeout(() => {
      const err = new Error('Timeout');
      err.name = 'TimeoutError';
      proxyReq.destroy();
      apiReq?.destroy();
      tunnelSocket?.destroy();
      finish(err);
    }, timeoutMs);

    proxyReq.on('error', (err) => finish(err));

    proxyReq.on('connect', (connectRes, socket, head) => {
      tunnelSocket = socket;
      if (connectRes.statusCode !== 200) {
        socket.destroy();
        finish(new Error(`Proxy tüneli reddedildi [${connectRes.statusCode}]`));
        return;
      }
      if (head && head.length > 0) socket.unshift(head);

      const reqHeaders: Record<string, string> = {
        ...headers,
        Host: targetAuthority,
        Connection: 'close',
      };
      if (bodyText !== undefined) {
        reqHeaders['Content-Length'] = String(Buffer.byteLength(bodyText, 'utf8'));
      }

      const handleResponse = (res: http.IncomingMessage) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          finish(null, {
            ok: status >= 200 && status < 300,
            status,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', (err) => finish(err));
      };

      if (isHttps) {
        tlsSocket = tls.connect({ socket, servername: targetHost });
        tlsSocket.on('error', (err) => finish(err));
        const activeTls = tlsSocket;
        apiReq = https.request(
          {
            host: targetHost,
            port: targetPort,
            path: target.pathname + target.search,
            method,
            headers: reqHeaders,
            agent: false,
            createConnection: () => activeTls,
          },
          handleResponse
        );
      } else {
        apiReq = http.request(
          {
            host: targetHost,
            port: targetPort,
            path: target.pathname + target.search,
            method,
            headers: reqHeaders,
            agent: false,
            createConnection: () => socket,
          },
          handleResponse
        );
      }

      apiReq.on('error', (err) => finish(err));
      if (bodyText !== undefined) apiReq.write(bodyText, 'utf8');
      apiReq.end();
    });

    proxyReq.end();
  });
}

function getAuthHeader(): string {
  const credentials = `${DEFAULT_PARTNER_ID}:${DEFAULT_PASSWORD}`;
  const encoded = Buffer.from(credentials).toString('base64');
  return `Basic ${encoded}`;
}

export async function lsRequest<T = any>(
  path: string,
  method: 'GET' | 'POST' = 'POST',
  body?: any
): Promise<T> {
  const url = `${BASE_URL}${path}`;
  const headers: Record<string, string> = {
    Authorization: getAuthHeader(),
    'Content-Type': 'application/json',
  };

  const bodyText = body && method === 'POST' ? JSON.stringify(body) : undefined;
  const proxyRaw = process.env.LS_PROXY_URL?.trim();
  const proxy = proxyRaw ? parseProxyConfig(proxyRaw) : null;

  // Depo sunucusu Vercel'in AWS IP aralıklarından (iad1 ve fra1) gelen bağlantıları düşürüyor;
  // canlıda LS_PROXY_URL üzerinden sabit ISP IP ile tünellenir. Hata hangi yoldan gidildiğini söyler.
  const via = [process.env.VERCEL_REGION ? `sunucu bölgesi ${process.env.VERCEL_REGION}` : '', proxy ? 'proxy' : '']
    .filter(Boolean)
    .join(', ');
  const from = via ? `, ${via}` : '';

  let result: HttpResult;
  try {
    if (proxy) {
      result = await requestViaProxy(url, method, headers, bodyText, proxy, LS_TIMEOUT_MS);
    } else {
      const response = await fetch(url, {
        method,
        headers,
        cache: 'no-store',
        ...(bodyText !== undefined ? { body: bodyText } : {}),
        // Depo API'si yanıt vermezse istek sonsuza kadar asılı kalmasın
        signal: AbortSignal.timeout(LS_TIMEOUT_MS),
      });
      result = { ok: response.ok, status: response.status, text: await response.text() };
    }
  } catch (err: any) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new Error(
        `Depo API'sine ${LS_TIMEOUT_MS / 1000} sn içinde ulaşılamadı (${BASE_URL}${from}). Sunucu bu ortamdan gelen bağlantıyı engelliyor olabilir.`
      );
    }
    throw new Error(`Depo API'sine bağlanılamadı (${BASE_URL}${from}): ${err?.cause?.code || err?.message || err}`);
  }

  if (!result.ok) {
    let errorDetail = result.text;
    try {
      const errJson = JSON.parse(result.text);
      errorDetail = errJson.error_message || JSON.stringify(errJson);
    } catch {
      // Ham metin olduğu gibi kalır
    }
    throw new Error(`LS Fulfillment API Hatası [${result.status}]: ${errorDetail}`);
  }

  return JSON.parse(result.text) as T;
}

export async function getLSSettings(): Promise<LSSettingsResponse> {
  return lsRequest<LSSettingsResponse>('/settings', 'GET');
}

/**
 * Mail Forward Sipariş / Sevkiyat Görevi Oluşturur (POST /orders)
 */
export async function createLSOrders(
  orders: LSOrderItem[]
): Promise<{ success: boolean; error_code?: number; error_message?: string }> {
  return lsRequest('/orders', 'POST', { orders });
}

/**
 * Kayıtlı Siparişleri Listeler (POST /orders/list)
 */
export async function getLSOrdersList(
  pageSize = 50,
  pageToken?: string
): Promise<{ success: boolean; items?: LSOrderListItem[]; page_next_token?: string }> {
  const body: any = { page_size: pageSize };
  if (pageToken) body.page_token = pageToken;
  return lsRequest('/orders/list', 'POST', body);
}

/**
 * Siparişi İptal Eder (POST /orders/cancel)
 */
export async function cancelLSOrders(
  orderIds: string[]
): Promise<{ success: boolean; orders?: Array<{ order_id: string; state: string }> }> {
  return lsRequest('/orders/cancel', 'POST', { order_ids: orderIds });
}

/**
 * Depodaki Malların Fotoğraflarını Çeker (POST /goods/photos/list)
 */
export async function getLSGoodsPhotos(
  pageSize = 50,
  pageToken?: string
): Promise<{
  success: boolean;
  items?: Array<{
    photo_id: number;
    url: string;
    created_at?: string;
    descrip?: string;
    good_id?: string;
    order_id?: string;
  }>;
  page_next_token?: string;
}> {
  const body: any = { page_size: pageSize };
  if (pageToken) body.page_token = pageToken;
  return lsRequest('/goods/photos/list', 'POST', body);
}

/**
 * Depodaki Anlık Stokları Getirir (POST /goods/stock)
 */
export async function getLSStocks(
  pageSize = 50,
  pageToken?: string
): Promise<{ success: boolean; items?: LSStockItem[]; page_next_token?: string }> {
  const body: any = { page_size: pageSize };
  if (pageToken) body.page_token = pageToken;
  return lsRequest('/goods/stock', 'POST', body);
}
