let items = [];
let currentTab = 'all';
let editingItemId = null;
let db = null;                 // Supabase client, created once the library loads
let pendingImageUrl = null;    // thumbnail captured during a URL import
let loaded = false;            // false until the first list arrives, so an empty list isn't shown too early

// ---------------------------------------------------------------
// Startup: load the Supabase library, THEN create the client.
// ---------------------------------------------------------------
// The library is a local copy pinned by its hash (the same file as Records), so a
// public file host can't swap it.
const sbScript = document.createElement('script');
sbScript.src = 'lib/supabase-2.121.0.js';
sbScript.integrity = 'sha384-8iyj9fdzaHyaEbnrpV+/XO7DfQDpyCLUCXjvf8ZUSCdo2V6Tl2aFEkgp+PKsaN+p';
sbScript.onload = () => {
  try {
    // Signed in for this tab only: TRI, Wishlist and Gifts share one account on one web
    // address, and all of them keep the sign-in in the tab, never in lasting storage.
    try { localStorage.removeItem('sb-tomzrvnvdywpffzjiesd-auth-token'); } catch (e) {}
    db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { auth: { storage: window.sessionStorage } });
  } catch (e) {
    showMessage('Could not connect to the database: ' + e.message, 'error');
    return;
  }
  startAuth();
};
sbScript.onerror = () => showMessage('Could not load the Supabase library.', 'error');
document.head.appendChild(sbScript);

// ---------------------------------------------------------------
// Sign-in. The database only answers to your account, so nothing
// loads until you're logged in. The sign-in lasts until the tab is closed.
// ---------------------------------------------------------------
let currentUserId = null;
const APP_URL = window.location.origin + window.location.pathname;

async function startAuth() {
  const { data: { session } } = await db.auth.getSession();
  setUser(session ? session.user : null);
  db.auth.onAuthStateChange((event, s) => {
    setUser(s ? s.user : null);
    if (event === 'PASSWORD_RECOVERY') setTimeout(setNewPassword, 300);
  });

  document.getElementById('authSignIn').onclick = signIn;
  document.getElementById('authPassword').onkeydown = (e) => { if (e.key === 'Enter') signIn(); };
  document.getElementById('authForgot').onclick = async () => {
    const email = document.getElementById('authEmail').value.trim();
    const err = document.getElementById('authErr');
    if (!email) { err.textContent = 'Enter your email above first.'; return; }
    const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo: APP_URL });
    err.textContent = error ? error.message : 'Check your email for a reset link. Open it on this device.';
  };
}

function setUser(user) {
  const newId = user ? user.id : null;
  const changed = newId !== currentUserId;
  currentUserId = newId;
  document.getElementById('authScreen').hidden = !!user;
  document.getElementById('app').hidden = !user;
  if (user && changed) {
    loadItems();
    handleSharedUrl();   // the Shortcut's ?url= waits here until you've signed in
  }
  if (!user) { items = []; loaded = false; }
}

async function signIn() {
  const err = document.getElementById('authErr');
  err.textContent = '';
  const email = document.getElementById('authEmail').value.trim();
  const password = document.getElementById('authPassword').value;
  if (!email || !password) { err.textContent = 'Enter your email and password.'; return; }
  const { error } = await db.auth.signInWithPassword({ email, password });
  if (error) err.textContent = error.message;
}

async function signOut() {
  toggleMenu(false);
  await db.auth.signOut();
}

async function setNewPassword() {
  for (;;) {
    const pw = prompt('Choose a new password (at least 8 characters):');
    if (pw == null) return;
    if (pw.length < 8) { alert('At least 8 characters, please.'); continue; }
    const { error } = await db.auth.updateUser({ password: pw });
    if (error) { alert("Couldn't update: " + error.message); continue; }
    showMessage('Password updated', 'success');
    return;
  }
}

// ---------------------------------------------------------------
// View-only share links
// ---------------------------------------------------------------
const SHARE_PAGE = APP_URL.replace(/index\.html$/, '').replace(/\/?$/, '/') + 'share.html';

function shareLink(token) {
  return SHARE_PAGE + '?t=' + token;
}

async function toggleShareModal() {
  toggleMenu(false);
  if (toggleDialog('shareModal')) loadShares();
}

let shares = [];

async function loadShares() {
  const list = document.getElementById('shareList');
  const { data, error } = await db
    .from('wishlist_shares')
    .select('id,label,token,max_price,created_at')
    .order('created_at', { ascending: false });
  if (error) {
    document.getElementById('shareMessage').innerHTML = '<div class="error">' + escapeHtml(error.message) + '</div>';
    return;
  }
  shares = data;
  if (!data.length) {
    list.innerHTML = '<li class="share-empty">No links yet.</li>';
    return;
  }
  list.innerHTML = data.map(s => `
    <li class="share-row">
      <div class="who">
        <strong>${escapeHtml(s.label)}</strong>
        <span>Up to €${Number(s.max_price).toFixed(0)}, made ${new Date(s.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
      </div>
      <button class="text" onclick="copyShare('${s.token}')">Copy link</button>
      <button class="text danger" onclick="deleteShare('${s.id}')">Delete</button>
    </li>`).join('');
}

async function createShare() {
  const labelEl = document.getElementById('shareLabel');
  const maxEl = document.getElementById('shareMax');
  const label = labelEl.value.trim();
  const max = parseFloat(maxEl.value);
  const msg = document.getElementById('shareMessage');
  msg.innerHTML = '';
  if (!label) { msg.innerHTML = '<div class="error">Add a name so you know whose link it is.</div>'; return; }
  if (!Number.isFinite(max) || max <= 0) { msg.innerHTML = '<div class="error">Max price must be above zero.</div>'; return; }

  const { data, error } = await db
    .from('wishlist_shares')
    .insert([{ label, max_price: max }])
    .select('token')
    .single();
  if (error) { msg.innerHTML = '<div class="error">' + escapeHtml(error.message) + '</div>'; return; }

  labelEl.value = '';
  maxEl.value = '100';
  await loadShares();
  copyShare(data.token);
}

async function copyShare(token) {
  const link = shareLink(token);
  const label = (shares.find(s => s.token === token) || {}).label || 'this person';
  const msg = document.getElementById('shareMessage');
  // Phones: offer the share sheet; elsewhere copy to clipboard
  if (navigator.share) {
    try { await navigator.share({ title: 'My wishlist', url: link }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try {
    await navigator.clipboard.writeText(link);
    msg.innerHTML = '<div class="success">Link for ' + escapeHtml(label) + ' copied.</div>';
  } catch {
    prompt('Copy this link:', link);
  }
}

async function deleteShare(id) {
  if (!confirm('Delete this link? Anyone using it will lose access.')) return;
  const { error } = await db.from('wishlist_shares').delete().eq('id', id);
  if (error) { document.getElementById('shareMessage').innerHTML = '<div class="error">' + escapeHtml(error.message) + '</div>'; return; }
  loadShares();
}

// ---------------------------------------------------------------
// Shortcut support: ?url=... pre-fills and runs the import
// ---------------------------------------------------------------
function handleSharedUrl() {
  const params = new URLSearchParams(window.location.search);
  const shared = safeHttpUrl(params.get('url'));
  if (!shared) return;

  // The Shortcut can read the page's own metadata inside Safari and pass it
  // here. When it does, skip the Edge Function: retailers behind a bot wall
  // (Decathlon answers it 403) never let the server-side lookup through, but
  // the page is already open in front of you, so Safari can just read it.
  const title = (params.get('title') || '').trim();
  const price = parseSharedPrice(params.get('price'));
  const image = safeHttpUrl(params.get('image'));

  // Clean the address bar so a refresh doesn't re-import
  history.replaceState({}, '', window.location.pathname);

  if (title || price !== null || image) {
    prefillFromShortcut(shared, title, price, image);
    return;
  }

  document.getElementById('importUrl').value = shared;
  openDialog('importModal');

  importFromUrl();
}

// Only ever accept http(s). Card markup drops these straight into src and
// href attributes, so anything else is a way in.
function safeHttpUrl(raw) {
  if (!raw) return null;
  try {
    const u = new URL(String(raw).trim());
    return (u.protocol === 'https:' || u.protocol === 'http:') ? u.toString() : null;
  } catch { return null; }
}

// Retailers write prices every which way: "€699.99", "699,99", "1,299.00",
// "1.299,00". Take the rightmost separator as the decimal point.
function parseSharedPrice(raw) {
  if (raw === null || raw === undefined) return null;
  let s = String(raw).replace(/[^\d.,]/g, '').trim();
  if (!s) return null;

  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    s = lastComma > lastDot
      ? s.replace(/\./g, '').replace(',', '.')
      : s.replace(/,/g, '');
  } else if (lastComma > -1) {
    s = /,\d{1,2}$/.test(s) ? s.replace(',', '.') : s.replace(/,/g, '');
  }

  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// Straight to the Add Item form, already filled in. No lookup, no waiting.
function prefillFromShortcut(url, title, price, image) {
  editingItemId = null;
  pendingImageUrl = image;

  setFormMode('Add a wish');
  document.getElementById('itemName').value = title;
  document.getElementById('itemUrl').value = url;
  document.getElementById('itemPrice').value = price === null ? '' : price;
  document.getElementById('itemStatus').value = 'Wanted';
  document.getElementById('itemNotes').value = '';
  document.getElementById('formMessage').innerHTML = title
    ? ''
    : '<div class="error">Safari found no product name. Add one below.</div>';

  openDialog('addModal');
  if (price === null) document.getElementById('itemPrice').focus();
}

// ---------------------------------------------------------------
// Data
// ---------------------------------------------------------------
async function loadItems() {
  if (!db) return;
  try {
    const { data, error } = await db
      .from('wishlist_items')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw error;
    items = data || [];
    loaded = true;
    renderItems();
    updateStats();
  } catch (error) {
    if (!loaded) document.getElementById('emptyAll').textContent = 'Couldn’t load the list. The database may be asleep: reload in a minute.';
    showMessage('Couldn’t load the list: ' + error.message, 'error');
  }
}

async function saveItem(event) {
  event.preventDefault();

  const formMessage = document.getElementById('formMessage');
  formMessage.innerHTML = '';

  if (!db) {
    formMessage.innerHTML = '<div class="error">The database isn’t ready yet. Try again in a moment.</div>';
    return;
  }

  const name = document.getElementById('itemName').value.trim();
  const url = document.getElementById('itemUrl').value.trim();
  const price = parseFloat(document.getElementById('itemPrice').value);
  const priority = document.getElementById('itemPriority').value;
  const status = document.getElementById('itemStatus').value;
  const notes = document.getElementById('itemNotes').value.trim();
  const category = document.getElementById('itemCategory').value;

  if (!name) {
    formMessage.innerHTML = '<div class="error">Give it a name.</div>';
    return;
  }

  const row = {
    name,
    url: url || null,
    price: Number.isFinite(price) ? price : null,
    priority,
    status,
    notes: notes || null,
    category: category || null   // empty = Auto: the database picks one from the name and link
  };

  try {
    if (editingItemId) {
      const { error } = await db
        .from('wishlist_items')
        .update(row)
        .eq('id', editingItemId);
      if (error) throw error;
      showMessage('Saved', 'success');
    } else {
      row.source_image_url = pendingImageUrl || null;
      const { error } = await db.from('wishlist_items').insert([row]);
      if (error) throw error;
      showMessage('Added', 'success');
    }

    pendingImageUrl = null;
    toggleAddModal();
    loadItems();
  } catch (error) {
    formMessage.innerHTML = '<div class="error">' + escapeHtml(error.message) + '</div>';
  }
}

async function deleteItem(id) {
  if (!confirm('Delete this wish?')) return;
  try {
    const { error } = await db.from('wishlist_items').delete().eq('id', id);
    if (error) throw error;
    if (document.getElementById('addModal').open) toggleAddModal();
    showMessage('Deleted', 'success');
    loadItems();
  } catch (error) {
    document.getElementById('formMessage').innerHTML = '<div class="error">' + escapeHtml(error.message) + '</div>';
  }
}

async function updateItemStatus(id, newStatus) {
  try {
    const { error } = await db
      .from('wishlist_items')
      .update({ status: newStatus })
      .eq('id', id);
    if (error) throw error;
    loadItems();
  } catch (error) {
    showMessage('Error updating status: ' + error.message, 'error');
  }
}

// ---------------------------------------------------------------
// URL import
// ---------------------------------------------------------------
async function importFromUrl() {
  const importUrl = document.getElementById('importUrl').value.trim();
  const importMessage = document.getElementById('importMessage');
  const importBtn = document.getElementById('importBtn');
  importMessage.innerHTML = '';

  if (!importUrl) {
    importMessage.innerHTML = '<div class="error">Paste the product link first.</div>';
    return;
  }

  importBtn.disabled = true;
  importBtn.textContent = 'Reading…';

  let data = null;
  try {
    const response = await fetch(EDGE_FUNCTION_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: importUrl })
    });
    data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Could not read that page');
  } catch (error) {
    importMessage.innerHTML = '<div class="error">' + escapeHtml(error.message) + '</div>';
    importBtn.disabled = false;
    importBtn.textContent = 'Import';
    return;
  }

  if (!document.getElementById('importModal').open) {   // cancelled while it was reading
    importBtn.disabled = false;
    importBtn.textContent = 'Import';
    return;
  }

  // Carry the import modal's choices across to the add form
  const priority = document.getElementById('importPriority').value;
  const notes = document.getElementById('importNotes').value.trim();

  pendingImageUrl = data.image || null;

  toggleImportModal();
  toggleAddModal();

  document.getElementById('itemName').value = data.title || '';
  document.getElementById('itemUrl').value = data.source_url || importUrl;
  document.getElementById('itemPrice').value = data.price || '';
  document.getElementById('itemPriority').value = priority;
  document.getElementById('itemStatus').value = 'Wanted';
  document.getElementById('itemNotes').value = notes;
  document.getElementById('itemCategory').value = '';

  if (data.warning || !data.metadata_found) {
    document.getElementById('formMessage').innerHTML =
      '<div class="error">' + escapeHtml(data.warning || 'No product details found. Fill them in below.') + '</div>';
  }
  // Price missing (common on Amazon): put the cursor straight in the price box
  if (!data.price) document.getElementById('itemPrice').focus();

  importBtn.disabled = false;
  importBtn.textContent = 'Import';
}

// ---------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------
function editItem(id, focusPrice = false) {
  const item = items.find(i => i.id === id);
  if (!item) return;

  editingItemId = id;
  pendingImageUrl = null;
  setFormMode('Edit');
  document.getElementById('itemName').value = item.name;
  document.getElementById('itemUrl').value = item.url || '';
  document.getElementById('itemPrice').value = item.price || '';
  document.getElementById('itemPriority').value = item.priority;
  document.getElementById('itemStatus').value = item.status;
  document.getElementById('itemNotes').value = item.notes || '';
  document.getElementById('itemCategory').value = CATEGORIES.includes(item.category) ? item.category : '';
  document.getElementById('formMessage').innerHTML = '';

  openDialog('addModal');
  if (focusPrice) document.getElementById('itemPrice').focus();
}

function renderItems() {
  const sortBy = document.getElementById('sortBy').value;
  const priorityFilter = document.getElementById('priorityFilter').value;

  let filtered = [...items];

  if (priorityFilter) {
    filtered = filtered.filter(item => item.priority === priorityFilter);
  }

  if (currentTab !== 'all') {
    const want = currentTab.charAt(0).toUpperCase() + currentTab.slice(1);
    filtered = filtered.filter(item => item.status === want);
  }

  const priorityOrder = { High: 0, Medium: 1, Low: 2 };
  switch (sortBy) {
    case 'created-asc':
      filtered.sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
      break;
    case 'priority':
      filtered.sort((a, b) => priorityOrder[a.priority] - priorityOrder[b.priority]);
      break;
    case 'price-desc':
      filtered.sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0));
      break;
    case 'price-asc':
      filtered.sort((a, b) => (Number(a.price) || 0) - (Number(b.price) || 0));
      break;
    case 'name':
      filtered.sort((a, b) => a.name.localeCompare(b.name));
      break;
    default:
      filtered.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  }

  const container = document.getElementById('itemsContainer');
  const emptyState = document.getElementById('emptyAll');

  if (filtered.length === 0) {
    container.innerHTML = '';
    emptyState.textContent = !loaded ? 'Loading…'
      : !items.length ? 'No wishes yet. Tap Add for the first one.'
      : priorityFilter ? 'Nothing here with ' + priorityFilter.toLowerCase() + ' priority.'
      : 'Nothing here yet.';
    emptyState.hidden = false;
    return;
  }

  emptyState.hidden = true;
  // One collapsible section per category, in a fixed order; open or closed is kept on this device.
  const saved = openGroups();
  const groups = {};
  filtered.forEach(item => {
    const c = CATEGORIES.includes(item.category) ? item.category : 'Other';
    (groups[c] = groups[c] || []).push(item);
  });
  container.innerHTML = CATEGORIES.filter(c => groups[c]).map(c => `
    <details class="cat-group" data-cat="${escapeHtml(c)}"${saved[c] === false ? '' : ' open'}>
      <summary><span class="cat-name">${escapeHtml(c)}</span><span class="cat-count">${groups[c].length}</span></summary>
      <div class="items-grid">${groups[c].map(createItemCard).join('')}</div>
    </details>`).join('');
  container.querySelectorAll('details.cat-group').forEach(d =>
    d.addEventListener('toggle', () => saveGroup(d.dataset.cat, d.open)));
}

const CATEGORIES = ['Books', 'Airsoft & shooting', 'Tech & audio', 'Home & kitchen',
                    'Style & watches', 'Décor & collectibles', 'Other'];
function openGroups() { try { return JSON.parse(localStorage.getItem('wishlist.groups')) || {}; } catch { return {}; } }
function saveGroup(c, open) {
  try { const o = openGroups(); o[c] = open; localStorage.setItem('wishlist.groups', JSON.stringify(o)); } catch {}
}

function hostnameOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
}

// Shops put their own name in the page title: "CD player - Doneo", "Balaclava : Amazon.de: Fashion".
// The list already shows the shop, so it leaves that part out. The stored name stays as it is.
// (share.html has the same function.)
function shortName(item) {
  const link = safeHttpUrl(item.url);
  let name = String(item.name ?? '').trim();
  if (!link) return name;
  const shop = hostnameOf(link), plain = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (/(^|\.)amazon\./.test(shop)) name = name.replace(/^amazon\.[a-z.]+\s*:\s*/i, '').replace(/\s*:\s*amazon\.[a-z.]+(:.*)?$/i, '');
  const [, start, end] = name.match(/^(.+)\s[-–—|:]\s+(.+)$/) || [];
  return end && [...shop.split('.'), shop].some(part => plain(part) === plain(end)) ? start.trim() : name;
}

function euro(n) {
  return '€' + Number(n).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function createItemCard(item) {
  // Links and pictures come from shop pages: only absolute http(s) addresses, escaped.
  const image = (safeHttpUrl(item.source_image_url) || '').replace(/^http:/, 'https:'); // a secure page may refuse the rest
  const link = safeHttpUrl(item.url), name = shortName(item);
  const shop = link ? 'href="' + escapeHtml(link) + '" target="_blank" rel="noopener noreferrer"' : '';
  const letter = escapeHtml(([...name][0] || '?').toUpperCase());

  // No picture, or a shop that won't serve it: the first letter stays underneath.
  const picture = image
    ? '<img src="' + escapeHtml(image) + '" alt="" loading="lazy" referrerpolicy="no-referrer" data-letter="' + letter + '" onerror="this.replaceWith(this.dataset.letter)">'
    : letter;

  const price = hasPrice(item)
    ? '<span class="price">' + euro(item.price) + '</span>'
    : '<button type="button" class="price-missing" onclick="editItem(\'' + item.id + '\', true)">Add price</button>';

  // Medium is the default, and Wanted is what the list is for, so only the exceptions get a tag.
  const tags = [
    item.status !== 'Wanted' && currentTab === 'all' ? '<b class="tag">' + escapeHtml(item.status) + '</b>' : '',
    item.priority !== 'Medium' ? '<b class="tag' + (item.priority === 'High' ? ' high' : '') + '">' + escapeHtml(item.priority) + '</b>' : ''
  ].join('');
  const about = tags + (link ? '<a ' + shop + '>' + escapeHtml(hostnameOf(link)) + '</a>' : '')
    + (item.notes ? '<span>' + escapeHtml(item.notes) + '</span>' : '');

  return `
    <article class="wish${item.status === 'Purchased' ? ' bought' : ''}">
      ${link ? '<a class="pic" tabindex="-1" aria-hidden="true" ' + shop + '>' + picture + '</a>' : '<span class="pic" aria-hidden="true">' + picture + '</span>'}
      <h3>${escapeHtml(name)}</h3>
      ${price}
      <p class="about">${about}</p>
      <div class="do">
        <button type="button" onclick="updateItemStatus('${item.id}', '${getNextStatus(item.status)}')">${getStatusButtonText(item.status)}</button>
        <button type="button" onclick="editItem('${item.id}')">Edit</button>
      </div>
    </article>
  `;
}

function getNextStatus(status) {
  return { Wanted: 'Monitoring', Monitoring: 'Purchased', Purchased: 'Wanted' }[status] || 'Wanted';
}

function getStatusButtonText(status) {
  return { Wanted: 'Mark Monitoring', Monitoring: 'Mark Purchased', Purchased: 'Mark Wanted' }[status] || 'Update';
}

function hasPrice(item) {
  return item.price !== null && item.price !== '' && Number.isFinite(Number(item.price));
}

function updateStats() {
  // Wishlist = everything not yet bought (Wanted + Monitoring)
  const lists = {
    all: items.filter(i => i.status !== 'Purchased'),
    wanted: items.filter(i => i.status === 'Wanted'),
    monitoring: items.filter(i => i.status === 'Monitoring'),
    purchased: items.filter(i => i.status === 'Purchased')
  };
  document.getElementById('totalItems').textContent = items.length;
  for (const tab of ['wanted', 'monitoring', 'purchased']) {
    document.getElementById(tab + 'Count').textContent = lists[tab].length;
  }

  // The big number follows the open tab.
  const list = lists[currentTab];
  const missing = list.filter(item => !hasPrice(item)).length;
  document.getElementById('sumValue').textContent =
    euro(list.reduce((total, item) => total + (hasPrice(item) ? Number(item.price) : 0), 0));
  document.getElementById('sumNote').textContent =
    'for ' + list.length + (list.length === 1 ? ' wish' : ' wishes') + (currentTab === 'purchased' ? ' bought' : '')
    + (missing ? ', ' + missing + ' without a price' : '');
}

// ---------------------------------------------------------------
// UI
// ---------------------------------------------------------------
function switchTab(tab) {
  currentTab = tab;
  const order = ['all', 'wanted', 'monitoring', 'purchased'];
  const buttons = document.querySelectorAll('.tab');
  buttons.forEach(b => b.classList.remove('active'));
  const index = order.indexOf(tab);
  if (buttons[index]) buttons[index].classList.add('active');
  buttons.forEach((b, i) => b.setAttribute('aria-pressed', i === index));
  renderItems();
  updateStats();
}

function openDialog(id) {
  const dialog = document.getElementById(id);
  if (!dialog.open) { dialog.showModal(); dialog.scrollTop = 0; }
}

// Opens it, or closes it if it's open. True when it ends up open.
function toggleDialog(id) {
  const dialog = document.getElementById(id);
  if (dialog.open) dialog.close(); else openDialog(id);
  return dialog.open;
}

function toggleMenu(show) {
  const menu = document.getElementById('menu');
  menu.hidden = show === undefined ? !menu.hidden : !show;
  document.getElementById('menuBtn').setAttribute('aria-expanded', !menu.hidden);
}

function setFormMode(title) {
  document.getElementById('modalTitle').textContent = title;
  document.getElementById('deleteBtn').hidden = !editingItemId;
  document.getElementById('toImport').hidden = !!editingItemId;
}

function clearAddForm() {
  editingItemId = null;
  pendingImageUrl = null;
  setFormMode('Add a wish');
  document.getElementById('itemForm').reset();
  document.getElementById('formMessage').innerHTML = '';
}

function toggleAddModal() {
  if (document.getElementById('addModal').open) clearAddForm();
  toggleDialog('addModal');
}

function clearImportForm() {
  document.getElementById('importUrl').value = '';
  document.getElementById('importNotes').value = '';
  document.getElementById('importMessage').innerHTML = '';
}

function toggleImportModal() {
  toggleMenu(false);
  if (document.getElementById('importModal').open) clearImportForm();
  toggleDialog('importModal');
}

function showMessage(text, type) {
  const messageDiv = document.getElementById('message');
  if (!messageDiv) return;
  messageDiv.innerHTML = '<div class="' + escapeHtml(type) + '">' + escapeHtml(text) + '</div>';
  setTimeout(() => { messageDiv.innerHTML = ''; }, 5000);
}

// Safe both as text and inside a quoted attribute.
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text == null ? '' : text;
  return div.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

document.addEventListener('click', (e) => {
  // A tap beside a panel closes it. On a phone the dialog fills the screen, so an empty part of it isn't "beside".
  if (e.target.tagName === 'DIALOG') {
    const box = e.target.getBoundingClientRect();
    if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) {
      ({ addModal: toggleAddModal, importModal: toggleImportModal, shareModal: toggleShareModal })[e.target.id]();
    }
  }
  if (!e.target.closest('.menu')) toggleMenu(false);
});
// Escape closes a dialog without going through the buttons above.
document.getElementById('addModal').addEventListener('cancel', clearAddForm);
document.getElementById('importModal').addEventListener('cancel', clearImportForm);
document.getElementById('shareModal').addEventListener('close', () => { document.getElementById('shareMessage').innerHTML = ''; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') toggleMenu(false); });
