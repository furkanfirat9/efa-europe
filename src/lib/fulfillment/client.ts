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

/** Toplam istek süresi (PDF'li POST /orders yanıtı proxy üzerinden 20 sn'yi aşabilir; route maxDuration=60). */
const LS_TIMEOUT_MS = 45000;
/** Proxy CONNECT tüneli kurulma süresi: yanıt gelmezse (istek LS'ye gitmeden) yedek proxy'ye geçilir. */
const PROXY_CONNECT_TIMEOUT_MS = 8000;

interface ProxyConfig {
  host: string;
  port: number;
  user?: string;
  pass?: string;
}

type ProxyStage = 'proxy-connect' | 'tls' | 'request' | 'response';

class ProxyTransportError extends Error {
  stage: ProxyStage;
  /** Yalnızca istek LS'ye hiç ulaşmadan (CONNECT aşamasında) oluşan hatalar güvenle yeniden denenebilir. */
  retryable: boolean;

  constructor(message: string, stage: ProxyStage, retryable: boolean, name = 'Error') {
    super(message);
    this.name = name;
    this.stage = stage;
    this.retryable = retryable;
  }
}

/**
 * `LS_PROXY_URL` ortam değişkenini ayrıştırır.
 * Birden fazla proxy virgül veya yeni satırla verilebilir (yedekleme için).
 * Her satır iki biçimi de kabul eder:
 *  - `http://user:pass@host:port` (veya `http://host:port`)
 *  - `host:port:user:pass` (isp_proxies.env biçimi) ya da `host:port`
 */
function parseProxyList(raw: string): ProxyConfig[] {
  const entries = raw
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return entries.map(parseProxyConfig);
}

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
    let stage: ProxyStage = 'proxy-connect';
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
      clearTimeout(connectTimer);
      clearTimeout(totalTimer);
      cleanup();
      if (err) reject(err);
      else resolve(res!);
    };

    const failWith = (rawErr: unknown) => {
      if (rawErr instanceof ProxyTransportError) {
        finish(rawErr);
        return;
      }
      const msg = (rawErr as any)?.cause?.code || (rawErr as any)?.code || (rawErr as any)?.message || String(rawErr);
      finish(new ProxyTransportError(msg, stage, stage === 'proxy-connect'));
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

    const connectTimer = setTimeout(() => {
      if (stage !== 'proxy-connect') return;
      proxyReq.destroy();
      finish(new ProxyTransportError('Proxy CONNECT zaman aşımı', 'proxy-connect', true, 'TimeoutError'));
    }, Math.min(PROXY_CONNECT_TIMEOUT_MS, timeoutMs));

    const totalTimer = setTimeout(() => {
      proxyReq.destroy();
      apiReq?.destroy();
      finish(new ProxyTransportError('Timeout', stage, stage === 'proxy-connect', 'TimeoutError'));
    }, timeoutMs);

    proxyReq.on('error', failWith);

    proxyReq.on('connect', (connectRes, socket, head) => {
      clearTimeout(connectTimer);
      tunnelSocket = socket;
      if (connectRes.statusCode !== 200) {
        socket.destroy();
        const reason = connectRes.statusMessage ? ` ${connectRes.statusMessage}` : '';
        finish(
          new ProxyTransportError(
            `Proxy tüneli reddedildi [${connectRes.statusCode}${reason}]`,
            'proxy-connect',
            true
          )
        );
        return;
      }
      if (head && head.length > 0) socket.unshift(head);

      stage = isHttps ? 'tls' : 'request';

      const reqHeaders: Record<string, string> = {
        ...headers,
        Host: targetAuthority,
        Connection: 'close',
      };
      if (bodyText !== undefined) {
        reqHeaders['Content-Length'] = String(Buffer.byteLength(bodyText, 'utf8'));
      }

      const handleResponse = (res: http.IncomingMessage) => {
        stage = 'response';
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
        res.on('error', failWith);
      };

      if (isHttps) {
        apiReq = https.request(
          {
            host: targetHost,
            port: targetPort,
            path: target.pathname + target.search,
            method,
            headers: reqHeaders,
            agent: false,
            createConnection: () => {
              tlsSocket = tls.connect({ socket, servername: targetHost });
              tlsSocket.once('secureConnect', () => {
                if (stage === 'tls') stage = 'request';
              });
              tlsSocket.on('error', failWith);
              return tlsSocket;
            },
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

      apiReq.on('error', failWith);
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
  const proxies = proxyRaw ? parseProxyList(proxyRaw) : [];

  // Depo sunucusu Vercel'in AWS IP aralıklarından (iad1 ve fra1) gelen bağlantıları düşürüyor;
  // canlıda LS_PROXY_URL üzerinden sabit ISP IP ile tünellenir. Hata hangi yoldan gidildiğini söyler.
  const via = [process.env.VERCEL_REGION ? `sunucu bölgesi ${process.env.VERCEL_REGION}` : '', proxies.length ? 'proxy' : '']
    .filter(Boolean)
    .join(', ');
  const from = via ? `, ${via}` : '';

  let result: HttpResult;
  try {
    if (proxies.length > 0) {
      // Yalnızca CONNECT aşamasında (istek LS'ye hiç gitmeden) reddedilirse veya zaman aşımına düşerse
      // yedek proxy (ya da tek proxy varsa 1 kez kısa bekleme sonrası tekrar) denenir.
      const attempts = proxies.length > 1 ? proxies : [proxies[0], proxies[0]];
      let lastErr: unknown;
      let okResult: HttpResult | null = null;
      for (let i = 0; i < attempts.length; i++) {
        try {
          okResult = await requestViaProxy(url, method, headers, bodyText, attempts[i], LS_TIMEOUT_MS);
          break;
        } catch (err) {
          lastErr = err;
          const canRetry = err instanceof ProxyTransportError && err.retryable && i < attempts.length - 1;
          if (!canRetry) throw err;
          if (proxies.length === 1) await new Promise((r) => setTimeout(r, 400));
        }
      }
      if (!okResult) throw lastErr;
      result = okResult;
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
    const stageNote = err instanceof ProxyTransportError ? `, aşama: ${err.stage}` : '';
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new Error(
        `Depo API'sine ${LS_TIMEOUT_MS / 1000} sn içinde ulaşılamadı (${BASE_URL}${from}${stageNote}). Sunucu bu ortamdan gelen bağlantıyı engelliyor olabilir.`
      );
    }
    throw new Error(
      `Depo API'sine bağlanılamadı (${BASE_URL}${from}${stageNote}): ${err?.cause?.code || err?.message || err}`
    );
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
