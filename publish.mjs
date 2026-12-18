export const publishUrl = 'https://www.goofish.com/publish';
const editors = [
  '[id$="_desc"][contenteditable="true"]',
  '[contenteditable="true"][data-placeholder*="宝贝"]',
  'textarea[placeholder*="描述"]',
  '[contenteditable="true"][data-placeholder*="描述"]',
];
const priceFields = [
  'input[id="itemPriceDTO_priceInCent"]',
  'input[name="itemPriceDTO.priceInCent"]',
  'input[placeholder*="售价"]',
  'input[placeholder*="商品价格"]',
];
export const uploadedImageSelector = '[class^="imgList--"] [class^="preview-container--"] > img[src*="alicdn.com"]:not([src*="-tps-"])';

async function waitForUploadedImages(page, count) {
  return page.waitForFunction(({ selector, count }) => {
    const row = [...document.querySelectorAll('.ant-form-item')].find(item =>
      /^宝贝图片[*＊]?$/.test(item.querySelector('label')?.textContent.replace(/\s/g, '') || ''));
    if (/上传失败/.test(row?.innerText || '') || [...(row?.querySelectorAll('img') || [])].some(image => image.src.includes('tps-78-78'))) {
      return 'failed';
    }
    const photos = [...(row?.querySelectorAll(selector) || [])];
    return photos.length === count && photos.every(photo => photo.complete && photo.naturalWidth > 0) ? 'ready' : false;
  }, { selector: uploadedImageSelector, count }, { timeout: 25000 }).then(result => result.jsonValue(), () => 'timeout');
}

async function firstVisible(page, selectors) {
  for (const selector of selectors) {
    const field = page.locator(selector).filter({ visible: true });
    if (await field.count() === 1) return field;
  }
}

export async function fillDraft(page, draft) {
  await page.bringToFront();
  if (page.url().split(/[?#]/)[0] !== publishUrl) {
    await page.goto(publishUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  }

  try {
    await page.waitForFunction(
      ({ editors, priceFields }) => [...editors, ...priceFields].some(selector =>
        [...document.querySelectorAll(selector)].some(node => node.getClientRects().length)
      ),
      { editors, priceFields },
      { timeout: 9000 },
    );
  } catch {
    throw new Error('发布表单还没打开。请在工具打开的 Chrome 里登录，进入「发闲置」后再点一次填表。');
  }

  const verification = page.getByText(/^(?:拍摄脸部|请先登录|请完成安全验证)$/).filter({ visible: true });
  if (await verification.count()) throw new Error('请先在闲鱼窗口完成登录或账号验证。');

  const results = [];
  const description = await firstVisible(page, editors) ?? page.locator('.ant-form-item')
    .filter({ has: page.locator('label').filter({ hasText: /^\s*宝贝描述\s*[*＊]?\s*$/ }) })
    .locator('[contenteditable="true"]').filter({ visible: true });
  if (await description.count() === 1) {
    const tags = draft.tags?.length ? draft.tags.map(tag => '#' + tag).join(' ') : '';
    const text = [...new Set([draft.title, draft.description, draft.attributes, tags].filter(Boolean))].join('\n');
    await description.fill(text, { timeout: 4000 });
    results.push({ field: '描述', status: '已填写' });
  } else {
    results.push({ field: '描述', status: '请手动填写' });
  }

  let price = await firstVisible(page, priceFields);
  if (!price) {
    const salePrice = page.locator('.ant-form-item').filter({
      has: page.locator('label').filter({ hasText: /^\s*(?:价格|售价|一口价|商品价格)\s*[*＊]?\s*$/ }),
    }).locator('input:not([type="hidden"])').filter({ visible: true });
    if (await salePrice.count() === 1) price = salePrice;
  }
  if (price) {
    await price.fill(draft.price, { timeout: 4000 });
    await price.press('Tab');
    results.push({ field: '售价', status: '已填写' });
  } else {
    results.push({ field: '售价', status: '请手动填写' });
  }

  if (draft.originalPrice) {
    const original = page.locator('.ant-form-item').filter({
      has: page.locator('label').filter({ hasText: /^\s*原价\s*$/ }),
    }).locator('input:not([type="hidden"])').filter({ visible: true });
    if (await original.count() === 1) {
      await original.fill(draft.originalPrice, { timeout: 4000 });
      await original.press('Tab');
      results.push({ field: '原价', status: '已填写' });
    } else results.push({ field: '原价', status: '请手动填写' });
  }

  if (draft.files.length) {
    const imageItem = page.locator('.ant-form-item').filter({
      has: page.locator('label').filter({ hasText: /^\s*宝贝图片\s*[*＊]?\s*$/ }),
    });
    const labelled = imageItem.locator('input[type="file"]');
    const permitted = page.locator('input[type="file"][accept*="image" i], input[type="file"][accept*=".jpg" i], input[type="file"][accept*=".png" i]');
    const visible = permitted.filter({ visible: true });
    let uploader;
    if (await labelled.count() === 1) uploader = labelled;
    else if (await permitted.count() === 1) uploader = permitted;
    else if (await visible.count() === 1) uploader = visible;
    else {
      const unlabelledUploader = page.locator('.ant-upload input[type="file"]:not([accept]), .ant-upload input[type="file"][accept=""]');
      if (await unlabelledUploader.count() === 1) uploader = unlabelledUploader;
    }
    if (uploader) {
      const files = await uploader.getAttribute('multiple') === null ? draft.files.slice(0, 1) : draft.files;
      await uploader.setInputFiles(files, { timeout: 5000 });
      results.push({ field: '图片', status: `已交给闲鱼 ${files.length} 张，请核对上传结果` });
      if (files.length < draft.files.length) {
        results.push({ field: '其余图片', status: '请手动添加' });
      }
    } else {
      results.push({ field: '图片', status: '请手动上传' });
    }
  }
  return results;
}

export async function prepareListing(page, draft) {
  await page.goto(publishUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
  const result = await fillDraft(page, draft);
  if (result.length < 3 || result.some(field => /手动/.test(field.status))) throw new Error('表单字段没有填完整，请在闲鱼页面检查。');
  const uploads = await waitForUploadedImages(page, draft.files.length);
  if (uploads === 'failed') throw new Error('闲鱼提示有图片上传失败。');
  if (uploads !== 'ready') throw new Error('闲鱼未确认全部图片上传完成，请检查图片状态。');
  if (await page.getByText(/网页版暂不支持发布此分类/).filter({ visible: true }).count()) {
    throw new Error('该分类只支持在闲鱼 App 发布。请在「闲鱼网页」查看扫码入口。');
  }
  if (await page.getByText(/上传失败/).filter({ visible: true }).count()) {
    throw new Error('闲鱼提示有图片上传失败。');
  }
  const button = page.getByRole('button', { name: '发布', exact: true });
  if (await button.count() !== 1 || !await button.isEnabled()) throw new Error('发布按钮不可用，请检查必填字段。');
  return button;
}

export async function confirmListing(page, button) {
  const knownResult = page.waitForFunction(() => {
    if (location.pathname === '/item' && /^\d+$/.test(new URL(location.href).searchParams.get('id') || '')) return 'published';
    const visible = selector => [...document.querySelectorAll(selector)].filter(element => element.getClientRects().length);
    const messages = visible('[role="alert"], [role="dialog"], [class*="message-notice"], [class*="imgText"]').map(element => element.innerText.trim());
    if (messages.some(text => text === '发布成功')) return 'published';
    if (messages.some(text => /完成认证才可继续发布|拍摄脸部|请使用手机扫码进行认证/.test(text))) return 'verification';
    if (visible('.ant-form-item-explain-error').length) return 'validation';
    if (messages.some(text => /发布失败|网页版暂不支持发布此分类/.test(text))) return 'rejected';
    return null;
  }, undefined, { timeout: 28000 }).then(handle => handle.jsonValue(), () => 'uncertain');
  try {
    await button.click({ timeout: 5000 });
  } catch {
    return { status: 'uncertain', message: '点击发布后没有确认结果，请到闲鱼核对。' };
  }
  const outcome = await knownResult;
  if (outcome === 'published') return { status: 'published', message: '闲鱼确认发布成功。', url: new URL(page.url()).pathname === '/item' ? page.url() : '' };
  if (outcome === 'validation') return { status: 'blocked', message: '闲鱼要求补全表单，请查看右侧提示。' };
  if (outcome === 'rejected') return { status: 'blocked', message: '闲鱼未接受发布，请查看右侧提示。' };
  return { status: 'uncertain', message: outcome === 'verification'
    ? '闲鱼要求账号验证，请先核对这条有没有发布。'
    : '未收到闲鱼的成功提示，请核对结果。' };
}
