# Google Sheets 云端账房接入指南（GoodSir Tracker）

GoodSir Tracker 开箱即用：在未配置 Google Sheets 前，默认使用本地 JSON 账本（`data/records.json`），所有功能完全可用。
当你准备好把数据放到 Google Drive 的 Google Sheet 里时，只需按以下 5 步配置 `.env` 即可无缝切换！

---

## 第 1 步：创建 Google Sheet

1. 打开 [Google Drive](https://drive.google.com/) 并新建一个 **Google Sheets** 表格（例如命名为 `GoodSir Tracker 账本`）。
2. 复制浏览器地址栏中的表格 ID（`GOOGLE_SHEET_ID`）：
   ```text
   https://docs.google.com/spreadsheets/d/【这里这一串就是 GOOGLE_SHEET_ID】/edit
   ```
   > 好先生会自动创建名为 `GoodSirRecords` 的工作表标签并写入 12 列标准表头，无需手动建表头！

---

## 第 2 步：启用 Google Sheets API

1. 访问 [Google Cloud Console](https://console.cloud.google.com/)，选择或新建一个项目。
2. 左侧菜单进入 **API 和服务 (APIs & Services) → 库 (Library)**。
3. 搜索 **Google Sheets API** 并点击 **启用 (Enable)**。

---

## 第 3 步：创建服务账号 (Service Account) 与密钥

1. 进入 **API 和服务 → 凭据 (Credentials)**。
2. 点击 **创建凭据 → 服务账号 (Service Account)**，填一个名称（如 `goodsir-tracker-bot`）并完成创建。
3. 点击刚创建的服务账号，切换到 **密钥 (Keys)** 标签页 → **添加密钥 → 创建新密钥 → JSON**，下载 JSON 密钥文件。
4. 打开下载的 JSON 文件，记下这两个字段：
   - `client_email` → 对应 `GOOGLE_SERVICE_ACCOUNT_EMAIL`
   - `private_key` → 对应 `GOOGLE_PRIVATE_KEY`

---

## 第 4 步：把 Google Sheet 共享给服务账号

1. 回到你的 Google Sheet，点击右上角 **共享 (Share)**。
2. 粘贴刚才的 `client_email`（形如 `goodsir-tracker-bot@your-project.iam.gserviceaccount.com`）。
3. 权限选择 **编辑者 (Editor)**，取消勾选“通知用户”，点击共享。

---

## 第 5 步：填入 `.env` 并重启服务

复制 `.env.example` 为 `.env`：

```env
PORT=3456
ADMIN_USERNAME=goodsir
ADMIN_PASSWORD=你的强密码
SESSION_SECRET=换一串长随机字符

STORAGE_MODE=auto
GOOGLE_SHEET_ID=你的表格ID
GOOGLE_SHEET_NAME=GoodSirRecords
GOOGLE_SERVICE_ACCOUNT_EMAIL=goodsir-tracker-bot@your-project.iam.gserviceaccount.com
GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
```

重启 `npm start`，右上角状态徽章会自动变为 **「已连接 Google Sheets 云端账房」**，所有登记、修改和删除都会实时写入你的 Google Sheet！

---

## 自动生成的表头结构

| 列 | 字段 |
| --- | --- |
| A | `ID` |
| B | `Name/称号` |
| C | `微信号` |
| D | `电话` |
| E | `购买方案` (`Pro` / `Max` / `Ultra` / `TBD`) |
| F | `方案价格` |
| G | `币种` |
| H | `是否支付` (`是` / `否`) |
| I | `是否交付` (`是` / `否`) |
| J | `方案开始时间` (`DD/MM/YYYY` 或 `0`) |
| K | `创建时间` |
| L | `更新时间` |
