# 心村裡的時空旅行｜獨立活動 Worker

這個 Worker 只處理活動報名、Portaly hosted checkout、簽章回呼、活動管理及對帳。程式、D1 綁定和 Secrets 全部放在活動環境。GitHub Pages 繼續使用根目錄的公開設定，保留試算與官方 LINE。測試建置只會在其產物內開啟測試報名。

| 環境 | Worker | D1 | 出廠模式 |
| --- | --- | --- | --- |
| 測試 | `hana-event-test` | `hana-event-test` | `test` |
| 正式 | `hana-event-production` | `hana-event-production` | `disabled` |

## 測試資源與權限

在 `worker/` 目錄使用 Wrangler 4.157.0。由有權限的 Cloudflare 帳號持有人建立 `hana-event-test` D1，將產生的 ID 填入測試設定。正式設定範本有獨立名稱和不同佔位 ID。

```sh
npx wrangler@4.157.0 d1 create hana-event-test
npx wrangler@4.157.0 d1 migrations apply DB --remote --config wrangler.test.toml
node scripts/seed.mjs > .wrangler/activity-seed.sql
npx wrangler@4.157.0 d1 execute DB --remote --config wrangler.test.toml --file .wrangler/activity-seed.sql
```

先建立 `.wrangler` 資料夾再輸出 seed。使用本機驗收時，改用 `--local`，沿用測試範本的本機 ID。依序執行 `0013` 至 `0016`，建立活動資料表、live 模式、付款診斷及六人容量限制。遷移只參照活動資料表。Seed 用 `INSERT OR IGNORE`，重跑會保留營運設定。初始候選梯次為意向、零可售名額。主辦方可先執行 `node scripts/launch-schedule.mjs` 檢查從團隊出席表選出的非重疊梯次。加 `--sql` 只產生更新梯次的 SQL，發布活動仍須另行操作。

| 設定 | 測試 | 正式 |
| --- | --- | --- |
| `EVENT_ENVIRONMENT` | `test` | `production` |
| `EVENT_MODE` | `test` | 驗收前 `disabled`，具獨立授權後 `live` |
| `EVENT_SITE_ORIGIN` | 測試活動站 HTTPS origin | 核定的正式活動站 HTTPS origin |
| `EVENT_PUBLIC_ORIGIN` | 測試 Worker 公開 HTTPS origin | 專用正式 Worker 公開 HTTPS origin |
| `PORTALY_EVENT_PLAN_ID` | 主辦帳號持有人指定的一次性動態 TWD 方案 | 同一商家核定的既有方案 |
| `PORTALY_API_KEY`、`PORTALY_CALLBACK_SECRET` | 由持有人配對設定 Test Key 和 Secret | 由持有人配對設定 Live Key 和 Secret |
| `ADMIN_TOKEN` | 專用、至少 32 字元 | 另一組活動管理密鑰 |
| `FOCUS_SYNC_TOKEN` | 選用，專用唯讀密鑰 | 選用，與測試及管理密鑰分開 |
| `PORTALY_PHYSICAL_EVENT_APPROVED` | 維持空白或 false，確認適用性後才設定 | 主辦方確認可收本實體活動款項後設 true |
| `PORTALY_LIVE_ENABLED` | 維持關閉 | 正式啟用獲獨立授權才設 true |
| `EVENT_CHECKOUT_PAUSED` | 測試交易時 false | 初始 true，取得正式啟用授權才改 false |

用 Cloudflare Secrets 設定付款、管理和同步憑證。設定公開 origins 時只填 origin，尾端不加斜線。測試同站部署時兩個 origin 都是 `hana-event-test` 的 HTTPS 網址。部署後台入口 `/event-admin.html`，回呼 `/api/event/webhook`。先使用測試設定部署 `npx wrangler@4.157.0 deploy --config wrangler.test.toml`。正式設定保留 `workers_dev=false` 與 `preview_urls=false`。 [Cloudflare Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/) · [Cloudflare D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)

## 驗收與對帳

- 在 `worker/` 執行 `node --test test/event.test.mjs`。瀏覽器回歸使用 `node test/event-browser.mjs`，需有 Playwright 和 Chromium。可用 `EVENT_PLAYWRIGHT`、`EVENT_CHROMIUM` 指定本機安裝的位置。
- 從測試前端建立混合票種。核對瀏覽器報價、`event_orders`、Portaly Session 金額與 `merchantOrderNumber`，以及 `event_payment_attempts` 的 Session、模式和付款結果。活動端不收集姓名、電話或 Email。
- 成功入帳需經簽章的 `creator_subscription.checkout.completed`。簽章正確的 `active` 不改變訂單或付款。回呼核對 Session、模式、方案、幣別與金額。忽略未使用的事件種類。
- 遺失通知用排程對帳。Session 和已入帳的 hosted subscription 需互相符合，購買紀錄須有付款時間與交易參考。只收到 `initiated`、查詢不符、未能證實已付或建立工作階段結果不明時，保留占位供核對。對帳不呼叫手動完成端點。
- 後台失敗診斷顯示 Session、模式、台灣時間和經白名單轉換的類別。付款卡號、Portaly Key、買家資訊及金流原始失敗內容不寫入資料庫。逾期未付款由排程釋出。退款成功以簽章回呼確認，退款失敗保留待處理。Portaly Test 退款不會送出 `payment.refunded`，此分支用官方格式簽章 fixture 驗證。 [Portaly API 合約](https://github.com/portaly-ai/portaly-skills/blob/main/skills/portaly-payment/references/api-contract.md)

## HANA FOCUS 同步

HANA FOCUS 後端使用專用 `FOCUS_SYNC_TOKEN`，呼叫活動 Worker 的 `POST /api/focus/event-snapshot`，JSON 為 `{"event":"heart-village"}`。回傳活動發布狀態及梯次日期、時間、團隊、方案和名額摘要。金鑰只放在 FOCUS 後端，消費端只授權主辦方查看，現有課程及 Google 同步照常。這個端點沒有訂單、付款、聯絡資料或寫入權限。

## 正式啟用與回滾

- [ ] PR 已審核。正式實體活動收款適用性、營運條款、出席與售票日期已確認。
- [ ] 測試 Worker、測試 D1、Portaly Test 和 FOCUS 測試串接獨立驗收。
- [ ] 正式 Worker、D1、網域與憑證核對完成。只套用活動遷移及初始 seed。測試訂單及測試資料庫不搬到正式。
- [ ] 核對方案啟用、一次性、動態 TWD、手機需求和折扣範圍。折扣若影響本地所核定金額，須先另行確認帳務規則。
- [ ] 主辦方另外核准正式收款後才啟用 live。另核准的 91APP 正式跳轉、回站與 Webhook 驗證完成後，才切換正式活動前端的報名設定。
- [ ] 回滾時優先把 `EVENT_CHECKOUT_PAUSED` 設為 true 並關閉公開報名。保留 D1、Worker、正確模式與回呼憑證，讓已存在的交易繼續入帳或對帳。確認未終結交易都已處理後，才停用 Worker 或切換前端。
