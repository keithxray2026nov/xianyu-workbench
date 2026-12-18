const one = selector => document.querySelector(selector);
const all = selector => [...document.querySelectorAll(selector)];
const draft = one('#draft');
const itemSelect = one('#item');
const editor = one('#editor');
const draftId = one('#draft-id');
const photos = one('#photos');
let items = [];
let drafts = [];
const selected = new Set();
let queueActive = false;
let activeTab = 'publish';
let oldState;
let productFilter = 'all';
const gallery = one('#gallery');
let galleryItem;
let galleryIndex = 0;

async function api(path, body, method = 'POST') {
  const options = { method };
  if (body instanceof FormData) options.body = body;
  else if (body) {
    options.body = JSON.stringify(body);
    options.headers = { 'Content-Type': 'application/json' };
  }
  const response = await fetch(`/api/${path}`, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '请求失败');
  return result;
}

function show(target, text, error = false) {
  target.hidden = false;
  target.textContent = text;
  target.classList.toggle('error', error);
}

function listInto(list, messages) {
  list.replaceChildren(...messages.map(message => {
    const row = document.createElement('li');
    row.textContent = message;
    return row;
  }));
  list.hidden = !messages.length;
}

async function loadItems() {
  const selected = itemSelect.value;
  items = await api('items', null, 'GET');
  const options = items.map(item => new Option(item.title || item.id, item.id));
  itemSelect.replaceChildren(new Option('手动填写', ''), ...options);
  if (items.some(item => item.id === selected)) itemSelect.value = selected;
}

async function loadDrafts() {
  drafts = await api('drafts', null, 'GET');
  renderProducts();
}

function draftPhoto(item, name, index) {
  const image = document.createElement('img');
  image.src = `/api/draft-image/${item.id}/${encodeURIComponent(name)}`;
  image.alt = `商品图片 ${index + 1}`;
  image.loading = 'lazy';
  return image;
}

function photoButton(item, index, className) {
  const button = element('button', '', className);
  button.setAttribute('aria-label', `查看第 ${index + 1} 张图片，共 ${item.images.length} 张`);
  const image = draftPhoto(item, item.images[index], index);
  image.addEventListener('error', () => {
    image.hidden = true;
    button.append(element('span', '图片无法读取', 'photo-error'));
  }, { once: true });
  button.append(image);
  button.addEventListener('click', () => openGallery(item, index));
  return button;
}

function renderGallery() {
  const photo = one('#gallery-image');
  const error = one('#gallery-error');
  error.hidden = true;
  photo.hidden = false;
  const source = draftPhoto(galleryItem, galleryItem.images[galleryIndex], galleryIndex);
  photo.alt = source.alt;
  photo.src = source.src;
  one('#gallery-count').textContent = `${galleryIndex + 1} / ${galleryItem.images.length}`;
  one('#gallery-prev').disabled = galleryIndex === 0;
  one('#gallery-next').disabled = galleryIndex === galleryItem.images.length - 1;
  for (const button of all('#gallery-thumbs button')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.index) === galleryIndex));
  }
}

function openGallery(item, index) {
  galleryItem = item;
  galleryIndex = index;
  one('#gallery-title').textContent = item.title || '商品图片';
  one('#gallery-thumbs').replaceChildren(...item.images.map((name, i) => {
    const button = element('button', '', 'gallery-thumb');
    button.dataset.index = i;
    button.setAttribute('aria-label', `第 ${i + 1} 张图片`);
    button.append(draftPhoto(item, name, i));
    button.addEventListener('click', () => { galleryIndex = i; renderGallery(); });
    return button;
  }));
  renderGallery();
  gallery.showModal();
}

function moveGallery(step) {
  const next = galleryIndex + step;
  if (next < 0 || next >= galleryItem.images.length) return;
  galleryIndex = next;
  renderGallery();
}
one('#gallery-prev').addEventListener('click', () => moveGallery(-1));
one('#gallery-next').addEventListener('click', () => moveGallery(1));
one('#close-gallery').addEventListener('click', () => gallery.close());
one('#gallery-image').addEventListener('error', () => {
  one('#gallery-image').hidden = true;
  one('#gallery-error').hidden = false;
});
gallery.addEventListener('keydown', event => {
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    moveGallery(event.key === 'ArrowLeft' ? -1 : 1);
  }
});

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  if (tag === 'button') node.type = 'button';
  return node;
}

function canPublish(item) {
  return Number(item.price) > 0 && item.images.length && !['published', 'uncertain'].includes(item.publication?.status);
}

function visibleProducts() {
  const query = one('#product-search').value.trim().toLocaleLowerCase();
  return drafts.filter(item => {
    const status = item.publication?.status;
    if (productFilter === 'published' && status !== 'published') return false;
    if (productFilter === 'ready' && !canPublish(item)) return false;
    if (productFilter === 'missing' && (canPublish(item) || status === 'published')) return false;
    return !query || [item.title, item.description, item.attributes, ...(item.tags || [])]
      .some(value => value?.toLocaleLowerCase().includes(query));
  });
}

function syncSelection() {
  const visible = visibleProducts().filter(canPublish);
  const select = one('#select-all');
  for (const id of selected) if (!visible.some(item => item.id === id)) selected.delete(id);
  select.checked = visible.length > 0 && visible.every(item => selected.has(item.id));
  select.indeterminate = !select.checked && visible.some(item => selected.has(item.id));
  select.disabled = queueActive || !visible.length;
  one('#selected-count').textContent = `已选 ${selected.size} 条`;
  one('#publish-selected').disabled = queueActive || !selected.size;
  one('#stop-queue').hidden = !queueActive;
  one('#new-draft').disabled = queueActive;
  one('#collect-start').disabled = queueActive || Boolean(oldState && oldState !== 'idle');
  for (const row of all('.product')) {
    const checkbox = row.querySelector('input');
    checkbox.checked = selected.has(row.dataset.id);
    row.classList.toggle('selected', checkbox.checked);
  }
}

function renderProducts() {
  const products = one('#products');
  const visible = visibleProducts();
  products.replaceChildren(...visible.map(item => {
    const title = item.title || item.description.slice(0, 44);
    const row = element('article', '', 'product');
    row.dataset.id = item.id;
    const selection = element('label', '', 'selection');
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.setAttribute('aria-label', `选择 ${title}`);
    checkbox.disabled = queueActive || !canPublish(item);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selected.add(item.id);
      else selected.delete(item.id);
      syncSelection();
    });
    selection.append(checkbox);
    const center = element('div');
    const meta = element('div', '', 'product-meta');
    const status = item.publication?.status;
    const label = { published: '已发布', uncertain: '需核对结果', blocked: '发布暂停' }[status] || (canPublish(item) ? '待发布'
      : !item.images.length && item.price ? '缺图片' : item.images.length ? '待定价' : '待补资料');
    const price = element('div', '', 'product-price');
    if (item.priceLabel) price.append(element('span', item.priceLabel, 'price-label'));
    price.append(element('strong', item.price ? `¥${item.price}` : '待定价'));
    meta.append(price, element('span', label, `product-state ${canPublish(item) ? 'ready' : status === 'published' ? 'complete' : 'pending'}`));
    if (item.originalPrice) meta.append(element('span', `原价 ¥${item.originalPrice}`, 'old-price'));
    if (item.shipping) meta.append(element('span', item.shipping));
    if (item.tags?.length) meta.append(element('span', item.tags.map(tag => '#' + tag).join(' ')));
    center.append(element('h2', title), meta, element('p', item.description, 'description'));
    if (item.attributes) {
      const specs = element('div', '', 'product-specs');
      specs.append(...item.attributes.split('\n').filter(Boolean).map(text => element('span', text)));
      center.append(specs);
    }
    if (item.publication?.message) center.append(element('p', item.publication.message, 'hint'));
    const side = element('div', '', 'product-right');
    const images = element('div', '', 'product-gallery');
    if (item.images.length) {
      const cover = photoButton(item, 0, 'product-cover');
      cover.append(element('span', `${item.images.length} 张`, 'photo-count'));
      images.append(cover);
      if (item.images.length > 1) {
        const thumbnails = element('div', '', 'product-thumbs');
        for (let index = 1; index < Math.min(item.images.length, 4); index++) {
          thumbnails.append(photoButton(item, index, 'gallery-thumb'));
        }
        images.append(thumbnails);
      }
    } else images.append(element('div', '暂无图片', 'photo-empty'));
    const actions = element('div', '', 'actions');
    const edit = element('button', '编辑');
    edit.disabled = queueActive;
    edit.addEventListener('click', () => {
      showDraft(item);
      one('#publish-status').hidden = true;
      listInto(one('#fill-results'), []);
      editor.showModal();
    });
    const publish = element('button', '发布', 'publish-action');
    publish.disabled = queueActive || !canPublish(item);
    publish.addEventListener('click', () => startQueue([item.id]));
    actions.append(edit, publish);
    if (status === 'uncertain') {
      const retry = element('button', '核对后重试');
      retry.disabled = queueActive;
      retry.addEventListener('click', async () => {
        if (!confirm('请先到闲鱼确认这条商品没有发布。确认后允许重新发布？')) return;
        try { await api('publication-reset', { id: item.id }); await loadDrafts(); }
        catch (error) { show(one('#queue-status'), error.message, true); }
      });
      actions.append(retry);
    }
    side.append(images, actions);
    row.append(selection, center, side);
    return row;
  }));
  if (!visible.length) products.append(element('p', drafts.length ? '没有符合当前筛选的商品。' : '还没有商品。可从「采集」保存商品，或点「新建商品」录入。', 'empty'));
  syncSelection();
}
one('#product-search').addEventListener('input', renderProducts);
for (const button of all('[data-filter]')) {
  button.addEventListener('click', () => {
    productFilter = button.dataset.filter;
    for (const filter of all('[data-filter]')) filter.setAttribute('aria-pressed', String(filter === button));
    renderProducts();
  });
}

function showDraft(item) {
  draftId.value = item.id;
  one('#editor-title').textContent = '编辑商品';
  one('#editor-import').open = false;
  itemSelect.value = items.some(source => source.id === item.source) ? item.source : '';
  photos.value = '';
  draft.elements.clearImages.checked = false;
  useItem(item);
  const photosList = one('#draft-images');
  photosList.replaceChildren(...item.images.map((_, index) => photoButton(item, index, 'gallery-thumb')));
  photosList.hidden = !item.images.length;
  one('#editor-no-photos').hidden = Boolean(item.images.length);
  one('#editor-photo-count').textContent = item.images.length ? `${item.images.length} 张` : '';
  one('#clear-images-label').hidden = !item.images.length;
}

function useItem(item) {
  const title = item.title ?? item.name ?? '';
  const text = item.description || item.desc || item.content || '';
  const rawPrice = item.price?.value ?? item.price ?? item.salePrice ?? '';
  one('#title').value = typeof title === 'string' ? title : '';
  one('#description').value = typeof text === 'string' ? text : '';
  one('#price').value = String(rawPrice).replace(/[¥￥，,\s]/g, '');
  one('#original-price').value = item.originalPrice || '';
  one('#attributes').value = item.attributes || '';
  one('#tags').value = Array.isArray(item.tags) ? item.tags.join('，') : '';
}

one('#new-draft').addEventListener('click', () => {
  draft.reset();
  draftId.value = '';
  one('#editor-title').textContent = '新建商品';
  one('#editor-import').open = false;
  one('#draft-images').hidden = true;
  one('#editor-no-photos').hidden = false;
  one('#editor-photo-count').textContent = '';
  one('#clear-images-label').hidden = true;
  listInto(one('#fill-results'), []);
  one('#publish-status').hidden = true;
  editor.showModal();
  one('#title').focus();
});
one('#close-editor').addEventListener('click', () => editor.close());

async function showTab(name) {
  const previous = activeTab;
  activeTab = name;
  for (const tab of all('[data-tab]')) {
    const current = tab.dataset.tab === name;
    tab.setAttribute('aria-pressed', String(current));
    document.getElementById(tab.dataset.tab).hidden = !current;
    if (current) one('#view-title').textContent = tab.textContent;
  }
  if (name === 'website') {
    const status = one('#website-status');
    show(status, '正在打开闲鱼网页…');
    try {
      const result = await api('browser-show');
      show(status, result.embedded ? '闲鱼网页已打开。' : '闲鱼已在独立浏览器中打开。');
      if (activeTab !== 'website') await api('browser-hide');
    } catch (error) { show(status, error.message, true); }
  } else if (previous === 'website') {
    await api('browser-hide').catch(() => {});
  }
}
for (const button of all('[data-tab]')) button.addEventListener('click', () => {
  if (activeTab !== button.dataset.tab || (activeTab === 'website' && one('#website-status').classList.contains('error'))) {
    void showTab(button.dataset.tab);
  }
});

itemSelect.addEventListener('change', () => {
  const found = items.find(item => item.id === itemSelect.value);
  if (found) {
    photos.value = '';
    useItem(found);
    show(one('#publish-status'), `已载入商品资料和 ${found.images.length} 张采集图。`);
  }
});

one('#import').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const item = JSON.parse(await file.text());
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('商品资料格式无效。');
    draftId.value = '';
    itemSelect.value = '';
    photos.value = '';
    one('#draft-images').hidden = true;
    one('#editor-no-photos').hidden = false;
    one('#editor-photo-count').textContent = '';
    one('#clear-images-label').hidden = true;
    draft.elements.clearImages.checked = false;
    useItem(item);
    show(one('#publish-status'), '已载入文案和价格。请从本地选取对应图片。');
  } catch {
    show(one('#publish-status'), '读取商品资料失败，请选择有效的 info.json。', true);
  }
});

async function publishAction(action, data) {
  const buttons = [one('#fill'), one('#save-draft')];
  const status = one('#publish-status');
  buttons.forEach(button => { button.disabled = true; });
  listInto(one('#fill-results'), []);
  const messages = { drafts: '正在保存商品…', fill: '正在填写闲鱼发布页…' };
  show(status, messages[action]);
  try {
    const returnValue = await api(action, data);
    if (action === 'drafts') {
      await loadDrafts();
      showDraft(returnValue);
      show(status, '已保存商品。');
      editor.close();
      show(one('#queue-status'), '已保存商品。');
    } else if (action === 'fill') {
      listInto(one('#fill-results'), returnValue.results.map(result => `${result.field} · ${result.status}`));
      show(status, '填表操作结束。请在闲鱼核对填写和上传结果。');
      if (returnValue.results.every(field => !field.status.includes('手动'))) {
        editor.close();
        void showTab('website');
      }
    }
  } catch (error) {
    show(status, error.message, true);
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
}

one('#fill').addEventListener('click', () => {
  if (draft.reportValidity()) void publishAction('fill', new FormData(draft));
});
draft.addEventListener('submit', event => {
  event.preventDefault();
  void publishAction('drafts', new FormData(draft));
});

async function renderQueue(state) {
  const changed = queueActive !== state.active;
  queueActive = state.active;
  if (state.message) show(one('#queue-status'), `${state.current}/${state.total} · ${state.message}`);
  if (changed || state.active) await loadDrafts();
}

async function startQueue(ids) {
  if (!ids.length || queueActive) return;
  if (!confirm(`确认向闲鱼发布这 ${ids.length} 条商品？会逐条提交，遇到问题时暂停。`)) return;
  try {
    const state = await api('queue', { ids });
    selected.clear();
    await renderQueue(state);
  } catch (error) {
    show(one('#queue-status'), error.message, true);
  }
}
one('#select-all').addEventListener('change', event => {
  for (const item of visibleProducts().filter(canPublish)) {
    if (event.target.checked) selected.add(item.id);
    else selected.delete(item.id);
  }
  syncSelection();
});
one('#publish-selected').addEventListener('click', () => startQueue(drafts.filter(item => selected.has(item.id)).map(item => item.id)));
one('#stop-queue').addEventListener('click', async () => {
  await api('queue-stop');
  show(one('#queue-status'), '正在停止，已提交的商品仍会等待结果。');
});

one('#quit').addEventListener('click', () => {
  if (confirm('退出工具会关掉内置浏览器。已保存的本机草稿会保留。')) void api('close').catch(() => {});
});

function renderState(state) {
  const labels = { idle: '等待采集', running: '正在采集', paused: '已暂停', stopping: '正在停止' };
  show(one('#collect-status'), state.total ? `${labels[state.status]} · ${state.current}/${state.total}` : labels[state.status]);
  one('#collect-start').disabled = state.status !== 'idle' || queueActive;
  for (const button of all('[data-collect-action]')) {
    button.disabled = !({ pause: ['running'], resume: ['paused'], stop: ['running', 'paused'] })[button.dataset.collectAction].includes(state.status);
  }
  listInto(one('#logs'), state.logs);
  if (state.status === 'idle' && oldState && oldState !== 'idle') {
    void loadItems().catch(() => {});
    void loadDrafts().catch(() => {});
  }
  oldState = state.status;
}

one('#collect-form').addEventListener('submit', async event => {
  event.preventDefault();
  const urls = one('#links').value.split(/\s+/).filter(Boolean);
  try {
    const state = await api('collect', { urls, limit: Number(one('#limit').value) });
    renderState(state);
  } catch (error) {
    show(one('#collect-status'), error.message, true);
  }
});

for (const button of all('[data-collect-action]')) {
  button.addEventListener('click', async () => {
    try {
      renderState(await api(button.dataset.collectAction));
    } catch (error) {
      show(one('#collect-status'), error.message, true);
    }
  });
}

one('#open-folder').addEventListener('click', () => {
  void api('folder').catch(error => show(one('#collect-status'), error.message, true));
});

async function refresh() {
  try {
    const state = await api('state', null, 'GET');
    if (state.status !== 'idle' || oldState !== 'idle') renderState(state);
    const queue = await api('queue', null, 'GET');
    if (queue.active || queueActive) await renderQueue(queue);
  } catch {
    show(one('#collect-status'), '本地服务未连接，请从桌面重新启动。', true);
    oldState = undefined;
  } finally {
    setTimeout(refresh, 1000);
  }
}
void loadItems().catch(() => {});
void loadDrafts().catch(() => {});
void refresh();
