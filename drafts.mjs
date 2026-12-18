import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';

const imageTypes = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
export const isDraftId = value => /^[0-9a-f-]{36}$/.test(value);

export async function readDraftForm(form, collection, drafts) {
  const id = String(form.get('draftId') ?? '');
  const title = String(form.get('title') ?? '').trim();
  const description = String(form.get('description') ?? '').replace(/\r\n/g, '\n').trim();
  const price = String(form.get('price') ?? '').trim();
  const originalPrice = String(form.get('originalPrice') ?? '').trim();
  const attributes = String(form.get('attributes') ?? '').replace(/\r\n/g, '\n').trim();
  const source = String(form.get('item') ?? '');
  const clearImages = form.get('clearImages') === 'yes';
  const tags = String(form.get('tags') ?? '').split(/[,，\n]/).map(tag => tag.trim()).filter(Boolean);
  if (tags.length > 12 || tags.some(tag => tag.length > 30)) throw new Error('标签最多 12 个，每个不超过 30 字。');
  if (id && !isDraftId(id)) throw new Error('草稿编号无效。');
  if (!description && !title) throw new Error('请填写商品文案或标题。');
  if ([price, originalPrice].some(value => value && (!/^\d{1,8}(?:\.\d{1,2})?$/.test(value) || Number(value) <= 0))) {
    throw new Error('售价和原价须为大于 0 的金额，最多两位小数。');
  }
  if (source && !/^\d{5,24}$/.test(source)) throw new Error('商品编号无效。');

  const files = [];
  const selected = form.getAll('photos');
  if (selected.length > 9) throw new Error('图片最多选 9 张。');
  for (const file of selected) {
    if (typeof file === 'string' || !file.size) continue;
    const name = basename(file.name);
    const mimeType = imageTypes[extname(name).toLowerCase()];
    if (!mimeType || file.size > 10 * 1024 * 1024) throw new Error('请使用 JPG、PNG、WebP 或 GIF 图片，每张最大 10 MB。');
    files.push({ name, mimeType, buffer: Buffer.from(await file.arrayBuffer()) });
  }

  const previous = id ? JSON.parse(await readFile(join(drafts, id, 'draft.json'), 'utf8')) : null;
  if (!files.length && !clearImages) {
    if (previous && (!source || previous.source === source)) {
      for (const name of previous.images) files.push(join(drafts, id, name));
    } else if (source) {
      const info = JSON.parse(await readFile(join(collection, source, 'info.json'), 'utf8'));
      for (const name of info.images) {
        if (/^image-\d+\.(jpg|png|webp|gif)$/.test(name)) files.push(join(collection, source, name));
      }
    }
  }
  return { id, title, description, price, originalPrice, attributes, source, tags, files, previous,
    imagesEdited: clearImages || selected.some(file => typeof file !== 'string' && file.size > 0) };
}

export async function saveDraft(folder, entry) {
  const id = entry.id || randomUUID();
  const target = join(folder, id);
  await mkdir(target, { recursive: true });
  const revision = randomUUID();
  const images = [];
  for (const file of entry.files) {
    if (typeof file === 'string' && entry.previous?.images.includes(basename(file))) {
      images.push(basename(file));
      continue;
    }
    const extension = extname(typeof file === 'string' ? file : file.name).toLowerCase();
    const name = `${revision}-${images.length + 1}${extension}`;
    await writeFile(join(target, name), typeof file === 'string' ? await readFile(file) : file.buffer);
    images.push(name);
  }
  const { title, description, price, originalPrice, attributes, source, tags } = entry;
  const saved = { id, title, description, price, priceLabel: entry.priceLabel ?? entry.previous?.priceLabel,
    shipping: entry.shipping ?? entry.previous?.shipping,
    originalPrice, attributes, source, tags, images, imagesEdited: entry.imagesEdited || entry.previous?.imagesEdited || undefined,
    updated: new Date().toISOString(), publication: entry.previous?.publication };
  const temp = join(target, `${revision}.tmp`);
  await writeFile(temp, JSON.stringify(saved, null, 2));
  await rename(temp, join(target, 'draft.json'));
  for (const name of entry.previous?.images ?? []) {
    if (!images.includes(name)) await rm(join(target, name), { force: true }).catch(() => {});
  }
  return saved;
}

export async function collectedToDraft(folder, collection, item) {
  const raw = createHash('sha256').update('goofish:' + item.id).digest('hex');
  const id = `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20, 32)}`;
  let previous;
  try {
    previous = JSON.parse(await readFile(join(folder, id, 'draft.json'), 'utf8'));
    if (previous.publication) return false;
    const canRestoreImages = !previous.images.length && item.images.length && !previous.imagesEdited;
    if (!canRestoreImages && (!item.shipping || previous.shipping)) return false;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const values = previous ? { ...previous, priceLabel: previous.priceLabel || item.priceLabel,
    originalPrice: previous.originalPrice || item.originalPrice, shipping: previous.shipping || item.shipping,
    attributes: previous.attributes || item.attributes } : item;
  const useExisting = previous && (previous.images.length || previous.imagesEdited);
  const files = useExisting ? previous.images.map(name => join(folder, id, name))
    : item.images.map(name => join(collection, item.id, name));
  await saveDraft(folder, { ...values, id, previous,
    source: item.id, tags: values.tags || [], files });
  return true;
}

export async function preparePublication(folder, id) {
  if (!isDraftId(id)) throw new Error('商品编号无效。');
  const saved = JSON.parse(await readFile(join(folder, id, 'draft.json'), 'utf8'));
  if (['published', 'uncertain'].includes(saved.publication?.status)) {
    throw new Error('这条商品已发布或需核对发布结果。');
  }
  if (!(Number(saved.price) > 0) || !saved.images.length) throw new Error('请补齐售价和至少一张图片。');
  return { ...saved, files: saved.images.map(name => join(folder, id, name)) };
}

export async function setPublication(folder, draft, status, message, url) {
  const target = join(folder, draft.id);
  const saved = JSON.parse(await readFile(join(target, 'draft.json'), 'utf8'));
  saved.publication = { status, message, url, at: new Date().toISOString() };
  const temp = join(target, randomUUID() + '.tmp');
  await writeFile(temp, JSON.stringify(saved, null, 2));
  await rename(temp, join(target, 'draft.json'));
}
export async function listDrafts(folder) {
  const entries = await readdir(folder);
  const result = [];
  for (const id of entries.filter(isDraftId)) {
    try {
      result.push(JSON.parse(await readFile(join(folder, id, 'draft.json'), 'utf8')));
    } catch {
      continue;
    }
  }
  return result.sort((a, b) => b.updated.localeCompare(a.updated));
}
