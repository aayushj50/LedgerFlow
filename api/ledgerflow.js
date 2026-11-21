import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';

const GOOGLE_SHEETS_API = 'https://sheets.googleapis.com/v4';
const GOOGLE_DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DATABASE_MARKER_KEY = 'ledgerflow';
const DATABASE_MARKER_VALUE = 'database-v1';
const DEFAULT_DATABASE_NAME = 'LedgerFlow Database';
const SYSTEM_SHEETS = new Set(['ProfileSettings', 'Renames', '__DeletedProfiles', '__DeletedTransactions', '__TransactionTombstones']);

const GOOGLE_CLIENT_ID = '261151496388-ccojadon310gvm9q11vthdq1e10e919a.apps.googleusercontent.com';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const SESSION_COOKIE = '__Host-ledgerflow_session';
const SESSION_MAX_AGE = 60 * 60 * 24 * 365;
const ACCESS_TOKEN_SKEW_MS = 60_000;
const MOBILE_OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const MOBILE_SESSION_TTL_MS = SESSION_MAX_AGE * 1000;
const MOBILE_APP_SCHEME = 'com.ledgerflow.app';
// Mobile OAuth must always use one stable HTTPS callback registered in Google Cloud.
// Do not derive this from the incoming request because preview/custom deployment URLs
// would otherwise trigger Google's redirect_uri_mismatch protection.
const MOBILE_OAUTH_REDIRECT_URI = 'https://ledgerflow-pink.vercel.app';

function getClientSecret() {
  const secret = process.env.GOOGLE_CLIENT_SECRET || '';
  if (!secret) throw new Error('LedgerFlow is missing the GOOGLE_CLIENT_SECRET Vercel environment variable.');
  return secret;
}

function sessionKey() {
  return createHash('sha256').update(getClientSecret()).digest();
}

function encodeMobileState(payload) {
  const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = createHash('sha256').update(`${data}.${getClientSecret()}`).digest('base64url');
  return `${data}.${signature}`;
}

function decodeMobileState(value) {
  if (!value || typeof value !== 'string') return null;
  const [data, signature] = value.split('.');
  if (!data || !signature) return null;
  const expected = createHash('sha256').update(`${data}.${getClientSecret()}`).digest('base64url');
  if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (!payload?.returnUri || !payload?.expiresAt || Number(payload.expiresAt) < Date.now()) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

function encodeMobileSession(session) {
  return encryptSession({ ...session, mobileExpiresAt: Date.now() + MOBILE_SESSION_TTL_MS });
}

function decodeMobileSession(value) {
  const session = decryptSession(value);
  if (!session?.mobileExpiresAt || Number(session.mobileExpiresAt) < Date.now()) return null;
  return session;
}

function encryptSession(session) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sessionKey(), iv);
  const plaintext = Buffer.from(JSON.stringify(session), 'utf8');
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, ciphertext]).toString('base64url');
}

function decryptSession(value) {
  if (!value) return null;
  try {
    const raw = Buffer.from(value, 'base64url');
    if (raw.length < 29) return null;
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const decipher = createDecipheriv('aes-256-gcm', sessionKey(), iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const session = JSON.parse(plaintext.toString('utf8'));
    if (!session?.sub || !session?.refreshToken) return null;
    return session;
  } catch (_) {
    return null;
  }
}

function parseCookies(request) {
  const header = request.headers.get('cookie') || '';
  const cookies = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

function serializeSessionCookie(session, request, maxAge = SESSION_MAX_AGE) {
  const value = encryptSession(session);
  const url = new URL(request.url);
  const secure = url.protocol === 'https:' || url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  return `${SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

function clearSessionCookie(request) {
  const url = new URL(request.url);
  const secure = url.protocol === 'https:' || url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

function getOrigin(request) {
  return new URL(request.url).origin;
}

function isTrustedPopupRequest(request) {
  const requestedWith = request.headers.get('x-requested-with') || '';
  if (requestedWith.toLowerCase() !== 'xmlhttprequest') return false;
  const origin = request.headers.get('origin') || '';
  return origin === getOrigin(request);
}

async function exchangeAuthorizationCode(code, redirectUri) {
  const form = new URLSearchParams({
    code,
    client_id: GOOGLE_CLIENT_ID,
    client_secret: getClientSecret(),
    redirect_uri: redirectUri,
    grant_type: 'authorization_code'
  });
  const response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form.toString()
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (_) {}
  if (!response.ok || !data.access_token) {
    const error = new Error(data.error_description || data.error || `Google authorization failed (${response.status}).`);
    error.status = response.status;
    error.google = data;
    throw error;
  }
  return data;
}

async function refreshGoogleAccessToken(refreshToken) {
  const form = new URLSearchParams({
    refresh_token: refreshToken,
    client_id: GOOGLE_CLIENT_ID,
    client_secret: getClientSecret(),
    grant_type: 'refresh_token'
  });
  const response = await fetch(GOOGLE_TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form.toString()
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (_) {}
  if (!response.ok || !data.access_token) {
    const error = new Error(data.error_description || data.error || `Google token refresh failed (${response.status}).`);
    error.status = response.status;
    error.google = data;
    throw error;
  }
  return data;
}

async function getAuthenticatedSession(request) {
  const cookie = parseCookies(request)[SESSION_COOKIE];
  const bearer = request.headers.get('authorization') || '';
  const mobileToken = bearer.startsWith('Bearer ') ? bearer.slice('Bearer '.length).trim() : '';
  const session = decryptSession(cookie) || decodeMobileSession(mobileToken);
  if (!session) return null;

  if (session.expiresAt && Number(session.expiresAt) > Date.now() + ACCESS_TOKEN_SKEW_MS && session.accessToken) {
    session.changed = false;
    return session;
  }

  try {
    const refreshed = await refreshGoogleAccessToken(session.refreshToken);
    session.accessToken = refreshed.access_token;
    session.expiresAt = Date.now() + Math.max(30, Number(refreshed.expires_in || 3600) - 30) * 1000;
    session.changed = true;
    return session;
  } catch (error) {
    error.authSessionInvalid = true;
    throw error;
  }
}

function finish(response, request, session) {
  if (session?.changed) response.headers.set('Set-Cookie', serializeSessionCookie(session, request));
  return response;
}

function userFromSession(session) {
  return {
    sub: String(session.sub),
    email: String(session.email || ''),
    name: String(session.name || session.email || 'Google Account'),
    picture: String(session.picture || '')
  };
}


function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store'
    }
  });
}


function friendlyGoogleError(error) {
  const google = error?.google || {};
  const reasons = Array.isArray(google.errors) ? google.errors.map(item => item?.reason).filter(Boolean) : [];
  const combined = `${google.status || ''} ${google.message || ''} ${reasons.join(' ')}`.toLowerCase();

  if (combined.includes('service_disabled') || combined.includes('accessnotconfigured') || combined.includes('api has not been used')) {
    return 'Google Sheets or Google Drive API is not enabled for the Google Cloud project used by this LedgerFlow OAuth client. Enable both APIs in Google Cloud Console, then sign out and sign in to LedgerFlow again.';
  }
  if (combined.includes('insufficientpermissions') || combined.includes('insufficient permissions')) {
    return 'LedgerFlow does not currently have permission to use its Google Drive/Sheets file. Sign out of LedgerFlow, sign in again, and allow the requested Google access.';
  }
  return error?.message || 'LedgerFlow cloud request failed.';
}

async function googleRequest(url, { token, method = 'GET', body, headers = {} } = {}) {
  if (!token) throw new Error('Google authorization is required.');
  const requestHeaders = new Headers(headers);
  requestHeaders.set('Authorization', `Bearer ${token}`);
  requestHeaders.set('Accept', 'application/json');
  if (body !== undefined) requestHeaders.set('Content-Type', 'application/json');

  const response = await fetch(url, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (_) {
    throw new Error(`Google API returned invalid JSON (${response.status}).`);
  }
  if (!response.ok) {
    const message = data?.error?.message || `Google API request failed (${response.status}).`;
    const error = new Error(message);
    error.status = response.status;
    error.google = data?.error;
    throw error;
  }
  return data;
}

async function getUserInfo(token) {
  return googleRequest('https://openidconnect.googleapis.com/v1/userinfo', { token });
}

async function findDatabase(token) {
  const q = [
    `mimeType = 'application/vnd.google-apps.spreadsheet'`,
    `trashed = false`,
    `appProperties has { key='${DATABASE_MARKER_KEY}' and value='${DATABASE_MARKER_VALUE}' }`
  ].join(' and ');

  const url = `${GOOGLE_DRIVE_API}/files?${new URLSearchParams({
    q,
    spaces: 'drive',
    corpora: 'user',
    pageSize: '20',
    fields: 'files(id,name,webViewLink,modifiedTime,appProperties)'
  })}`;

  const result = await googleRequest(url, { token });
  return result.files?.[0] || null;
}

async function createDatabase(token, title = DEFAULT_DATABASE_NAME) {
  // Create the spreadsheet through Drive first. This makes the file immediately
  // discoverable with the narrow drive.file scope and makes initialization
  // idempotent even if a later Sheets formatting call fails.
  const created = await googleRequest(`${GOOGLE_DRIVE_API}/files?fields=id,name,webViewLink,appProperties`, {
    token,
    method: 'POST',
    body: {
      name: title.slice(0, 100),
      mimeType: 'application/vnd.google-apps.spreadsheet',
      appProperties: {
        [DATABASE_MARKER_KEY]: DATABASE_MARKER_VALUE,
        ledgerflowVersion: '1'
      }
    }
  });

  if (!created?.id) throw new Error('Google Drive did not return the new LedgerFlow spreadsheet ID.');

  const spreadsheetId = created.id;
  const spreadsheet = await getSpreadsheet(token, spreadsheetId);
  const firstSheet = spreadsheet.sheets?.[0]?.properties;
  const requests = [];

  if (firstSheet?.sheetId !== undefined) {
    requests.push({ updateSheetProperties: {
      properties: { sheetId: firstSheet.sheetId, title: 'ProfileSettings', index: 0 },
      fields: 'title,index'
    }});
  }

  const existingNames = new Set((spreadsheet.sheets || []).map(sheet => sheet.properties?.title));
  if (!existingNames.has('Renames')) {
    requests.push({ addSheet: { properties: { title: 'Renames', index: 1 } } });
  }
  if (!existingNames.has('Personal')) {
    requests.push({ addSheet: { properties: { title: 'Personal', index: 2 } } });
  }

  if (requests.length) {
    await googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`, {
      token,
      method: 'POST',
      body: { requests }
    });
  }

  await ensureSystemStructure(token, spreadsheetId, await getSpreadsheet(token, spreadsheetId));
  await ensureProfileHeader(token, spreadsheetId, 'Personal');

  await writeValues(token, spreadsheetId, 'ProfileSettings!A1:C1', [
    ['Profile', 'Key', 'Value']
  ]);
  await writeValues(token, spreadsheetId, 'Renames!A1:B1', [['Old', 'New']]);

  await formatDatabase(token, spreadsheetId, [
    { sheetName: 'ProfileSettings', headerColumns: 3, widths: [160, 160, 220] },
    { sheetName: 'Renames', headerColumns: 2, widths: [220, 220] },
    { sheetName: 'Personal', headerColumns: 8, widths: [260, 130, 110, 300, 130, 170, 140, 200] }
  ]);

  const fresh = await googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,spreadsheetUrl,properties.title,sheets.properties`, { token });
  return {
    id: fresh.spreadsheetId,
    name: fresh.properties?.title || created.name || title,
    url: fresh.spreadsheetUrl || created.webViewLink || `https://docs.google.com/spreadsheets/d/${fresh.spreadsheetId}/edit`,
    sheets: fresh.sheets || []
  };
}
async function ensureDatabase(token, title = DEFAULT_DATABASE_NAME) {
  const existing = await findDatabase(token);
  if (existing) {
    const spreadsheet = await getSpreadsheet(token, existing.id);
    await ensureSystemStructure(token, existing.id, spreadsheet);
    return {
      id: existing.id,
      name: existing.name || spreadsheet.properties?.title || title,
      url: existing.webViewLink || spreadsheet.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${existing.id}/edit`,
      sheets: spreadsheet.sheets || []
    };
  }
  return createDatabase(token, title);
}

async function getSpreadsheet(token, spreadsheetId) {
  return googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=spreadsheetId,spreadsheetUrl,properties.title,properties.locale,properties.timeZone,sheets.properties`, { token });
}

async function getDatabaseById(token, spreadsheetId, fallbackName = DEFAULT_DATABASE_NAME) {
  if (!spreadsheetId) return null;
  const spreadsheet = await getSpreadsheet(token, spreadsheetId);
  return {
    id: spreadsheet.spreadsheetId || spreadsheetId,
    name: spreadsheet.properties?.title || fallbackName,
    url: spreadsheet.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheet.spreadsheetId || spreadsheetId}/edit`,
    sheets: spreadsheet.sheets || []
  };
}

async function ensureSystemStructure(token, spreadsheetId, spreadsheet) {
  const sheets = spreadsheet.sheets || [];
  const names = new Set(sheets.map(s => s.properties?.title));
  const requests = [];

  const defaultSheet = sheets.find(sheet => sheet.properties?.title === 'Sheet1');
  if (!names.has('ProfileSettings') && defaultSheet?.properties?.sheetId !== undefined) {
    requests.push({ updateSheetProperties: {
      properties: { sheetId: defaultSheet.properties.sheetId, title: 'ProfileSettings', index: 0 },
      fields: 'title,index'
    }});
    names.delete('Sheet1');
    names.add('ProfileSettings');
  } else if (!names.has('ProfileSettings')) {
    requests.push({ addSheet: { properties: { title: 'ProfileSettings', index: 0 } } });
    names.add('ProfileSettings');
  }

  if (!names.has('Renames')) {
    requests.push({ addSheet: { properties: { title: 'Renames', index: 1 } } });
    names.add('Renames');
  }

  const hasProfile = [...names].some(name => name && !SYSTEM_SHEETS.has(name) && !String(name).startsWith('__'));
  if (!hasProfile) requests.push({ addSheet: { properties: { title: 'Personal', index: 2 } } });

  if (requests.length) {
    await googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`, { token, method: 'POST', body: { requests } });
  }

  const profileSettings = await readValues(token, spreadsheetId, 'ProfileSettings!A1:C');
  if (!profileSettings.length) await writeValues(token, spreadsheetId, 'ProfileSettings!A1:C1', [['Profile', 'Key', 'Value']]);
  const renames = await readValues(token, spreadsheetId, 'Renames!A1:B');
  if (!renames.length) await writeValues(token, spreadsheetId, 'Renames!A1:B1', [['Old', 'New']]);
}

async function readValues(token, spreadsheetId, range) {
  const url = `${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}`;
  const result = await googleRequest(url, { token });
  return result.values || [];
}

async function readValuesBatch(token, spreadsheetId, ranges) {
  const params = new URLSearchParams({
    majorDimension: 'ROWS',
    valueRenderOption: 'UNFORMATTED_VALUE'
  });
  for (const range of ranges) params.append('ranges', range);
  const url = `${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values:batchGet?${params.toString()}`;
  const result = await googleRequest(url, { token });
  return Array.isArray(result.valueRanges) ? result.valueRanges.map(item => item.values || []) : [];
}

async function writeValues(token, spreadsheetId, range, values) {
  const url = `${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`;
  return googleRequest(url, { token, method: 'PUT', body: { range, majorDimension: 'ROWS', values } });
}

async function clearValues(token, spreadsheetId, range) {
  return googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}:clear`, { token, method: 'POST', body: {} });
}

async function formatDatabase(token, spreadsheetId, sheets) {
  const spreadsheet = await getSpreadsheet(token, spreadsheetId);
  const requests = [];
  for (const item of sheets) {
    const sheet = spreadsheet.sheets?.find(s => s.properties?.title === item.sheetName);
    if (!sheet) continue;
    const sheetId = sheet.properties.sheetId;
    requests.push({ repeatCell: {
      range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: item.headerColumns },
      cell: { userEnteredFormat: {
        backgroundColor: { red: 0.05, green: 0.59, blue: 0.41 },
        textFormat: { foregroundColor: { red: 1, green: 1, blue: 1 }, bold: true },
        horizontalAlignment: 'CENTER',
        verticalAlignment: 'MIDDLE'
      }},
      fields: 'userEnteredFormat(backgroundColor,textFormat,horizontalAlignment,verticalAlignment)'
    }});
    requests.push({ updateSheetProperties: {
      properties: { sheetId, gridProperties: { frozenRowCount: 1 } },
      fields: 'gridProperties.frozenRowCount'
    }});
    item.widths.forEach((width, index) => {
      requests.push({ updateDimensionProperties: {
        range: { sheetId, dimension: 'COLUMNS', startIndex: index, endIndex: index + 1 },
        properties: { pixelSize: width },
        fields: 'pixelSize'
      }});
    });
  }
  if (requests.length) {
    await googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`, { token, method: 'POST', body: { requests } });
  }
}

async function listProfiles(token, database) {
  const spreadsheet = await getSpreadsheet(
    token,
    database.id
  );

  const sheets =
    spreadsheet.sheets || [];

  const profileSheets =
    sheets
      .map(sheet => sheet.properties)
      .filter(
        properties =>
          properties?.title &&
          !SYSTEM_SHEETS.has(
            properties.title
          ) &&
          !properties.title.startsWith('__')
      );

  const rows =
    await readValues(
      token,
      database.id,
      'ProfileSettings!A1:C'
    );

  const metadata =
    new Map();

  for (const row of rows.slice(1)) {
    const tab =
      String(row[0] || '');

    const key =
      String(row[1] || '');

    const value =
      row[2] ?? '';

    if (!tab || !key) {
      continue;
    }

    if (!metadata.has(tab)) {
      metadata.set(
        tab,
        {}
      );
    }

    metadata
      .get(tab)[key] =
      value;
  }

  const profiles =
    profileSheets
      .map(properties => {
        const tab =
          properties.title;

        const meta =
          metadata.get(tab) ||
          {};

        return {
          id:
            String(
              meta.profileId ||
              ''
            ),

          name:
            String(
              meta.profileName ||
              tab
            ),

          color:
            Number(
              meta.profileColor ?? 0
            ),

          archived:
            String(
              meta.archived ?? 'false'
            )
              .trim()
              .toLowerCase() ===
              'true',

          archivedAt:
            meta.archivedAt
              ? Number(
                  meta.archivedAt
                )
              : null,

          updatedAt:
            Number(
              meta.updatedAt ||
              0
            ),

          tab,

          sheetId:
            String(
              properties.sheetId
            ),

          url:
            `${database.url}#gid=${properties.sheetId}`
        };
      })
      .filter(
        profile =>
          profile.id
      );

  return {
    ...database,
    profiles
  };
}

function normalizeTabName(name) {
  const cleaned = String(name || 'Personal')
    .replace(/[\n\r\t]/g, ' ')
    .replace(/[\[\]*?/\\:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return cleaned || 'Personal';
}

async function getProfileIdMappings(
  token,
  database
) {
  const rows =
    await readValues(
      token,
      database.id,
      'ProfileSettings!A1:C'
    );

  const byProfileId =
    new Map();

  const byTabName =
    new Map();

  for (
    const row of rows.slice(1)
  ) {
    const tabName =
      String(row[0] || '');

    const key =
      String(row[1] || '');

    const value =
      String(row[2] || '');

    if (
      !tabName ||
      key !== 'profileId' ||
      !value
    ) {
      continue;
    }

    byProfileId.set(
      value,
      tabName
    );

    byTabName.set(
      tabName,
      value
    );
  }

  return {
    rows,
    byProfileId,
    byTabName
  };
}

async function saveProfileIdMapping(
  token,
  database,
  tabName,
  profileId
) {
  if (!profileId) {
    return;
  }

  const range =
    'ProfileSettings!A1:C';

  const rows =
    await readValues(
      token,
      database.id,
      range
    );

  const kept =
    rows.length
      ? [rows[0]]
      : [
          [
            'Profile',
            'Key',
            'Value'
          ]
        ];

  /*
   * Keep all existing settings except an older profileId
   * mapping belonging to this tab or this profile.
   */
  for (
    const row of rows.slice(1)
  ) {
    const rowTab =
      String(row[0] || '');

    const rowKey =
      String(row[1] || '');

    const rowValue =
      String(row[2] || '');

    if (
      rowKey === 'profileId' &&
      (
        rowTab === tabName ||
        rowValue === String(profileId)
      )
    ) {
      continue;
    }

    kept.push(row);
  }

  kept.push([
    tabName,
    'profileId',
    String(profileId)
  ]);

  await clearValues(
    token,
    database.id,
    range
  );

  await writeValues(
    token,
    database.id,
    range,
    kept
  );
}

function getUniqueTabName(
  requestedName,
  spreadsheet
) {
  const baseName =
    normalizeTabName(
      requestedName
    );

  const existingNames =
    new Set(
      (spreadsheet.sheets || [])
        .map(
          sheet =>
            String(
              sheet.properties?.title ||
              ''
            ).toLowerCase()
        )
    );

  if (
    !existingNames.has(
      baseName.toLowerCase()
    )
  ) {
    return baseName;
  }

  let number = 2;

  while (true) {
    const suffix =
      ` (${number})`;

    const maxBaseLength =
      Math.max(
        1,
        100 - suffix.length
      );

    const candidate =
      baseName
        .slice(
          0,
          maxBaseLength
        ) +
      suffix;

    if (
      !existingNames.has(
        candidate.toLowerCase()
      )
    ) {
      return candidate;
    }

    number += 1;
  }
}

async function ensureProfileTab(
  token,
  database,
  requestedName,
  profileId = '',
  existingTab = ''
) {
  const spreadsheet =
    await getSpreadsheet(
      token,
      database.id
    );

  const sheets =
    spreadsheet.sheets || [];

  const mappings =
    await getProfileIdMappings(
      token,
      database
    );

  const requestedProfileId =
    String(profileId || '');
  if (requestedProfileId) {
    const deleted = await cleanupRecovery(token,database);
    if (deleted.some(e=>e.profileId===requestedProfileId)) throw new Error('This profile is in Recently Deleted. Restore it before syncing.');
  }

  /*
   * 1. A permanent profile ID already owns a tab.
   *
   * This is the most important check. Once a profile has been linked,
   * its tab remains its own even if the visible profile name changes.
   */
  if (requestedProfileId) {
    const mappedTab =
      mappings.byProfileId.get(
        requestedProfileId
      );

    if (mappedTab) {
      const mappedSheet =
        sheets.find(
          sheet =>
            sheet.properties?.title ===
            mappedTab
        );

      if (mappedSheet) {
        await ensureProfileHeader(
          token,
          database.id,
          mappedTab
        );

        return {
          tabName:
            mappedTab,

          sheetId:
            String(
              mappedSheet.properties.sheetId
            ),

          url:
            `${database.url}#gid=${mappedSheet.properties.sheetId}`,

          name:
            mappedTab
        };
      }
    }
  }

  /*
   * 2. Existing local cloud link.
   *
   * This migrates profiles created before permanent IDs were added.
   * The current profile claims its existing tab before any name-based
   * lookup is performed.
   */
  const normalizedExistingTab =
    String(existingTab || '')
      .trim();

  if (
    requestedProfileId &&
    normalizedExistingTab
  ) {
    const existingSheet =
      sheets.find(
        sheet =>
          sheet.properties?.title ===
          normalizedExistingTab
      );

    if (existingSheet) {
      const existingOwner =
        mappings.byTabName.get(
          normalizedExistingTab
        );

      if (
        !existingOwner ||
        existingOwner ===
          requestedProfileId
      ) {
        await ensureProfileHeader(
          token,
          database.id,
          normalizedExistingTab
        );

        await saveProfileIdMapping(
          token,
          database,
          normalizedExistingTab,
          requestedProfileId
        );

        return {
          tabName:
            normalizedExistingTab,

          sheetId:
            String(
              existingSheet.properties.sheetId
            ),

          url:
            `${database.url}#gid=${existingSheet.properties.sheetId}`,

          name:
            normalizedExistingTab
        };
      }
    }
  }

  const safeName =
    normalizeTabName(
      requestedName
    );

  /*
   * 3. A tab with the requested name already exists.
   *
   * It can only be reused when it belongs to this same profile ID or
   * when it is an old unclaimed tab being migrated.
   */
  const sameNameSheet =
    sheets.find(
      sheet =>
        sheet.properties?.title
          ?.toLowerCase() ===
        safeName.toLowerCase()
    );

  if (sameNameSheet) {
    const actualTabName =
      sameNameSheet.properties.title;

    const currentOwner =
      mappings.byTabName.get(
        actualTabName
      );

    if (
      !currentOwner ||
      currentOwner ===
        requestedProfileId
    ) {
      await ensureProfileHeader(
        token,
        database.id,
        actualTabName
      );

      if (requestedProfileId) {
        await saveProfileIdMapping(
          token,
          database,
          actualTabName,
          requestedProfileId
        );
      }

      return {
        tabName:
          actualTabName,

        sheetId:
          String(
            sameNameSheet.properties.sheetId
          ),

        url:
          `${database.url}#gid=${sameNameSheet.properties.sheetId}`,

        name:
          actualTabName
      };
    }
  }

  /*
   * 4. Create a completely separate tab.
   *
   * If another profile owns the requested name, a unique tab name such
   * as "Personal (2)" is generated automatically instead of allowing
   * two profiles to share data.
   */
  const uniqueTabName =
    getUniqueTabName(
      safeName,
      spreadsheet
    );

  const result =
    await googleRequest(
      `${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(database.id)}:batchUpdate`,
      {
        token,
        method: 'POST',
        body: {
          requests: [
            {
              addSheet: {
                properties: {
                  title:
                    uniqueTabName
                }
              }
            }
          ]
        }
      }
    );

  const properties =
    result.replies?.[0]
      ?.addSheet
      ?.properties;

  if (!properties?.title) {
    throw new Error(
      'Google Sheets did not return the new profile tab.'
    );
  }

  await ensureProfileHeader(
    token,
    database.id,
    properties.title
  );

  if (requestedProfileId) {
    await saveProfileIdMapping(
      token,
      database,
      properties.title,
      requestedProfileId
    );
  }

  return {
    tabName:
      properties.title,

    sheetId:
      String(
        properties.sheetId
      ),

    url:
      `${database.url}#gid=${properties.sheetId}`,

    name:
      properties.title
  };
}
async function ensureProfileHeader(token, spreadsheetId, tabName) {
  const values = await readValues(token, spreadsheetId, `${quoteSheet(tabName)}!A1:K1`);
  const expectedHeader = 'ID|Date|Type|Description|Amount|Timestamp|Category|Tags|Note|Attachment|Record JSON';
  if (!values.length || values[0].join('|') !== expectedHeader) {
    await writeValues(token, spreadsheetId, `${quoteSheet(tabName)}!A1:K1`, [['ID', 'Date', 'Type', 'Description', 'Amount', 'Timestamp', 'Category', 'Tags', 'Note', 'Attachment', 'Record JSON']]);
  }
}

function quoteSheet(name) {
  return `'${String(name).replace(/'/g, "''")}'`;
}

function normalizeTransactionRow(row) {
  let fullRecord = {};
  try { const parsed = JSON.parse(String(row[10] || '{}')); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) fullRecord = parsed; } catch (_) {}
  return {
    ...fullRecord,
    id: String(row[0] ?? ''),
    date: String(row[1] ?? ''),
    type: String(row[2] ?? ''),
    description: String(row[3] ?? ''),
    amount: Number(row[4] ?? 0),
    timestamp: Number(row[5] ?? 0),
    category: String(row[6] ?? ''),
    tags: String(row[7] ?? ''),
    note: String(row[8] ?? ''),
    attachment: (() => { try { const a = JSON.parse(String(row[9] || 'null')); return a && typeof a === 'object' ? {id:String(a.id||''),name:String(a.name||''),mimeType:String(a.mimeType||'')} : null; } catch (_) { return null; } })()
  };
}

async function resolveReadableProfileTab(
  token,
  database,
  requestedTab,
  profileId = '',
  profileName = ''
) {
  const requested = normalizeTabName(requestedTab);
  const spreadsheet = await getSpreadsheet(token, database.id);
  const sheets = Array.isArray(spreadsheet.sheets) ? spreadsheet.sheets : [];
  const sheetNames = new Set(
    sheets
      .map(sheet => String(sheet.properties?.title || ''))
      .filter(Boolean)
  );

  if (sheetNames.has(requested)) {
    const sheet = sheets.find(item => item.properties?.title === requested);
    return {
      tabName: requested,
      gid: sheet?.properties?.sheetId ?? null
    };
  }

  /*
   * A local cache can retain a tab name that was renamed or deleted on
   * another device. Resolve the profile ID against the canonical cloud
   * mapping before attempting a values API read; otherwise Sheets returns
   * HTTP 400 ("Unable to parse range") for the missing tab.
   */
  const mappings = await getProfileIdMappings(token, database);
  const candidates = [];

  const mappedTab = profileId
    ? mappings.byProfileId.get(String(profileId))
    : '';
  if (mappedTab) candidates.push(mappedTab);

  if (profileName) {
    for (const row of mappings.rows.slice(1)) {
      const rowTab = String(row[0] || '');
      const key = String(row[1] || '');
      const value = String(row[2] ?? '');
      if (key === 'profileName' && value.trim() === String(profileName).trim()) {
        candidates.push(rowTab);
      }
    }
  }

  for (const candidate of candidates) {
    if (!sheetNames.has(candidate)) continue;
    const sheet = sheets.find(item => item.properties?.title === candidate);
    return {
      tabName: candidate,
      gid: sheet?.properties?.sheetId ?? null
    };
  }

  throw new Error(
    `Google Sheets tab "${requested}" was not found. ` +
    `No existing tab could be matched to profile "${String(profileName || profileId || 'unknown')}". ` +
    'No cloud data was changed. Refresh the profile list and retry synchronization.'
  );
}

async function readProfile(
  token,
  database,
  tabName,
  profileId = '',
  profileName = ''
) {
  const resolvedTab =
    await resolveReadableProfileTab(
      token,
      database,
      tabName,
      profileId,
      profileName
    );
  const safeTab = resolvedTab.tabName;

  const [
    transactionRows,
    settingsRows
  ] =
    await readValuesBatch(
      token,
      database.id,
      [
        `${quoteSheet(safeTab)}!A:K`,
        'ProfileSettings!A1:C'
      ]
    );

  const transactions =
    transactionRows
      .slice(1)
      .filter(
        row =>
          row.some(
            value =>
              String(
                value ?? ''
              ).trim() !== ''
          )
      )
      .map(
        normalizeTransactionRow
      );

  const settings =
    {};

  const allowedKeys =
    new Set([
      'reconcileDate',
      'reconcileEnabled',
      'profileId',
      'profileName',
      'profileColor',
      'profileOrder',
      'isMainProfile',
      'archived',
      'archivedAt',
      'updatedAt',
      'importHistory',
      'categoryLearning',
      'ledgerFlowSettings',
      'schemaVersion'
    ]);

  for (
    const row of settingsRows.slice(1)
  ) {
    if (
      String(row[0] || '') !==
      safeTab
    ) {
      continue;
    }

    const key =
      String(row[1] || '');

    if (
      !allowedKeys.has(key)
    ) {
      continue;
    }

    const rawValue = row[2] ?? '';
    if (key === 'importHistory' || key === 'categoryLearning' || key === 'ledgerFlowSettings') {
      try {
        settings[key] = rawValue === '' ? (key === 'importHistory' ? [] : {}) : JSON.parse(String(rawValue));
      } catch (_) {
        settings[key] = key === 'importHistory' ? [] : {};
      }
    } else {
      settings[key] = rawValue;
    }
  }

  return {
    transactions,
    settings,
    tabName: safeTab,
    gid: resolvedTab.gid
  };
}

async function upsertProfileSettings(
  token,
  database,
  tabName,
  settings
) {
  const range =
    'ProfileSettings!A1:C';

  const rows =
    await readValues(
      token,
      database.id,
      range
    );

  const incoming =
    settings &&
    typeof settings ===
      'object'
      ? settings
      : {};

  const kept =
    rows.length
      ? [rows[0]]
      : [
          [
            'Profile',
            'Key',
            'Value'
          ]
        ];

  for (
    const row of rows.slice(1)
  ) {
    const profile =
      String(row[0] || '');

    if (
      profile === tabName
    ) {
      continue;
    }

    kept.push([
      row[0] || '',
      row[1] || '',
      row[2] ?? ''
    ]);
  }

  const profileId =
    String(
      incoming.profileId ||
      ''
    );

  const profileName =
    String(
      incoming.profileName ||
      tabName
    );

  const profileColor =
    String(
      incoming.profileColor ??
      0
    );

  const archived =
    incoming.archived === true ||
    String(
      incoming.archived
    ).trim().toLowerCase() ===
      'true'
      ? 'true'
      : 'false';

  const archivedAt =
    incoming.archivedAt
      ? String(
          Number(
            incoming.archivedAt
          )
        )
      : '';

  const updatedAt =
    String(
      Number(
        incoming.updatedAt ||
        Date.now()
      )
    );

  const reconcileDate =
    incoming.reconcileDate !==
      undefined
      ? String(
          incoming.reconcileDate ??
          ''
        )
      : '';

  const reconcileEnabled =
    incoming.reconcileEnabled ===
      true ||
    String(
      incoming.reconcileEnabled
    )
      .trim()
      .toLowerCase() ===
      'true'
      ? 'true'
      : 'false';

  const values = [
    [
      'profileId',
      profileId
    ],
    [
      'profileName',
      profileName
    ],
    [
      'profileColor',
      profileColor
    ],
    [
      'profileOrder',
      String(Number.isFinite(Number(incoming.profileOrder)) ? Math.max(0, Math.floor(Number(incoming.profileOrder))) : 0)
    ],
    [
      'isMainProfile',
      incoming.isMainProfile === true || String(incoming.isMainProfile).trim().toLowerCase() === 'true' ? 'true' : 'false'
    ],
    [
      'archived',
      archived
    ],
    [
      'archivedAt',
      archivedAt
    ],
    [
      'updatedAt',
      updatedAt
    ],
    [
      'reconcileDate',
      reconcileDate
    ],
    [
      'reconcileEnabled',
      reconcileEnabled
    ],
    [
      'importHistory',
      JSON.stringify(Array.isArray(incoming.importHistory) ? incoming.importHistory : [])
    ],
    [
      'categoryLearning',
      JSON.stringify(incoming.categoryLearning && typeof incoming.categoryLearning === 'object' ? incoming.categoryLearning : {})
    ],
    [
      'ledgerFlowSettings',
      JSON.stringify(incoming.ledgerFlowSettings && typeof incoming.ledgerFlowSettings === 'object' ? incoming.ledgerFlowSettings : {})
    ],
    [
      'schemaVersion',
      String(incoming.schemaVersion ?? 1)
    ]
  ];

  for (
    const [
      key,
      value
    ] of values
  ) {
    kept.push([
      tabName,
      key,
      value
    ]);
  }

  await clearValues(
    token,
    database.id,
    range
  );

  await writeValues(
    token,
    database.id,
    range,
    kept
  );
}

// ============================================================
// MIGRATION FRAMEWORK (Feature 11)
// ============================================================

async function migrateProfileSchema(
  token,
  database,
  tabName,
  fromVersion,
  toVersion
) {
  // Placeholder for future migrations
  // Each version increment should have a corresponding migration step
  // Returns true if migration was performed
  return false;
}

async function ensureSchemaVersion(
  token,
  database,
  tabName
) {
  const rows = await readValues(token, database.id, 'ProfileSettings!A1:C');
  for (const row of rows.slice(1)) {
    if (String(row[0] || '') === tabName && String(row[1] || '') === 'schemaVersion') {
      const version = parseInt(String(row[2] || '1'), 10);
      if (version < 1) {
        // Run migrations from version to current (1)
        await migrateProfileSchema(token, database, tabName, version, 1);
      }
      return version;
    }
  }
  // No schemaVersion found, set to 1
  await upsertProfileSettings(token, database, tabName, {
    ...{},
    schemaVersion: 1
  });
  return 1;
}

async function writeProfile(
  token,
  database,
  tabName,
  data,
  profileId = '',
  options = {}
) {
  const resolvedTab =
    normalizeTabName(
      tabName
    );

  /*
   * The client provisions the profile tab before writing.
   *
   * Do not run ensureProfileTab() again here because doing so creates
   * duplicate Google Sheets reads and provisioning requests.
   */
  const spreadsheet =
    await getSpreadsheet(
      token,
      database.id
    );

  const resolvedSheet =
    (
      spreadsheet.sheets ||
      []
    ).find(
      sheet =>
        sheet.properties?.title ===
        resolvedTab
    );

  if (
    !resolvedSheet?.properties
  ) {
    throw new Error(
      `Profile tab "${resolvedTab}" does not exist. Provision it before writing.`
    );
  }

  await ensureProfileHeader(
    token,
    database.id,
    resolvedTab
  );

  // ============================================================
  // CONFLICT DETECTION (Feature 11)
  // Read existing cloud transactions and compare with incoming
  // for critical fields: Amount, Type, Date
  // ============================================================
  const { lastKnownTimestamps = {}, detectConflicts = false } = options;
  let conflicts = [];

  if (detectConflicts && Array.isArray(data?.transactions) && data.transactions.length > 0) {
    try {
      const cloudData = await readProfile(token, database, resolvedTab, profileId, '');
      const cloudTxMap = new Map();
      for (const tx of cloudData.transactions || []) {
        cloudTxMap.set(tx.id, tx);
      }

      for (const localTx of data.transactions) {
        if (!localTx.id) continue;
        const cloudTx = cloudTxMap.get(localTx.id);
        const lastKnownTs = lastKnownTimestamps[localTx.id] || 0;

        // Only check for conflicts if cloud has newer data than what client knew about
        if (cloudTx && cloudTx.timestamp > lastKnownTs) {
          const criticalFields = ['amount', 'type', 'date'];
          const hasConflict = criticalFields.some(field => {
            const localVal = localTx[field];
            const cloudVal = cloudTx[field];
            return localVal !== cloudVal;
          });

          if (hasConflict) {
            conflicts.push({
              id: localTx.id,
              local: { amount: localTx.amount, type: localTx.type, date: localTx.date, description: localTx.description, timestamp: localTx.timestamp },
              cloud: { amount: cloudTx.amount, type: cloudTx.type, date: cloudTx.date, description: cloudTx.description, timestamp: cloudTx.timestamp },
              criticalFields: criticalFields.filter(f => localTx[f] !== cloudTx[f])
            });
          }
        }
      }
    } catch (err) {
      // Fail closed: never overwrite cloud records when conflict detection cannot read them.
      throw new Error('Sync paused: could not verify cloud changes. Your local edits are preserved; retry when the connection is stable.');
    }
  }

  if (conflicts.length > 0) {
    // Return conflicts instead of writing - client will resolve
    return {
      status: 'conflict',
      conflicts,
      tabName: resolvedTab,
      sheetId: String(resolvedSheet.properties.sheetId),
      url: `${database.url}#gid=${resolvedSheet.properties.sheetId}`
    };
  }

  const deletedIds=new Set((await transactionTombstones(token,database))
    .filter(e=>e.profileId===String(profileId||'')).map(e=>e.id));
  data={...data,transactions:(Array.isArray(data?.transactions)?data.transactions:[])
    .filter(tx=>tx?.id&&!deletedIds.has(String(tx.id)))};
  const rows = [
    [
      'ID',
      'Date',
      'Type',
      'Description',
      'Amount',
      'Timestamp',
      'Category',
      'Tags',
      'Note',
      'Attachment',
      'Record JSON'
    ]
  ];

  for (
    const tx of Array.isArray(
      data?.transactions
    )
      ? data.transactions
      : []
  ) {
    if (
      !tx ||
      !tx.id
    ) {
      continue;
    }

    rows.push([
      String(
        tx.id
      ),

      String(
        tx.date ||
        ''
      ),

      String(
        tx.type ||
        ''
      ),

      String(
        tx.description ||
        ''
      ),

      Number(
        tx.amount ||
        0
      ),

      Number(
        tx.timestamp ||
        Date.now()
      ),

      String(
        tx.category ||
        ''
      ),

      String(
        tx.tags ||
        ''
      ),
      String(tx.note || ''),
      tx.attachment?.id ? JSON.stringify({id:String(tx.attachment.id),name:String(tx.attachment.name||''),mimeType:String(tx.attachment.mimeType||'')}) : '',
      JSON.stringify(tx)
    ]);
  }

  await clearValues(
    token,
    database.id,
    `${quoteSheet(resolvedTab)}!A:K`
  );

  await writeValues(
    token,
    database.id,
    `${quoteSheet(resolvedTab)}!A1:K${rows.length}`,
    rows
  );

  await upsertProfileSettings(
    token,
    database,
    resolvedTab,
    {
      ...(
        data?.settings ||
        {}
      ),

      profileId
    }
  );

  return {
    status:
      'success',

    tabName:
      resolvedTab,

    sheetId:
      String(
        resolvedSheet.properties.sheetId
      ),

    url:
      `${database.url}#gid=${resolvedSheet.properties.sheetId}`
  };
}

async function renameProfile(
  token,
  database,
  oldTab,
  newName,
  profileId = ''
) {
  const spreadsheet =
    await getSpreadsheet(
      token,
      database.id
    );

  const source =
    spreadsheet.sheets?.find(
      sheet =>
        sheet.properties?.title ===
        oldTab
    );

  if (!source) {
    throw new Error(
      `No such profile tab: ${oldTab}`
    );
  }

  const safeName =
    normalizeTabName(
      newName
    );

  const conflict =
    spreadsheet.sheets?.find(
      sheet =>
        sheet.properties?.title ===
          safeName &&
        sheet.properties?.sheetId !==
          source.properties.sheetId
    );

  if (conflict) {
    throw new Error(
      `A profile named "${safeName}" already exists.`
    );
  }

  await googleRequest(
    `${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(database.id)}:batchUpdate`,
    {
      token,

      method:
        'POST',

      body: {
        requests: [
          {
            updateSheetProperties: {
              properties: {
                sheetId:
                  source.properties
                    .sheetId,

                title:
                  safeName
              },

              fields:
                'title'
            }
          }
        ]
      }
    }
  );

  const rows =
    await readValues(
      token,
      database.id,
      'ProfileSettings!A1:C'
    );

  const rewritten =
    rows.length
      ? [rows[0]]
      : [
          [
            'Profile',
            'Key',
            'Value'
          ]
        ];

  let hasProfileId =
    false;

  let hasProfileName =
    false;

  for (
    const row of rows.slice(1)
  ) {
    const rowTab =
      String(row[0] || '');

    const key =
      String(row[1] || '');

    const value =
      row[2] ?? '';

    const nextTab =
      rowTab === oldTab
        ? safeName
        : rowTab;

    if (
      nextTab === safeName &&
      key === 'profileId' &&
      String(value) ===
        String(profileId)
    ) {
      hasProfileId =
        true;
    }

    if (
      nextTab === safeName &&
      key === 'profileName'
    ) {
      hasProfileName =
        true;

      rewritten.push([
        nextTab,
        key,
        safeName
      ]);

      continue;
    }

    rewritten.push([
      nextTab,
      key,
      value
    ]);
  }

  if (
    profileId &&
    !hasProfileId
  ) {
    rewritten.push([
      safeName,
      'profileId',
      String(profileId)
    ]);
  }

  if (!hasProfileName) {
    rewritten.push([
      safeName,
      'profileName',
      safeName
    ]);
  }

  rewritten.push([
    safeName,
    'updatedAt',
    String(Date.now())
  ]);

  await clearValues(
    token,
    database.id,
    'ProfileSettings!A1:C'
  );

  await writeValues(
    token,
    database.id,
    'ProfileSettings!A1:C',
    rewritten
  );

  const renames =
    await readValues(
      token,
      database.id,
      'Renames!A1:B'
    );

  if (!renames.length) {
    renames.push([
      'Old',
      'New'
    ]);
  }

  renames.push([
    oldTab,
    safeName
  ]);

  await clearValues(
    token,
    database.id,
    'Renames!A1:B'
  );

  await writeValues(
    token,
    database.id,
    'Renames!A1:B',
    renames
  );

  return {
    status:
      'success',

    tabName:
      safeName,

    sheetId:
      String(
        source.properties.sheetId
      ),

    url:
      `${database.url}#gid=${source.properties.sheetId}`,

    renamedFrom:
      oldTab
  };
}

const RECOVERY_DAYS = 30;
async function recoveryRegistry(token, database) {
  const spreadsheet = await getSpreadsheet(token, database.id);
  if (!(spreadsheet.sheets || []).some(s => s.properties?.title === '__DeletedProfiles')) {
    await googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(database.id)}:batchUpdate`, {
      token, method: 'POST', body: { requests: [{ addSheet: { properties: { title: '__DeletedProfiles', hidden: true } } }] }
    });
    await writeValues(token, database.id, "'__DeletedProfiles'!A1:F1", [['Recovery ID','Profile ID','Name','Deleted At','Backup Tab','Settings JSON']]);
  }
  return readValues(token, database.id, "'__DeletedProfiles'!A1:F");
}
async function recoveryEntries(token, database) {
  const rows = await recoveryRegistry(token, database);
  return rows.slice(1).filter(r => r[0]).map(r => ({ recoveryId: String(r[0]), profileId: String(r[1]||''), name: String(r[2]||''), deletedAt: Number(r[3]), backupTab: String(r[4]||''), settings: JSON.parse(String(r[5]||'[]')) }));
}
async function rewriteRecovery(token, database, entries) {
  await clearValues(token, database.id, "'__DeletedProfiles'!A1:F");
  await writeValues(token, database.id, "'__DeletedProfiles'!A1:F", [['Recovery ID','Profile ID','Name','Deleted At','Backup Tab','Settings JSON'], ...entries.map(e => [e.recoveryId,e.profileId,e.name,e.deletedAt,e.backupTab,JSON.stringify(e.settings)])]);
}
async function removeRecoverySheet(token, database, entry) {
  const spreadsheet = await getSpreadsheet(token, database.id);
  const sheet = spreadsheet.sheets?.find(s => s.properties?.title === entry.backupTab);
  if (sheet) await googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(database.id)}:batchUpdate`, {token,method:'POST',body:{requests:[{deleteSheet:{sheetId:sheet.properties.sheetId}}]}});
}
async function cleanupRecovery(token, database) {
  const entries = await recoveryEntries(token,database);
  const active = [];
  for (const entry of entries) {
    if (Date.now() - entry.deletedAt >= RECOVERY_DAYS * 86400000) await removeRecoverySheet(token,database,entry);
    else active.push(entry);
  }
  if (active.length !== entries.length) await rewriteRecovery(token,database,active);
  return active;
}
async function deleteProfile(token, database, requestedTabName, profileId = '') {
  const rows = await readValues(token, database.id, 'ProfileSettings!A1:C');
  let tabName = String(requestedTabName || '').trim();
  if (profileId) {
    const mapped = rows.slice(1).find(row => String(row[1]||'') === 'profileId' && String(row[2]||'') === String(profileId));
    if (mapped?.[0]) tabName = String(mapped[0]).trim();
  }
  if (!tabName) throw new Error('The Google Sheets tab for this profile could not be identified.');
  const spreadsheet = await getSpreadsheet(token,database.id);
  const sheet = spreadsheet.sheets?.find(s => s.properties?.title === tabName);
  if (!sheet) throw new Error('The profile tab no longer exists.');
  const live = (spreadsheet.sheets||[]).filter(s => !SYSTEM_SHEETS.has(s.properties?.title) && !String(s.properties?.title).startsWith('__'));
  if (live.length <= 1) throw new Error('At least one LedgerFlow profile must remain.');
  const recoveryId = randomUUID();
  const backupTab = `__deleted_${recoveryId.replaceAll('-','').slice(0,20)}`;
  const settings = rows.slice(1).filter(r => String(r[0]||'')===tabName);
  // Duplicate the sheet server-side: preserve every transaction and its cell data.
  const copy = await googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(database.id)}:batchUpdate`, {token,method:'POST',body:{requests:[{duplicateSheet:{sourceSheetId:sheet.properties.sheetId,newSheetName:backupTab}}]}});
  const backupId = copy.replies?.[0]?.duplicateSheet?.properties?.sheetId;
  if (backupId == null) throw new Error('Cloud recovery copy could not be created. Profile was not deleted.');
  try {
    await googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(database.id)}:batchUpdate`, {token,method:'POST',body:{requests:[{updateSheetProperties:{properties:{sheetId:backupId,hidden:true},fields:'hidden'}}]}});
    const entries = await recoveryEntries(token,database);
    entries.push({recoveryId,profileId:String(profileId||settings.find(r=>r[1]==='profileId')?.[2]||''),name:tabName,deletedAt:Date.now(),backupTab,settings});
    await rewriteRecovery(token,database,entries);
    // Registry is committed before removing active data. A failed removal can be retried safely.
    await googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(database.id)}:batchUpdate`, {token,method:'POST',body:{requests:[{deleteSheet:{sheetId:sheet.properties.sheetId}}]}});
    const kept = [rows[0]||['Profile','Key','Value'],...rows.slice(1).filter(r=>String(r[0]||'')!==tabName)];
    await clearValues(token,database.id,'ProfileSettings!A1:C');
    await writeValues(token,database.id,'ProfileSettings!A1:C',kept);
    return {status:'success',recoveryId,deletedTab:tabName};
  } catch (error) { throw error; }
}
async function restoreDeletedProfile(token,database,recoveryId) {
  const entries = await cleanupRecovery(token,database);
  const entry = entries.find(e=>e.recoveryId===recoveryId);
  if (!entry) throw new Error('Recovery item not found or expired.');
  const spreadsheet = await getSpreadsheet(token,database.id);
  const backup = spreadsheet.sheets?.find(s=>s.properties?.title===entry.backupTab);
  if (!backup) throw new Error('Recovery data is missing.');
  const used = new Set((spreadsheet.sheets||[]).map(s=>s.properties?.title));
  let name=entry.name, i=2;
  while (used.has(name)) name=`${entry.name.slice(0,75)} (${i++})`;
  await googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(database.id)}:batchUpdate`, {token,method:'POST',body:{requests:[{updateSheetProperties:{properties:{sheetId:backup.properties.sheetId,title:name,hidden:false},fields:'title,hidden'}}]}});
  const settings=await readValues(token,database.id,'ProfileSettings!A1:C');
  await writeValues(token,database.id,'ProfileSettings!A1:C',[...(settings.length?settings:[['Profile','Key','Value']]),...entry.settings.map(r=>[name,r[1],r[2]])]);
  await rewriteRecovery(token,database,entries.filter(e=>e.recoveryId!==recoveryId));
  return {status:'success',name,profileId:entry.profileId};
}
async function permanentlyDeleteProfile(token,database,recoveryId) {
  const entries=await recoveryEntries(token,database);
  const entry=entries.find(e=>e.recoveryId===recoveryId);
  if (!entry) throw new Error('Recovery item not found.');
  await removeRecoverySheet(token,database,entry);
  await rewriteRecovery(token,database,entries.filter(e=>e.recoveryId!==recoveryId));
  return {status:'success'};
}

// Durable markers prevent stale devices from resurrecting deleted entries.
async function transactionTombstones(token,database) {
  const sheet=await getSpreadsheet(token,database.id);
  if(!(sheet.sheets||[]).some(s=>s.properties?.title==='__TransactionTombstones')) {
    await googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(database.id)}:batchUpdate`,{
      token,method:'POST',body:{requests:[{addSheet:{properties:{title:'__TransactionTombstones',hidden:true}}}]}
    });
    await writeValues(token,database.id,"'__TransactionTombstones'!A1:C1",[['Profile ID','Transaction ID','Deleted At']]);
  }
  const rows=await readValues(token,database.id,"'__TransactionTombstones'!A1:C");
  return rows.slice(1).filter(r=>r[0]&&r[1]).map(r=>({profileId:String(r[0]),id:String(r[1]),deletedAt:Number(r[2])||0}));
}
async function rewriteTransactionTombstones(token,database,items) {
  await clearValues(token,database.id,"'__TransactionTombstones'!A1:C");
  await writeValues(token,database.id,"'__TransactionTombstones'!A1:C",[['Profile ID','Transaction ID','Deleted At'],...items.map(e=>[e.profileId,e.id,e.deletedAt])]);
}
async function addTransactionTombstones(token,database,items) {
  const existing=await transactionTombstones(token,database);
  const seen=new Set(existing.map(e=>e.profileId+':'+e.id));
  for(const item of items){const key=item.profileId+':'+item.id;if(!seen.has(key)){existing.push({...item,deletedAt:Date.now()});seen.add(key);}}
  await rewriteTransactionTombstones(token,database,existing);
}
async function removeTransactionTombstones(token,database,items) {
  const remove=new Set(items.map(e=>e.profileId+':'+e.id));
  await rewriteTransactionTombstones(token,database,(await transactionTombstones(token,database)).filter(e=>!remove.has(e.profileId+':'+e.id)));
}
// Cloud trash for transactions. Stored in the user's LedgerFlow Google spreadsheet.
async function transactionRecoveryRows(token, database) {
  const sheet = await getSpreadsheet(token, database.id);
  if (!(sheet.sheets || []).some(s => s.properties?.title === '__DeletedTransactions')) {
    await googleRequest(`${GOOGLE_SHEETS_API}/spreadsheets/${encodeURIComponent(database.id)}:batchUpdate`, {
      token, method:'POST', body:{requests:[{addSheet:{properties:{title:'__DeletedTransactions',hidden:true}}}]}
    });
    await writeValues(token,database.id,"'__DeletedTransactions'!A1:D1",[['Recovery ID','Profile ID','Deleted At','Transaction JSON']]);
  }
  return readValues(token,database.id,"'__DeletedTransactions'!A1:D");
}
async function transactionRecoveryEntries(token,database) {
  const rows=await transactionRecoveryRows(token,database);
  return rows.slice(1).filter(r=>r[0]).map(r=>{
    let transaction={}; try {transaction=JSON.parse(String(r[3]||'{}'));}catch{}
    return {recoveryId:String(r[0]),profileId:String(r[1]||''),deletedAt:Number(r[2]),transaction};
  });
}
async function rewriteTransactionRecovery(token,database,entries) {
  await clearValues(token,database.id,"'__DeletedTransactions'!A1:D");
  await writeValues(token,database.id,"'__DeletedTransactions'!A1:D",[['Recovery ID','Profile ID','Deleted At','Transaction JSON'],...entries.map(e=>[e.recoveryId,e.profileId,e.deletedAt,JSON.stringify(e.transaction)])]);
}
async function manageDeletedTransactions(token,database,action,body) {
  const now=Date.now();
  let entries=(await transactionRecoveryEntries(token,database)).filter(e=>e.deletedAt>0 && now-e.deletedAt<RECOVERY_DAYS*86400000);
  if(action==='deleted-transactions') return {status:'success',items:entries,tombstones:await transactionTombstones(token,database)};
  if(action==='save-deleted-transactions') {
    const incoming=Array.isArray(body.items)?body.items:[];
    if(incoming.length>500)throw new Error('Too many recovery items in one request.');
    for(const item of incoming){
      if(!item?.recoveryId || !item?.profileId || !item?.transaction?.id)throw new Error('Invalid transaction recovery item.');
      if(!entries.some(e=>e.recoveryId===item.recoveryId))entries.push({recoveryId:String(item.recoveryId),profileId:String(item.profileId),deletedAt:now,transaction:item.transaction});
    }
    await rewriteTransactionRecovery(token,database,entries);
    return {status:'success',items:entries};
    await addTransactionTombstones(token,database,incoming.map(item=>({profileId:String(item.profileId),id:String(item.transaction.id)})));
    await rewriteTransactionRecovery(token,database,entries);
    // Immediately remove deleted rows from the active cloud profile, rather
    // than waiting for an optional autosync on the deleting device.
    const grouped=new Map();
    for(const item of incoming){
      const tab=String(item.tab||'');
      if(!tab)throw new Error('Missing profile tab for cloud deletion.');
      const key=String(item.profileId)+'|'+tab;
      if(!grouped.has(key))grouped.set(key,{profileId:String(item.profileId),tab,ids:new Set()});
      grouped.get(key).ids.add(String(item.transaction.id));
    }
    for(const group of grouped.values()){
      const cloud=await readProfile(token,database,group.tab,group.profileId,'');
      await writeProfile(token,database,group.tab,{
        transactions:(cloud.transactions||[]).filter(tx=>!group.ids.has(String(tx.id))),settings:cloud.settings
      },group.profileId);
    }
    return {status:'success',items:entries,tombstones:await transactionTombstones(token,database)};
  }
  if(action==='restore-deleted-transaction') {
    const item=entries.find(e=>e.recoveryId===String(body.recoveryId||''));
    if(!item)throw new Error('Deleted transaction not found.');
    const tab=String(body.tab||'');
    if(!tab)throw new Error('Profile tab required for restore.');
    const cloud=await readProfile(token,database,tab,item.profileId,'');
    const transactions=cloud.transactions||[];
    if(!transactions.some(tx=>tx.id===item.transaction.id))transactions.push(item.transaction);
    await removeTransactionTombstones(token,database,[{profileId:item.profileId,id:item.transaction.id}]);
    await writeProfile(token,database,tab,{transactions,settings:cloud.settings},item.profileId);
    await rewriteTransactionRecovery(token,database,entries.filter(e=>e.recoveryId!==item.recoveryId));
    return {status:'success'};
  }
  if(action==='remove-deleted-transactions') {
    const ids=new Set((body.recoveryIds||[]).map(String));
    await rewriteTransactionRecovery(token,database,entries.filter(e=>!ids.has(e.recoveryId)));
    return {status:'success'};
  }
  throw new Error('Unsupported recovery operation.');
}

function createMobileAuthorizationUrl(request, returnUri) {
  const redirectUri = MOBILE_OAUTH_REDIRECT_URI;
  const state = encodeMobileState({ returnUri, mobile: true, expiresAt: Date.now() + MOBILE_OAUTH_STATE_TTL_MS });
  const params = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile https://www.googleapis.com/auth/drive.file',
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
}

async function handle(request) {
  const url = new URL(request.url);
  const action = url.searchParams.get('action') || '';
  let body = {};
  if (request.method !== 'GET') {
    try { body = await request.json(); } catch (_) { body = {}; }
  }

  if (action === 'mobile-oauth-start') {
    if (request.method !== 'POST') return json({ status: 'error', message: 'Method not allowed.' }, 405);
    const returnUri = String(body.returnUri || '');
    if (!returnUri.startsWith(`${MOBILE_APP_SCHEME}://oauth/callback`)) {
      return json({ status: 'error', message: 'Invalid mobile OAuth callback URI.' }, 400);
    }
    return json({ status: 'success', authorizationUrl: createMobileAuthorizationUrl(request, returnUri) });
  }

  if (action === 'mobile-oauth-complete') {
    if (request.method !== 'POST') return json({ status: 'error', message: 'Method not allowed.' }, 405);
    const code = String(body.code || '');
    const state = decodeMobileState(String(body.state || ''));
    if (!state?.mobile || !code) return json({ status: 'error', message: 'Google authorization could not be completed.' }, 400);

    const redirectUri = MOBILE_OAUTH_REDIRECT_URI;
    const tokens = await exchangeAuthorizationCode(code, redirectUri);
    if (!tokens.refresh_token) throw new Error('Google did not return a refresh token. Revoke LedgerFlow access in your Google Account and authorize it again.');
    const user = await getUserInfo(tokens.access_token);
    if (!user?.sub || !user?.email) throw new Error('Google did not return the account information required by LedgerFlow.');

    const session = {
      sub: String(user.sub),
      email: String(user.email),
      name: String(user.name || user.email),
      picture: String(user.picture || ''),
      refreshToken: String(tokens.refresh_token),
      accessToken: String(tokens.access_token),
      expiresAt: Date.now() + Math.max(30, Number(tokens.expires_in || 3600) - 30) * 1000,
      changed: false
    };
    const callback = new URL(state.returnUri);
    callback.searchParams.set('session', encodeMobileSession(session));
    callback.searchParams.set('email', session.email);
    return json({ status: 'success', callbackUrl: callback.toString() });
  }

  if (action === 'oauth-exchange') {
    if (request.method !== 'POST' || !isTrustedPopupRequest(request)) {
      return json({ status: 'error', message: 'Invalid OAuth callback request.' }, 403);
    }
    const code = String(body.code || '');
    if (!code) return json({ status: 'error', message: 'Google authorization code is missing.' }, 400);

    const redirectUri = getOrigin(request);
    const tokens = await exchangeAuthorizationCode(code, redirectUri);
    if (!tokens.refresh_token) {
      throw new Error('Google did not return a refresh token. Revoke LedgerFlow access in your Google Account and authorize it again.');
    }

    const user = await getUserInfo(tokens.access_token);
    if (!user?.sub || !user?.email) throw new Error('Google did not return the account information required by LedgerFlow.');

    const session = {
      sub: String(user.sub),
      email: String(user.email),
      name: String(user.name || user.email),
      picture: String(user.picture || ''),
      refreshToken: String(tokens.refresh_token),
      accessToken: String(tokens.access_token),
      expiresAt: Date.now() + Math.max(30, Number(tokens.expires_in || 3600) - 30) * 1000,
      changed: true
    };
    const response = json({ status: 'success', user: userFromSession(session) });
    response.headers.set('Set-Cookie', serializeSessionCookie(session, request));
    return response;
  }

  if (action === 'logout') {
    const cookie = parseCookies(request)[SESSION_COOKIE];
    const bearer = request.headers.get('authorization') || '';
    const mobileToken = bearer.startsWith('Bearer ') ? bearer.slice('Bearer '.length).trim() : '';
    const session = decryptSession(cookie) || decodeMobileSession(mobileToken);
    if (session?.refreshToken) {
      try {
        await fetch(`${GOOGLE_REVOKE_ENDPOINT}?${new URLSearchParams({ token: session.refreshToken })}`, { method: 'POST' });
      } catch (_) {}
    }
    const response = json({ status: 'success' });
    response.headers.set('Set-Cookie', clearSessionCookie(request));
    return response;
  }

  let session = null;
  try {
    session = await getAuthenticatedSession(request);
  } catch (error) {
    if (error?.authSessionInvalid) {
      const response = json({ status: 'error', message: 'Google authorization expired. Please connect Google again.' }, 401);
      response.headers.set('Set-Cookie', clearSessionCookie(request));
      return response;
    }
    throw error;
  }

  if (action === 'session') {
    if (!session) return json({ status: 'error', message: 'Google authorization required.' }, 401);
    return finish(json({ status: 'success', user: userFromSession(session) }), request, session);
  }

  if (!session) return json({ status: 'error', message: 'Google authorization required.' }, 401);
  const token = session.accessToken;

  const requestedDatabaseName = body.databaseName || url.searchParams.get('databaseName') || DEFAULT_DATABASE_NAME;
  const requestedDatabaseId = body.databaseId || url.searchParams.get('databaseId') || '';

  if (action === 'bootstrap') {
    const database = await ensureDatabase(token, requestedDatabaseName);
    const result = await listProfiles(token, database);
    return finish(json({ status: 'success', ...result }), request, session);
  }

  const database = await getDatabaseById(token, requestedDatabaseId, requestedDatabaseName)
    || await ensureDatabase(token, requestedDatabaseName);

  if (action === 'attachment-delete') {
    const fileId=String(body.fileId||'');
    const profileId=String(body.profileId||'');
    if(!/^[A-Za-z0-9_-]{10,}$/.test(fileId)||!profileId) return finish(json({status:'error',message:'Invalid attachment request.'},400),request,session);
    const infoResponse=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(fileId)+'?fields=id,appProperties,trashed',{headers:{Authorization:`Bearer ${token}`}});
    const info=await infoResponse.json().catch(()=>({}));
    if(!infoResponse.ok) return finish(json({status:'error',message:'Could not verify the attachment ownership.'},infoResponse.status||502),request,session);
    if(info.appProperties?.ledgerflowAttachment!=='true'||String(info.appProperties?.profileId)!==profileId) return finish(json({status:'error',message:'This file is not a LedgerFlow attachment for this profile.'},403),request,session);
    const response=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(fileId),{method:'DELETE',headers:{Authorization:`Bearer ${token}`}});
    if(!response.ok&&response.status!==404) return finish(json({status:'error',message:'Could not delete the Google Drive attachment.'},response.status),request,session);
    return finish(json({status:'success'}),request,session);
  }

  if (action === 'attachment-upload') {
    const name = String(body.name || '').replace(/[\\/\x00-\x1f]/g, '_').slice(0, 180);
    const mime = String(body.mimeType || 'application/octet-stream').slice(0, 100);
    const txId = String(body.transactionId || '').slice(0, 120);
    const profileId = String(body.profileId || '').slice(0, 120);
    const base64 = String(body.base64 || '');
    const allowed = /^(image\/(png|jpeg|webp|gif)|application\/pdf|text\/plain|application\/msword|application\/vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet)|application\/vnd\.ms-excel)$/;
    if (!name || !txId || !profileId || !allowed.test(mime) || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length > 3500000) {
      return finish(json({status:'error',message:'Choose a supported image, PDF, Word, Excel, or text file under 2.5 MB.'},400),request,session);
    }
    const bytes = Buffer.from(base64,'base64');
    if (!bytes.length || bytes.length > 2621440) return finish(json({status:'error',message:'Attachment exceeds 2.5 MB.'},400),request,session);
    const boundary = `ledgerflow_${Date.now().toString(36)}`;
    const metadata = {name, mimeType:mime, appProperties:{ledgerflowAttachment:'true',transactionId:txId,profileId}};
    const payload = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`),
      bytes, Buffer.from(`\r\n--${boundary}--`)
    ]);
    const result = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,mimeType', {
      method:'POST', headers:{Authorization:`Bearer ${token}`,'Content-Type':`multipart/related; boundary=${boundary}`}, body:payload
    });
    const uploaded = await result.json().catch(()=>({}));
    if (!result.ok || !uploaded.id) return finish(json({status:'error',message:uploaded?.error?.message||'Google Drive upload failed.'},result.status||502),request,session);
    return finish(json({status:'success',attachment:{id:uploaded.id,name:uploaded.name||name,mimeType:uploaded.mimeType||mime}}),request,session);
  }

  if (action === 'profiles') {
    return finish(json({ status: 'success', ...(await listProfiles(token, database)) }), request, session);
  }

  if (action === 'provision') {
    const name =
      body.name ||
      body.profileName ||
      url.searchParams.get('name') ||
      url.searchParams.get('profileName') ||
      'Personal';

    const profileId =
      body.profileId ||
      url.searchParams.get('profileId') ||
      '';

    const existingTab =
      body.existingTab ||
      url.searchParams.get('existingTab') ||
      '';

    const profile =
      await ensureProfileTab(
        token,
        database,
        name,
        profileId,
        existingTab
      );

    return finish(
      json({
        status: 'success',
        ...profile,
        tab: profile.tabName,
        sheetId:
          database.id,
        url:
          profile.url,
        databaseUrl:
          database.url
      }),
      request,
      session
    );
  }

  if (action === 'read') {
    const tab = body.tab || url.searchParams.get('tab') || 'Personal';
    const profileId = body.profileId || url.searchParams.get('profileId') || '';
    const profileName = body.profileName || url.searchParams.get('profileName') || '';
    const readDatabase = requestedDatabaseId
      ? { id: requestedDatabaseId, name: database.name || requestedDatabaseName, url: database.url || `https://docs.google.com/spreadsheets/d/${requestedDatabaseId}/edit` }
      : database;
    const data = await readProfile(token, readDatabase, tab, profileId, profileName);
    return finish(json({
      status: 'success',
      data,
      tabName: data.tabName,
      sheetId: readDatabase.id,
      url: `${readDatabase.url}#gid=${encodeURIComponent(data.gid ?? tab)}`,
      name: readDatabase.name
    }), request, session);
  }

  if (action === 'write') {
    const tab =
      body.tab ||
      url.searchParams.get('tab') ||
      body.data?.tab ||
      'Personal';

    const profileId =
      body.profileId ||
      url.searchParams.get(
        'profileId'
      ) ||
      '';

    // Feature 11: Conflict detection options
    const lastKnownTimestamps = body.lastKnownTimestamps || {};
    const detectConflicts = body.detectConflicts === true;

    const result =
      await writeProfile(
        token,
        database,
        tab,
        body.data || {},
        profileId,
        { lastKnownTimestamps, detectConflicts }
      );

    return finish(
      json({
        ...result,

        sheetId:
          result.sheetId ||
          database.id,

        url:
          result.url ||
          database.url,

        databaseUrl:
          database.url,

        name:
          database.name
      }),
      request,
      session
    );
  }

  if (action === 'resolve-conflict') {
    const tab = body.tab || url.searchParams.get('tab') || '';
    const profileId = body.profileId || url.searchParams.get('profileId') || '';
    const resolution = body.resolution; // 'local' | 'cloud' | 'both'
    const conflictId = body.conflictId;
    if (!tab || !conflictId || !resolution) {
      return finish(json({ status: 'error', message: 'Tab, conflictId, and resolution required.' }, 400), request, session);
    }
    if (!['local', 'cloud', 'both'].includes(resolution)) {
      return finish(json({ status: 'error', message: 'Invalid conflict resolution choice.' }, 400), request, session);
    }

    // Read the current cloud data
    const cloudData = await readProfile(token, database, tab, profileId, '');
    const cloudTxMap = new Map();
    for (const tx of cloudData.transactions || []) {
      cloudTxMap.set(tx.id, tx);
    }

    // Find the conflict in the pending write (we need to re-read the local data from the request)
    // The client should send the full transaction data with the resolution
    const resolvedTx = body.resolvedTransaction;
    if (!resolvedTx || !resolvedTx.id) {
      return finish(json({ status: 'error', message: 'Resolved transaction data required.' }, 400), request, session);
    }

    // Keep Both retains the existing cloud record and adds the local version
    // as a separate transaction. Keep Mine/Theirs replaces the conflicted row.
    const mergedTransactions = resolution === 'both'
      ? [
          ...cloudData.transactions,
          {
            ...resolvedTx,
            id: resolvedTx.id === conflictId ? randomUUID() : resolvedTx.id,
            timestamp: Date.now(),
            updatedAt: Date.now()
          }
        ]
      : cloudData.transactions.map(tx => {
          if (tx.id === conflictId) {
            return { ...resolvedTx, timestamp: Date.now(), updatedAt: Date.now() };
          }
          return tx;
        });

    // Write the merged data
    const result = await writeProfile(
      token,
      database,
      tab,
      { transactions: mergedTransactions, settings: cloudData.settings },
      profileId
    );

    return finish(json(result), request, session);
  }

  if (action === 'rename') {
    const oldTab =
      body.tab ||
      url.searchParams.get(
        'tab'
      ) ||
      '';

    const newName =
      body.name ||
      url.searchParams.get(
        'name'
      ) ||
      '';

    const profileId =
      body.profileId ||
      url.searchParams.get(
        'profileId'
      ) ||
      '';

    if (
      !oldTab ||
      !newName
    ) {
      return finish(
        json(
          {
            status:
              'error',

            message:
              'Both tab and name are required.'
          },
          400
        ),
        request,
        session
      );
    }

    return finish(
      json(
        await renameProfile(
          token,
          database,
          oldTab,
          newName,
          profileId
        )
      ),
      request,
      session
    );
  }

  if (['deleted-transactions','save-deleted-transactions','remove-deleted-transactions','restore-deleted-transaction'].includes(action)) return finish(json(await manageDeletedTransactions(token,database,action,body||{})),request,session);
  if (action === 'deleted-profiles') {
    const entries = await cleanupRecovery(token,database);
    return finish(json({status:'success',items:entries.map(({recoveryId,profileId,name,deletedAt})=>({recoveryId,profileId,name,deletedAt}))}),request,session);
  }
  if (action === 'restore-deleted-profile') return finish(json(await restoreDeletedProfile(token,database,String(body.recoveryId||''))),request,session);
  if (action === 'permanently-delete-profile') return finish(json(await permanentlyDeleteProfile(token,database,String(body.recoveryId||''))),request,session);
  if (action === 'delete') {
    const tab = body.tab || url.searchParams.get('tab') || '';
    const profileId = body.profileId || url.searchParams.get('profileId') || '';
    if (!tab && !profileId) return finish(json({ status: 'error', message: 'A profile ID or tab is required.' }, 400), request, session);
    return finish(json(await deleteProfile(token, database, tab, profileId)), request, session);
  }

  if (action === 'claim') return finish(json({ status: 'success' }), request, session);

  return finish(json({ status: 'error', message: `Unknown action: ${action}` }, 400), request, session);
}

async function readNodeRequestBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'string') return req.body;
    if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
    return JSON.stringify(req.body);
  }

  const chunks = [];

  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  return Buffer.concat(chunks).toString('utf8');
}

async function toWebRequest(req) {
  const protocol = Array.isArray(req.headers['x-forwarded-proto'])
    ? req.headers['x-forwarded-proto'][0]
    : req.headers['x-forwarded-proto'] || 'https';

  const host = Array.isArray(req.headers['x-forwarded-host'])
    ? req.headers['x-forwarded-host'][0]
    : req.headers['x-forwarded-host'] || req.headers.host;

  const url = `${protocol}://${host}${req.url || '/'}`;

  const headers = new Headers();

  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;

    headers.set(
      name,
      Array.isArray(value) ? value.join(', ') : String(value)
    );
  }

  const method = String(req.method || 'GET').toUpperCase();

  const body =
    method === 'GET' || method === 'HEAD'
      ? undefined
      : await readNodeRequestBody(req);

  return new Request(url, {
    method,
    headers,
    body: body || undefined
  });
}

async function writeWebResponse(res, response) {
  res.statusCode = response.status;

  response.headers.forEach((value, name) => {
    res.setHeader(name, value);
  });

  const body = await response.text();

  res.end(body);
}

export default async function handler(req, res) {
  try {
    const request = await toWebRequest(req);
    const response = await handle(request);

    await writeWebResponse(res, response);
  } catch (error) {
    // Do not log error objects: upstream errors can contain request or response details.
    console.error('LedgerFlow function error (status only):', Number.isInteger(error?.status) ? error.status : 500);

    const status =
      Number.isInteger(error?.status) &&
      error.status >= 400 &&
      error.status < 600
        ? error.status
        : 500;

    const response = {
      status: 'error',
      message: friendlyGoogleError(error)
    };

    if (error.google) {
      response.googleError = {
        code: error.google.code,
        status: error.google.status,
        message: error.google.message,
        errors: error.google.errors
      };
    }

    await writeWebResponse(res, json(response, status));
  }
};
