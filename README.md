# Xianyu Workbench （闲鱼采集与上架）

A local desktop workbench for Xianyu （闲鱼 / Goofish) sellers. It collects
product listings (images, title, price, description, parameters) from a
seller page, lets you review and edit them as local drafts, and fills the
Xianyu publish form for the items you select.

闲鱼卖家的本地工作台：从店铺页采集商品（图片、标题、价格、文案、参数），
在本地商品库里检查、编辑成草稿，再把选中的商品填入闲鱼发布页。

## Features 功能

- Collect listings from a Xianyu seller page with a quantity limit,
  with pause / resume / stop 采集（可设数量上限，可暂停、继续、停止）
- Local product library with status filters: all / to publish /
  incomplete / published 商品库按状态筛选
- Edit drafts locally: title, price, original price, description,
  images, parameters, tags 草稿本地编辑
- Batch-select drafts and fill the Xianyu publish form one by one,
  with a stoppable queue 批量填入发布页，队列可停
- Runs entirely on your own machine; collected data and browser
  profile stay in a local data directory, nothing is uploaded
  纯本地运行，数据和浏览器资料只存在本机，不上传

## How it works 工作原理

- `server.mjs` — local HTTP server (binds to 127.0.0.1 only) and task queue
- `collect.mjs` — listing collection via Playwright (persistent Chrome profile)
- `drafts.mjs` — local draft storage and editing
- `publish.mjs` — fills the Xianyu publish form
- `desktop.cjs` — Electron shell for the desktop window
- `web/` — the workbench UI

Data directory defaults to `%LOCALAPPDATA%\XianyuWorkbench` on Windows
(override with `XIANYU_DATA_DIR`). Login happens in the tool's own
browser window; credentials are never stored in this repository.

## Run 运行

Requires Node.js 18+ and Chrome (or a bundled Chromium under
`runtime/browser/`).

```bash
npm install
npm start
```

Then open the printed `http://127.0.0.1:<port>/` address, log in to
Xianyu in the tool's browser window, paste a seller page link, and
start collecting.

## Notes 说明

- This is an independent tool, not affiliated with Xianyu / Goofish
  or Alibaba. 本工具与闲鱼、阿里巴巴无关。
- Use it only for listings you have the right to reuse, and follow
  the platform's rules. 只采集你有权使用的商品，并遵守平台规则。
- Publishing is always confirmed by you in the browser; the tool
  fills forms, it does not bypass platform checks.
  发布始终由你在浏览器里确认，工具只填表，不绕过平台校验。

## License 许可证

MIT — see [LICENSE](LICENSE).
