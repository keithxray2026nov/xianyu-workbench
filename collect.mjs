import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

export function itemLink(value) {
  const url = new URL(value.replace(/^https\\:\/\//, 'https://'));
  if (url.origin === 'https://m.tb.cn' && /^\/h\.[a-z0-9]+$/i.test(url.pathname)) {
    return { share: url.href };
  }
  if (url.protocol !== 'https:' || !['www.goofish.com', 'goofish.com'].includes(url.hostname)) {
    throw new Error('请使用闲鱼网页版商品或卖家链接（goofish.com）。');
  }
  const id = url.searchParams.get('id');
  if (url.pathname === '/item' && /^\d{5,24}$/.test(id ?? '')) {
    return { id, url: `https://www.goofish.com/item?id=${id}` };
  }
  const seller = url.searchParams.get('userId');
  if (url.pathname === '/personal' && /^\d{5,24}$/.test(seller ?? '')) {
    return { seller, url: `https://www.goofish.com/personal?userId=${seller}` };
  }
  throw new Error('链接需要是闲鱼网页版的商品 /item 或卖家 /personal 页面。');
}

export async function resolveSource(source) {
  if (!source.share) return source;
  const error = '短链接没有解析出闲鱼商品或店铺，请粘贴对应的闲鱼网页版链接。';
  const reply = await fetch(source.share, { redirect: 'manual', signal: AbortSignal.timeout(12000) });
  const location = reply.headers.get('location');
  const destination = location || (reply.ok && (await reply.text()).match(/\bvar\s+url\s*=\s*['"](https:\/\/(?:pages\.|www\.)?goofish\.com\/[^'"]+)['"]/)?.[1]);
  if (!destination) throw new Error(error);
  const target = new URL(destination);
  if (target.origin === 'https://pages.goofish.com' && target.pathname === '/sharexy') {
    const id = target.searchParams.get('userid') || target.searchParams.get('userId');
    if (target.searchParams.get('bft') === 'personal' && /^\d{5,24}$/.test(id ?? '')) {
      return itemLink('https://www.goofish.com/personal?userId=' + id);
    }
  }
  if (['https://www.goofish.com', 'https://goofish.com'].includes(target.origin)) return itemLink(target.href);
  throw new Error(error);
}

export async function sellerItems(page, source, maximum, checkpoint) {
  await page.goto(source.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.locator('a[href*="/item?"]').first().waitFor({ timeout: 12000 }).catch(() => {});
  if (await page.getByText(/^(?:非法访问|安全验证|拍摄脸部|访问受限)$/).filter({ visible: true }).count()) {
    throw new Error('闲鱼限制了当前页面访问，请在「闲鱼网页」中检查登录或验证提示。');
  }
  const items = new Map();
  let unchanged = 0;
  while (unchanged < 3 && (!maximum || items.size < maximum) && await checkpoint()) {
    const before = items.size;
    const links = await page.locator('a[href*="/item?"]').evaluateAll(nodes => nodes.map(node => node.href));
    for (const href of links) {
      try {
        const item = itemLink(href);
        if (item.id) items.set(item.id, item);
      } catch {
        continue;
      }
    }
    unchanged = before === items.size ? unchanged + 1 : 0;
    if (maximum && items.size >= maximum) break;
    await page.mouse.wheel(0, 1350);
    await new Promise(resolve => setTimeout(resolve, 700));
  }
  return [...items.values()].slice(0, maximum || undefined);
}

export async function collectItem(page, item, folder) {
  try {
    await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  } catch (error) {
    if (!/interrupted by another navigation|net::ERR_ABORTED/.test(error.message)) throw error;
    await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 5000 });
    await page.goto(item.url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  }
  await page.waitForFunction(() => {
    const hasDetails = document.querySelector('[class^="desc--"], [itemprop="description"]')
      && document.querySelector('[class^="price--"], [itemprop="price"]')
      && document.querySelector('[class^="item-main-window--"] img[src], [class^="item-main-window--"] video');
    return hasDetails || /非法访问|拍摄脸部|网络不见了/.test(document.body?.innerText ?? '');
  }, undefined, { timeout: 14000 }).catch(() => {});
  const details = await page.evaluate(() => {
    const clean = text => (text ?? '').replace(/_闲鱼$/, '').trim();
    const meta = property => document.querySelector(`meta[property="${property}"]`)?.content;
    const text = selectors => {
      for (const selector of selectors) {
        const element = document.querySelector(selector);
        const value = clean(element?.innerText ?? element?.getAttribute('content'));
        if (value) return value;
      }
      return '';
    };
    const title = clean(meta('og:title')) || clean(document.title);
    const description = text(['[itemprop="description"]', '[class*="desc--"]', '[class*="itemDesc"]'])
      || clean(meta('og:description'));
    const amount = value => value.replace(/[,\s]/g, '').match(/\d+(?:\.\d{1,2})?/)?.[0] ?? '';
    const priceNode = document.querySelector('[class^="item-main-info--"] [class^="price--"], [itemprop="price"], [class^="price--"]');
    const priceText = clean(priceNode?.getAttribute('content') || priceNode?.innerText);
    const price = /^[¥￥]?\s*\d[\d,]*(?:\.\d{1,2})?$/.test(priceText) ? amount(priceText) : '';
    const priceRow = priceNode?.parentElement;
    const priceLabel = clean(priceRow?.querySelector('[class^="fans--"]')?.innerText);
    const shipping = clean(priceRow?.querySelector('[class^="post--"]')?.innerText);
    const originalNode = priceRow?.querySelector('[class^="origin--"], del, s, [class*="originalPrice"], [class*="originPrice"]')
      || [...(priceRow?.querySelectorAll('span,div') || [])].find(node =>
        !node.childElementCount && /^(?:原价\s*[:：]?\s*[¥￥]?\s*\d|[¥￥]?\s*\d)/.test(node.innerText)
        && getComputedStyle(node).textDecorationLine.includes('line-through'));
    const originalPrice = amount(originalNode?.innerText || '');
    const attributes = [...document.querySelectorAll('[class^="labels--"] > [class^="item--"]')]
      .flatMap(row => {
        const label = row.querySelector('[class^="label--"]')?.textContent?.trim();
        const value = row.querySelector('[class^="value--"]')?.textContent?.trim();
        return label && value ? [`${label}：${value}`] : [];
      }).join('\n');
    const tags = [...document.querySelectorAll('[class*="itemTag--"]')]
      .map(node => clean(node.innerText)).filter(tag => tag && tag.length <= 30).slice(0, 12);
    const images = [...document.querySelectorAll('[class^="item-main-window--"] img[src]')]
      .map(image => ({ url: image.currentSrc || image.src, width: image.naturalWidth }));
    const error = /非法访问|安全验证|拍摄脸部|网络不见了/.exec(document.body.innerText)?.[0];
    return { id: new URL(location.href).searchParams.get('id'), title, description, price, priceLabel, originalPrice, shipping, attributes, tags, images, error };
  });
  const generic = /^(?:闲鱼|闲鱼\s*[-–]|登录|安全验证|访问受限|抱歉|宝贝不存在)/;
  if (details.error) throw new Error(`闲鱼页面提示「${details.error}」。`);
  if (details.id !== item.id) throw new Error('网页已跳到另一商品，本次采集未写入。');
  if (!details.title || generic.test(details.title)) throw new Error('没有读到商品标题，请检查商品页面。');
  if (!details.description || !details.price) throw new Error(`商品页面缺少${[!details.description && '文案', !details.price && '价格'].filter(Boolean).join('和')}。`);

  const links = new Map();
  for (const image of details.images) {
    try {
      const url = new URL(image.url, item.url);
      if (url.protocol !== 'https:' || !/(?:^|\.)(?:alicdn\.com|tbcdn\.cn)$/.test(url.hostname)) continue;
      if (!/\/(?:imgextra|bao\/uploaded|i[1-4])\//i.test(url.pathname)) continue;
      const key = url.origin + url.pathname.replace(/\.(jpe?g|png|webp)(?:_.*)$/i, '.$1');
      if (!links.has(key) || links.get(key).width < image.width) links.set(key, { url: url.href, width: image.width });
    } catch {
      continue;
    }
  }
  const target = join(folder, item.id);
  await mkdir(target, { recursive: true });
  const images = [];
  for (const { url } of links.values()) {
    try {
      const reply = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(10000), headers: { referer: item.url } });
      const type = reply.headers.get('content-type')?.split(';')[0];
      const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' }[type];
      if (!reply.ok || !ext) {
        await reply.body?.cancel();
        continue;
      }
      const name = `image-${images.length + 1}.${ext}`;
      await writeFile(join(target, name), Buffer.from(await reply.arrayBuffer()));
      images.push(name);
    } catch {
      continue;
    }
  }
  const info = { id: item.id, url: item.url, title: details.title, description: details.description, price: details.price,
    priceLabel: details.priceLabel, originalPrice: details.originalPrice, shipping: details.shipping, attributes: details.attributes,
    tags: details.tags, images, expectedImages: links.size };
  await writeFile(join(target, 'info.json'), JSON.stringify(info, null, 2));
  return info;
}

export async function savedItems(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  const result = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d{5,24}$/.test(entry.name)) continue;
    try {
      result.push(JSON.parse(await readFile(join(folder, entry.name, 'info.json'), 'utf8')));
    } catch {
      continue;
    }
  }
  return result.reverse();
}
