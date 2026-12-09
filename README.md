# 🎩 GoodSir Tracker · 好先生

移动端优先的客户购买记录追踪 Web App / 手机 PWA 应用，直接以 **Google Drive 上的 Google Sheet** 作为数据库（通过 Google Apps Script 免 Google Cloud 直连，无需部署后端服务器）。

## 核心特性

- **免后端服务器 + 手机桌面 App（PWA）**：纯静态页面托管在 GitHub Pages（`docs/`），iPhone Safari / 安卓 Chrome 可直接「添加到主屏幕」作为全屏独立 App 使用。
- **4 个内置管理员 + 随时页面新增更多管理员**：所有密码与签名密钥仅保存在私人 Google Sheet 的 `Code.gs` 内，支持多人同时登录各自账号，每条记录自动标注最后操作人。
- **并发安全**：内置 Google 服务端 `LockService` 排队锁 + 修改冲突检测（乐观锁 `409`）+ 30 秒及切回页面自动刷新。
- **完整购买记录管理**：
  - **登记新用户**：`Name/称号`（必填）、`微信号`（选填）、`电话`（选填）、`购买方案`（`Claude` / `Gemini` / `ChatGPT` / `Grok` / `TBD`）、`具体计划`（随方案联动：Claude→`Pro/Max/Ultra`，Gemini→`Pro/Ultra 5X/Ultra 20X`，ChatGPT→`Plus/Pro 100/Pro 200/Pro 500`，Grok→`Premium/Super/Ultra`，TBD→`备注 Comment`）、`方案价格`（必填数字，不确定填 `0`）、`币种`（必填）、`是否支付`（`是` / `否`）、`是否交付`（`是` / `否`）、`方案开始时间`（`DD/MM/YYYY` 或 `0`）。
  - **查看所有用户**：手机端为卡片列表 + 全字段排序下拉栏，桌面端为可排序表格，支持按全部字段升降序排列、关键词搜索、筛选、修改与删除。

## GitHub Pages 发布步骤

1. 在你的 Google Sheet 中打开 **扩展程序 → Apps Script**，粘贴 [google-apps-script/Code.gs](./google-apps-script/Code.gs)（设置好顶部的 `BUILTIN_ADMINS` 和 `TOKEN_SECRET`），部署为 Web 应用（执行身份：我，谁可以访问：任何人）。
2. 将生成的 `/exec` 网址填入 `public/js/config.js`，运行 `npm run build:pages` 生成 `docs/`。
3. 推送到 GitHub 后，进入仓库 **Settings → Pages → Source: Deploy from a branch → Branch: `main` / `/docs`** 保存，1 分钟即可上线！

## 本地开发与测试

```bash
npm start        # 启动本地 Node.js 服务 (http://localhost:3456)
npm run build:pages  # 构建 GitHub Pages 静态 PWA 文件到 docs/
npm test         # 运行自动化测试
```
