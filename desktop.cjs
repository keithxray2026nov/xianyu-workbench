const { app, BrowserWindow, WebContentsView } = require('electron');
const { join } = require('node:path');

const address = process.env.XIANYU_DESKTOP_ADDRESS;
const dataDir = process.env.XIANYU_DESKTOP_DATA;
app.setPath('userData', join(dataDir, 'electron'));
app.setName('闲鱼采集与上架');

let main;
let site;
let browserShown = false;
const collectors = new Map();

function layout() {
  if (!main || !site) return;
  const [width, height] = main.getContentSize();
  const left = 200;
  site.setBounds({ x: browserShown ? left : width, y: 0, width: Math.max(1, width - left), height });
}

process.on('message', command => {
  if (command === 'close') return app.quit();
  if (!main) return;
  if (command?.createCollector) {
    const key = command.createCollector;
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'persist:xianyu', backgroundThrottling: false },
    });
    main.contentView.addChildView(view);
    const [width, height] = main.getContentSize();
    view.setBounds({ x: width, y: 0, width, height });
    collectors.set(key, view);
    void view.webContents.loadURL('about:blank#xianyu-collect-' + key).catch(console.error);
    return;
  }
  if (command?.closeCollectors) {
    for (const view of collectors.values()) {
      main.contentView.removeChildView(view);
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
    collectors.clear();
    return;
  }
  if (command === 'reset-site') {
    if (!site || site.webContents.isDestroyed()) makeSite();
    else void site.webContents.loadURL('about:blank#xianyu-site').catch(console.error);
    return;
  }
  if (command === 'focus') { main.show(); main.focus(); return; }
  browserShown = command === 'show';
  layout();
});

app.whenReady().then(() => {
  main = new BrowserWindow({
    width: 1320,
    height: 890,
    minWidth: 900,
    minHeight: 620,
    title: '闲鱼采集与上架',
    autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  makeSite();
  main.on('resize', layout);
  main.on('closed', () => {
    if (site && !site.webContents.isDestroyed()) site.webContents.close();
    site = undefined;
    main = undefined;
    app.quit();
  });
  main.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  void main.loadURL(address).catch(console.error);
});

function makeSite() {
  if (site) main.contentView.removeChildView(site);
  site = new WebContentsView({
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, partition: 'persist:xianyu' },
  });
  main.contentView.addChildView(site);
  site.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\/(?:[^./]+\.)?(?:goofish|taobao)\.com(?:\/|$)/i.test(url)) {
      setImmediate(() => { if (site) void site.webContents.loadURL(url).catch(() => {}); });
    }
    return { action: 'deny' };
  });
  layout();
  void site.webContents.loadURL('about:blank#xianyu-site').catch(console.error);
}
