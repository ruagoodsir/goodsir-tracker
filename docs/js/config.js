/**
 * GoodSir Tracker Runtime Config
 * - On GitHub Pages / static hosts: talks directly to your Google Apps Script Web App URL.
 * - On localhost / 127.0.0.1: automatically uses local Node.js backend API (/api/*).
 * Note: No passwords or signing secrets live here; authentication happens privately inside Code.gs.
 */
window.GOODSIR_CONFIG = {
  appsScriptUrl:
    'https://script.google.com/macros/s/AKfycbxex7-1y4NEXeXBvK1s4UnFT-aeow8q9BbnzOW9dH3UvXgP7F39KAXajWlbaP821XWR/exec',
  apiMode: 'auto', // 'auto' | 'apps-script' | 'node'
};
