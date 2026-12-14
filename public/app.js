const $ = (sel) => document.querySelector(sel);

const state = {
  mode: 'login',
  user: null,
  files: [],
  shared: [],
  usage: { used: 0, quota: 1 },
  maxMb: 25,
  pendingShare: null,
  shareFile: null,
};

// --- helpers ---------------------------------------------------------------

const OFFLINE_MESSAGE =
  window.location.protocol === 'file:'
    ? 'Open the app at http://localhost:3000 — double-clicking index.html cannot reach the server.'
    : 'Cannot reach the server. Make sure it is running (npm start) and that you opened http://localhost:3000.';

async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(OFFLINE_MESSAGE);
  }
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** i;
  return `${value >= 10 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

function formatDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function iconFor(name) {
  const ext = name.split('.').pop().toLowerCase();
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'avif'].includes(ext)) return '🖼';
  if (['mp4', 'mov', 'mkv', 'webm', 'avi'].includes(ext)) return '🎬';
  if (['mp3', 'wav', 'flac', 'ogg', 'm4a'].includes(ext)) return '🎧';
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return '🗜';
  if (['pdf'].includes(ext)) return '📕';
  if (['doc', 'docx', 'txt', 'md', 'rtf'].includes(ext)) return '📄';
  if (['xls', 'xlsx', 'csv'].includes(ext)) return '📊';
  return '📦';
}

function showError(el, message) {
  if (!message) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = message;
  el.classList.remove('hidden');
}

function showView(loggedIn) {
  $('#authView').classList.toggle('hidden', loggedIn);
  $('#appView').classList.toggle('hidden', !loggedIn);
  $('#userBar').classList.toggle('hidden', !loggedIn);
}

// --- auth UI ---------------------------------------------------------------

function setMode(mode) {
  state.mode = mode;
  const isLogin = mode === 'login';
  $('#tabLogin').classList.toggle('active', isLogin);
  $('#tabRegister').classList.toggle('active', !isLogin);
  $('#authSubmit').textContent = isLogin ? 'Sign in' : 'Create account';
  $('#password').setAttribute('autocomplete', isLogin ? 'current-password' : 'new-password');
  showError($('#authError'), '');
}

function setUser(user) {
  state.user = user;
  if (user) {
    $('#userName').textContent = user.username;
    showView(true);
    loadFiles();
    if (state.pendingShare) triggerShareDownload();
  } else {
    showView(false);
    state.files = [];
    state.shared = [];
    setMode('login');
  }
}

function triggerShareDownload() {
  const token = state.pendingShare;
  state.pendingShare = null;
  window.history.replaceState({}, '', '/');
  window.location.href = `/s/${encodeURIComponent(token)}`;
}

async function submitAuth(event) {
  event.preventDefault();
  const username = $('#username').value.trim();
  const password = $('#password').value;
  const button = $('#authSubmit');

  showError($('#authError'), '');
  if (!username || !password) {
    showError($('#authError'), 'Enter a username and password.');
    return;
  }

  button.disabled = true;
  const original = button.textContent;
  button.textContent = state.mode === 'login' ? 'Signing in…' : 'Creating account…';

  try {
    const path = state.mode === 'login' ? '/api/auth/login' : '/api/auth/register';
    const data = await api(path, { method: 'POST', body: { username, password } });
    $('#authForm').reset();
    setUser(data.user);
  } catch (err) {
    showError($('#authError'), err.message);
  } finally {
    button.disabled = false;
    button.textContent = original;
  }
}

async function logout() {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
  setUser(null);
}

// --- files -----------------------------------------------------------------

function renderFiles() {
  const tbody = $('#fileRows');
  const table = $('#fileTable');
  const empty = $('#emptyState');
  tbody.replaceChildren();

  const hasFiles = state.files.length > 0;
  table.classList.toggle('hidden', !hasFiles);
  empty.classList.toggle('hidden', hasFiles);

  for (const file of state.files) {
    const tr = document.createElement('tr');

    const nameTd = document.createElement('td');
    const nameWrap = document.createElement('div');
    nameWrap.className = 'file-name';
    const icon = document.createElement('span');
    icon.className = 'file-icon';
    icon.textContent = iconFor(file.name);
    const label = document.createElement('span');
    label.textContent = file.name;
    label.title = file.name;
    nameWrap.append(icon, label);
    nameTd.append(nameWrap);

    const sizeTd = document.createElement('td');
    sizeTd.className = 'num';
    sizeTd.textContent = formatBytes(file.size);

    const dateTd = document.createElement('td');
    dateTd.className = 'num';
    dateTd.textContent = formatDate(file.createdAt);

    const actionsTd = document.createElement('td');
    actionsTd.className = 'actions';

    const shareBtn = document.createElement('button');
    shareBtn.className = 'btn ghost';
    shareBtn.type = 'button';
    shareBtn.textContent = 'Share';
    shareBtn.addEventListener('click', () => openShare(file));

    const dl = document.createElement('a');
    dl.className = 'download';
    dl.href = `/api/files/${encodeURIComponent(file.id)}/download`;
    dl.textContent = 'Download';

    const del = document.createElement('button');
    del.className = 'btn danger';
    del.type = 'button';
    del.textContent = 'Delete';
    del.addEventListener('click', () => deleteFile(file));

    actionsTd.append(shareBtn, dl, del);
    tr.append(nameTd, sizeTd, dateTd, actionsTd);
    tbody.append(tr);
  }
}

function renderShared() {
  const card = $('#sharedCard');
  const tbody = $('#sharedRows');
  tbody.replaceChildren();

  const hasShared = state.shared.length > 0;
  card.classList.toggle('hidden', !hasShared);
  if (!hasShared) return;

  for (const file of state.shared) {
    const tr = document.createElement('tr');

    const nameTd = document.createElement('td');
    const nameWrap = document.createElement('div');
    nameWrap.className = 'file-name';
    const icon = document.createElement('span');
    icon.className = 'file-icon';
    icon.textContent = iconFor(file.name);
    const label = document.createElement('span');
    label.textContent = file.name;
    label.title = file.name;
    nameWrap.append(icon, label);
    nameTd.append(nameWrap);

    const ownerTd = document.createElement('td');
    ownerTd.className = 'owner';
    ownerTd.textContent = file.owner;

    const sizeTd = document.createElement('td');
    sizeTd.className = 'num';
    sizeTd.textContent = formatBytes(file.size);

    const actionsTd = document.createElement('td');
    actionsTd.className = 'actions';
    const dl = document.createElement('a');
    dl.className = 'download';
    dl.href = `/api/files/${encodeURIComponent(file.id)}/download`;
    dl.textContent = 'Download';
    actionsTd.append(dl);

    tr.append(nameTd, ownerTd, sizeTd, actionsTd);
    tbody.append(tr);
  }
}

function renderUsage() {
  const { used, quota } = state.usage;
  const pct = quota > 0 ? Math.min(100, Math.round((used / quota) * 100)) : 0;
  $('#quotaLabel').textContent = `${formatBytes(used)} of ${formatBytes(quota)} · ${pct}%`;
}

async function loadFiles() {
  try {
    const data = await api('/api/files');
    state.files = data.files;
    state.shared = data.shared || [];
    state.usage = data.usage;
    renderFiles();
    renderShared();
    renderUsage();
    if ($('#shareDialog').open) renderShareDialog();
  } catch (err) {
    if (err.status === 401) setUser(null);
    else showError($('#uploadError'), err.message);
  }
}

async function deleteFile(file) {
  if (!window.confirm(`Delete "${file.name}"? This cannot be undone.`)) return;
  try {
    await api(`/api/files/${encodeURIComponent(file.id)}`, { method: 'DELETE' });
    await loadFiles();
  } catch (err) {
    showError($('#uploadError'), err.message);
  }
}

function uploadFile(file) {
  if (!file) return;

  const wrap = $('#progressWrap');
  const bar = $('#progressBar');
  const text = $('#progressText');
  const zone = $('#dropzone');

  showError($('#uploadError'), '');
  wrap.classList.remove('hidden');
  bar.style.width = '0%';
  text.textContent = `Uploading ${file.name}… 0%`;
  zone.setAttribute('aria-busy', 'true');

  const form = new FormData();
  form.append('file', file, file.name);

  const xhr = new XMLHttpRequest();
  xhr.open('POST', '/api/files');
  xhr.withCredentials = true;

  xhr.upload.addEventListener('progress', (event) => {
    if (!event.lengthComputable) return;
    const pct = Math.round((event.loaded / event.total) * 100);
    bar.style.width = `${pct}%`;
    text.textContent = `Uploading ${file.name}… ${pct}%`;
  });

  xhr.addEventListener('load', () => {
    zone.removeAttribute('aria-busy');
    let data = null;
    try {
      data = JSON.parse(xhr.responseText);
    } catch {
      /* ignore */
    }

    if (xhr.status >= 200 && xhr.status < 300) {
      bar.style.width = '100%';
      text.textContent = `Uploaded ${file.name}.`;
      setTimeout(() => wrap.classList.add('hidden'), 1200);
      if (data?.usage) state.usage = data.usage;
      loadFiles();
      return;
    }

    wrap.classList.add('hidden');
    if (xhr.status === 401) {
      setUser(null);
      return;
    }
    showError($('#uploadError'), data?.error || `Upload failed (${xhr.status}).`);
  });

  xhr.addEventListener('error', () => {
    zone.removeAttribute('aria-busy');
    wrap.classList.add('hidden');
    showError($('#uploadError'), 'Network error during upload.');
  });

  xhr.send(form);
}

// --- sharing ---------------------------------------------------------------

function currentShareFile() {
  return state.files.find((f) => f.id === state.shareFile?.id) || state.shareFile;
}

function openShare(file) {
  state.shareFile = file;
  $('#shareFileName').textContent = file.name;
  $('#shareUsername').value = '';
  showError($('#shareError'), '');
  renderShareDialog();

  const dialog = $('#shareDialog');
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');
}

function renderShareDialog() {
  const file = currentShareFile();
  if (!file) return;
  state.shareFile = file;

  const hasLink = Boolean(file.shareToken);
  $('#linkNone').classList.toggle('hidden', hasLink);
  $('#linkExists').classList.toggle('hidden', !hasLink);
  if (hasLink) {
    $('#shareLinkInput').value =
      file.shareUrl || `${window.location.origin}/s/${file.shareToken}`;
  }

  const list = $('#shareUserList');
  list.replaceChildren();

  const people = file.sharedWith || [];
  if (people.length === 0) {
    const li = document.createElement('li');
    li.className = 'muted small';
    li.textContent = 'Not shared with any account yet.';
    list.append(li);
    return;
  }

  for (const person of people) {
    const li = document.createElement('li');
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = person.username;

    const remove = document.createElement('button');
    remove.className = 'btn danger small';
    remove.type = 'button';
    remove.textContent = 'Remove';
    remove.addEventListener('click', () => unshareUser(person));

    li.append(who, remove);
    list.append(li);
  }
}

async function createShareLink() {
  try {
    const data = await api(`/api/files/${encodeURIComponent(state.shareFile.id)}/share/link`, {
      method: 'POST',
    });
    state.shareFile.shareToken = data.token;
    await loadFiles();
    renderShareDialog();
  } catch (err) {
    showError($('#shareError'), err.message);
  }
}

async function revokeShareLink() {
  if (!window.confirm('Revoke this link? Anyone who already has it will lose access.')) return;
  try {
    await api(`/api/files/${encodeURIComponent(state.shareFile.id)}/share/link`, { method: 'DELETE' });
    state.shareFile.shareToken = null;
    $('#shareLinkInput').value = '';
    await loadFiles();
    renderShareDialog();
  } catch (err) {
    showError($('#shareError'), err.message);
  }
}

async function copyShareLink() {
  const input = $('#shareLinkInput');
  const button = $('#copyLinkBtn');
  try {
    await navigator.clipboard.writeText(input.value);
  } catch {
    input.select();
    document.execCommand('copy');
  }
  button.textContent = 'Copied!';
  setTimeout(() => {
    button.textContent = 'Copy';
  }, 1400);
}

async function shareWithUser(event) {
  event.preventDefault();
  const username = $('#shareUsername').value.trim();
  if (!username) return;

  showError($('#shareError'), '');
  try {
    const data = await api(`/api/files/${encodeURIComponent(state.shareFile.id)}/share`, {
      method: 'POST',
      body: { username },
    });
    $('#shareUsername').value = '';
    state.shareFile.sharedWith = data.sharedWith;
    renderShareDialog();
    loadFiles();
  } catch (err) {
    showError($('#shareError'), err.message);
  }
}

async function unshareUser(person) {
  try {
    await api(
      `/api/files/${encodeURIComponent(state.shareFile.id)}/share/${encodeURIComponent(person.id)}`,
      { method: 'DELETE' },
    );
    state.shareFile.sharedWith = (state.shareFile.sharedWith || []).filter((p) => p.id !== person.id);
    renderShareDialog();
    loadFiles();
  } catch (err) {
    showError($('#shareError'), err.message);
  }
}

// --- wiring ----------------------------------------------------------------

function wire() {
  $('#tabLogin').addEventListener('click', () => setMode('login'));
  $('#tabRegister').addEventListener('click', () => setMode('register'));
  $('#authForm').addEventListener('submit', submitAuth);
  $('#logoutBtn').addEventListener('click', logout);
  $('#refreshBtn').addEventListener('click', loadFiles);

  $('#shareClose').addEventListener('click', () => $('#shareDialog').close());
  $('#createLinkBtn').addEventListener('click', createShareLink);
  $('#revokeLinkBtn').addEventListener('click', revokeShareLink);
  $('#copyLinkBtn').addEventListener('click', copyShareLink);
  $('#shareUserForm').addEventListener('submit', shareWithUser);

  const shareDialog = $('#shareDialog');
  shareDialog.addEventListener('click', (event) => {
    if (event.target === shareDialog) shareDialog.close();
  });

  const zone = $('#dropzone');
  const input = $('#fileInput');

  zone.addEventListener('click', () => input.click());
  zone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      input.click();
    }
  });

  input.addEventListener('change', () => {
    if (input.files?.[0]) uploadFile(input.files[0]);
    input.value = '';
  });

  for (const type of ['dragenter', 'dragover']) {
    zone.addEventListener(type, (event) => {
      event.preventDefault();
      zone.classList.add('dragover');
    });
  }
  for (const type of ['dragleave', 'drop']) {
    zone.addEventListener(type, (event) => {
      event.preventDefault();
      zone.classList.remove('dragover');
    });
  }
  zone.addEventListener('drop', (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (file) uploadFile(file);
  });

  // Keep the page from navigating when a file is dropped outside the zone.
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
}

async function init() {
  wire();
  setMode('login');

  state.pendingShare = new URLSearchParams(window.location.search).get('share');
  if (state.pendingShare) {
    const notice = $('#shareNotice');
    notice.textContent = 'Sign in or create an account to download the shared file.';
    notice.classList.remove('hidden');
  }

  try {
    const me = await api('/api/me');
    setUser(me.user);
  } catch (err) {
    showView(false);
    showError($('#authError'), err.message);
  }
}

init();
