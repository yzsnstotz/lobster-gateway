import { createHmac, createHash } from 'crypto';

export interface SignRequest {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: Buffer | string;
}

export interface SignedHeaders {
  'X-Date': string;
  'X-Content-Sha256': string;
  'Authorization': string;
}

/**
 * RFC3986-style percent-encode; match Volc Python quote(safe="-_.~") and replace + with %20.
 * encodeURIComponent encodes ~ as %7E; Volc expects ~ unencoded per safe="-_.~".
 */
function percentEncode(str: string): string {
  return encodeURIComponent(str)
    .replace(/!/g, '%21')
    .replace(/'/g, '%27')
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\*/g, '%2A')
    .replace(/%7E/g, '~')
    .replace(/\+/g, '%20');
}

/**
 * Build canonical query string: sort by key, RFC3986 encode.
 * Exported so request URL can use the exact same string as signing.
 */
export function buildCanonicalQueryString(query: Record<string, string>): string {
  const sorted = Object.keys(query).sort();
  return sorted
    .map((key) => `${percentEncode(key)}=${percentEncode(query[key])}`)
    .join('&');
}

/**
 * Build canonical headers string
 */
function buildCanonicalHeaders(headers: Record<string, string>): string {
  const sorted = Object.keys(headers)
    .map((k) => k.toLowerCase())
    .sort();
  
  return sorted
    .map((k) => {
      const value = headers[Object.keys(headers).find((h) => h.toLowerCase() === k)!];
      const trimmed = (typeof value === 'string' ? value.trim() : String(value).trim()).replace(/\s+/g, ' ');
      return `${k}:${trimmed}`;
    })
    .join('\n') + '\n';
}

/**
 * Get signed headers list (lowercase, sorted)
 */
function getSignedHeaders(headers: Record<string, string>): string {
  return Object.keys(headers)
    .map((k) => k.toLowerCase())
    .sort()
    .join(';');
}

/**
 * Derive signing key: date -> region -> service -> "request"
 * Use explicit UTF-8 Buffer for secret to match Volc reference.
 */
function deriveSigningKey(
  secretKey: string,
  date: string,
  region: string,
  service: string
): Buffer {
  const key = Buffer.from(secretKey, 'utf8');
  const kDate = createHmac('sha256', key).update(date, 'utf8').digest();
  const kRegion = createHmac('sha256', kDate).update(region, 'utf8').digest();
  const kService = createHmac('sha256', kRegion).update(service, 'utf8').digest();
  const kSigning = createHmac('sha256', kService).update('request', 'utf8').digest();
  return kSigning;
}

export function signRequest(
  req: SignRequest,
  accessKey: string,
  secretKey: string,
  region: string,
  service: string
): SignedHeaders {
  const bodyBuffer = typeof req.body === 'string' ? Buffer.from(req.body, 'utf8') : req.body;
  const bodyHash = createHash('sha256').update(bodyBuffer).digest('hex');
  
  // X-Date: YYYYMMDDTHHMMSSZ
  const now = new Date();
  const dateStr = now.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const dateOnly = dateStr.split('T')[0];
  
  // Canonical query string: sorted + RFC3986 encoded
  const canonicalQueryString = buildCanonicalQueryString(req.query);
  
  // Headers for signing
  const signingHeaders: Record<string, string> = {
    'host': req.headers.host || '',
    'content-type': req.headers['content-type'] || 'application/json',
    'x-content-sha256': bodyHash,
    'x-date': dateStr,
  };
  
  const canonicalHeaders = buildCanonicalHeaders(signingHeaders);
  const signedHeaders = getSignedHeaders(signingHeaders);
  
  // Canonical request
  const canonicalRequest = [
    req.method.toUpperCase(),
    req.path,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    bodyHash,
  ].join('\n');
  
  // String to sign
  const credentialScope = `${dateOnly}/${region}/${service}/request`;
  const stringToSign = `HMAC-SHA256\n${dateStr}\n${credentialScope}\n${createHash('sha256').update(canonicalRequest).digest('hex')}`;
  
  // Derive signing key
  const signingKey = deriveSigningKey(secretKey, dateOnly, region, service);
  
  // Calculate signature (string to sign as UTF-8)
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');
  
  // Authorization header
  const authorization = `HMAC-SHA256 Credential=${accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  
  return {
    'X-Date': dateStr,
    'X-Content-Sha256': bodyHash,
    'Authorization': authorization,
  };
}
