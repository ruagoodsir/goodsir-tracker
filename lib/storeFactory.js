const path = require('node:path');
const { LocalJsonStore } = require('./localStore');
const { GoogleSheetsStore } = require('./googleSheetsStore');
const { AppsScriptStore } = require('./appsScriptStore');

function createStore(options = {}) {
  const mode = (options.storageMode || process.env.STORAGE_MODE || 'auto').toLowerCase();

  // Option A (Recommended — Zero Google Cloud): Google Apps Script Web App
  const appsScriptUrl = (options.appsScriptUrl ?? process.env.GOOGLE_APPS_SCRIPT_URL ?? '').trim();
  const appsScriptSecret = (
    options.appsScriptSecret ??
    process.env.GOOGLE_APPS_SCRIPT_SECRET ??
    ''
  ).trim();
  const hasAppsScriptConfig = Boolean(appsScriptUrl && appsScriptSecret);

  // Option B: Google Cloud Service Account API v4
  const spreadsheetId = (options.spreadsheetId ?? process.env.GOOGLE_SHEET_ID ?? '').trim();
  const sheetName = (options.sheetName ?? process.env.GOOGLE_SHEET_NAME ?? 'GoodSirRecords').trim();
  const clientEmail = (options.clientEmail ?? process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL ?? '').trim();
  const privateKey = (options.privateKey ?? process.env.GOOGLE_PRIVATE_KEY ?? '').trim();
  const hasSheetsApiConfig = Boolean(spreadsheetId && clientEmail && privateKey);

  if (mode === 'apps-script') {
    if (!hasAppsScriptConfig) {
      throw new Error(
        'STORAGE_MODE=apps-script 需要配置 GOOGLE_APPS_SCRIPT_URL 和 GOOGLE_APPS_SCRIPT_SECRET。'
      );
    }
    return new AppsScriptStore({ webAppUrl: appsScriptUrl, secret: appsScriptSecret });
  }

  if (mode === 'sheets') {
    if (hasAppsScriptConfig) {
      return new AppsScriptStore({ webAppUrl: appsScriptUrl, secret: appsScriptSecret });
    }
    if (!hasSheetsApiConfig) {
      throw new Error(
        'STORAGE_MODE=sheets 需要配置 Apps Script 参数，或完整配置 Service Account 参数。'
      );
    }
    return new GoogleSheetsStore({ spreadsheetId, sheetName, clientEmail, privateKey });
  }

  if (mode === 'auto') {
    if (hasAppsScriptConfig) {
      return new AppsScriptStore({ webAppUrl: appsScriptUrl, secret: appsScriptSecret });
    }
    if (hasSheetsApiConfig) {
      return new GoogleSheetsStore({ spreadsheetId, sheetName, clientEmail, privateKey });
    }
  }

  const localPath = options.localFilePath || path.join(__dirname, '..', 'data', 'records.json');
  return new LocalJsonStore(localPath, { seedDemo: options.seedDemo !== false });
}

module.exports = { createStore };
