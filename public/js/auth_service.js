/**
 * Rabbit Hole — Email Bookmarks & Account Service
 * Lightweight, passwordless email-keyed bookmark profiles with zero third-party OAuth
 * and zero noisy background API calls on static hosting.
 */

import { SUBJECT_CONFIG } from "./config.js";
import { store } from "./data_store.js";
import { loadLocalPrefs, saveLocalPrefs } from "./cloud_sync.js";

const DEFAULT_FOLDERS = ["Shortlist", "Study List", "Apply & Jobs", "Research"];
const GUEST_BOOKMARKS_KEY = `${SUBJECT_CONFIG.storagePrefix}guest_bookmarks`;
const GUEST_FOLDERS_KEY = `${SUBJECT_CONFIG.storagePrefix}guest_folders`;
const VAULT_USERS_KEY = `${SUBJECT_CONFIG.storagePrefix}local_vault_users`;
const VAULT_ACTIVE_KEY = `${SUBJECT_CONFIG.storagePrefix}local_vault_uid`;

const listeners = new Set();

const authState = {
  backend: "email",
  user: null,
  bookmarks: [],
  folders: [...DEFAULT_FOLDERS],
  ready: false
};

function emit() {
  const ids = new Set(authState.bookmarks.map(b => b.id));
  store.state.shortlist = ids;
  store.state.bookmarks = authState.bookmarks;
  store.state.folders = authState.folders;
  store.state.user = authState.user;
  store.state.authBackend = authState.backend;

  for (const fn of listeners) {
    try { fn(getAuthSnapshot()); } catch {}
  }
}

export function onAuthChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getAuthSnapshot() {
  return {
    backend: authState.backend,
    user: authState.user,
    isAuthenticated: Boolean(authState.user),
    bookmarks: authState.bookmarks,
    folders: authState.folders,
    ready: authState.ready
  };
}

export function getUserInitials(user = authState.user) {
  if (!user) return "";
  const name = (user.displayName || user.email || "U").trim();
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

function loadGuestBookmarks() {
  try {
    const raw = localStorage.getItem(GUEST_BOOKMARKS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) return arr;
    }
    const prefs = loadLocalPrefs();
    if (Array.isArray(prefs.shortlist) && prefs.shortlist.length) {
      return prefs.shortlist.map(id => ({
        id,
        kind: id.startsWith("sp-") ? "space" : id.startsWith("tl-") ? "timeline" : "hub",
        title: id,
        subtitle: "",
        url: "",
        folder: "Shortlist",
        note: "",
        savedAt: Date.now()
      }));
    }
  } catch {}
  return [];
}

function loadGuestFolders() {
  try {
    const raw = localStorage.getItem(GUEST_FOLDERS_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length) return arr;
    }
  } catch {}
  return [...DEFAULT_FOLDERS];
}

function saveGuestBookmarks() {
  try {
    localStorage.setItem(GUEST_BOOKMARKS_KEY, JSON.stringify(authState.bookmarks));
    localStorage.setItem(GUEST_FOLDERS_KEY, JSON.stringify(authState.folders));
    saveLocalPrefs(store.state.stage, authState.bookmarks.map(b => b.id));
  } catch {}
}

function readVaultUsers() {
  try {
    return JSON.parse(localStorage.getItem(VAULT_USERS_KEY) || "{}");
  } catch {
    return {};
  }
}

function writeVaultUsers(map) {
  try { localStorage.setItem(VAULT_USERS_KEY, JSON.stringify(map)); } catch {}
}

function hydrateFromUser(user) {
  authState.user = user;
  authState.bookmarks = Array.isArray(user.bookmarks) ? user.bookmarks : [];
  authState.folders = Array.isArray(user.folders) && user.folders.length ? user.folders : [...DEFAULT_FOLDERS];
  if (user.stage) store.state.stage = user.stage;
  saveLocalPrefs(store.state.stage, authState.bookmarks.map(b => b.id));
  emit();
}

function mergeBookmarkLists(existing = [], incoming = []) {
  const seen = new Set(existing.map(b => b.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (item && item.id && !seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

function mergeFolderLists(existing = [], incoming = []) {
  const out = [...(existing.length ? existing : DEFAULT_FOLDERS)];
  for (const f of incoming) {
    if (f && !out.includes(f)) out.push(f);
  }
  return out;
}

// =========================================================================
// INITIALIZATION
// =========================================================================

export async function initAuth() {
  authState.bookmarks = loadGuestBookmarks();
  authState.folders = loadGuestFolders();
  authState.backend = "email";

  try {
    const activeUid = localStorage.getItem(VAULT_ACTIVE_KEY);
    if (activeUid) {
      const users = readVaultUsers();
      if (users[activeUid]) {
        hydrateFromUser(users[activeUid]);
      }
    }
  } catch {}

  authState.ready = true;
  emit();
  return getAuthSnapshot();
}

// =========================================================================
// EMAIL-ONLY BOOKMARK PROFILE ACTIONS
// =========================================================================

export async function continueWithEmail(email) {
  const cleanEmail = String(email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
    return { ok: false, error: "Please enter a valid email address." };
  }

  const guestBookmarks = !authState.user ? [...authState.bookmarks] : [];
  const guestFolders = !authState.user ? [...authState.folders] : [];
  const users = readVaultUsers();
  const existing = Object.values(users).find(u => (u.email || "").toLowerCase() === cleanEmail);
  const now = Date.now();

  if (existing) {
    if (guestBookmarks.length) {
      existing.bookmarks = mergeBookmarkLists(existing.bookmarks || [], guestBookmarks);
      existing.folders = mergeFolderLists(existing.folders || [], guestFolders);
      existing.shortlist = existing.bookmarks.map(b => b.id);
      existing.updatedAt = now;
      users[existing.id] = existing;
      writeVaultUsers(users);
    }
    try { localStorage.setItem(VAULT_ACTIVE_KEY, existing.id); } catch {}
    hydrateFromUser(existing);
    return { ok: true, user: authState.user, isNew: false };
  }

  const id = `email_${cleanEmail.replace(/[^a-z0-9]+/g, "_").slice(0, 48)}`;
  const defaultName = cleanEmail.split("@")[0].slice(0, 40) || "Explorer";
  const mergedBookmarks = mergeBookmarkLists([], guestBookmarks);
  const mergedFolders = mergeFolderLists(DEFAULT_FOLDERS, guestFolders);
  const user = {
    id,
    email: cleanEmail,
    displayName: defaultName,
    bio: "",
    researchFocus: "",
    stage: store.state.stage || "undergrad",
    folders: mergedFolders,
    bookmarks: mergedBookmarks,
    shortlist: mergedBookmarks.map(b => b.id),
    createdAt: now,
    updatedAt: now
  };
  users[id] = user;
  writeVaultUsers(users);
  try { localStorage.setItem(VAULT_ACTIVE_KEY, id); } catch {}
  hydrateFromUser(user);
  return { ok: true, user: authState.user, isNew: true };
}

export async function logoutAccount() {
  try { localStorage.removeItem(VAULT_ACTIVE_KEY); } catch {}
  authState.user = null;
  authState.bookmarks = loadGuestBookmarks();
  authState.folders = loadGuestFolders();
  emit();
  return { ok: true };
}

// =========================================================================
// PROFILE & RICH BOOKMARKS PERSISTENCE
// =========================================================================

async function persistAccountBookmarks() {
  const shortlist = authState.bookmarks.map(b => b.id);
  if (!authState.user) {
    saveGuestBookmarks();
    return;
  }

  authState.user.bookmarks = authState.bookmarks;
  authState.user.folders = authState.folders;
  authState.user.shortlist = shortlist;
  authState.user.updatedAt = Date.now();
  saveLocalPrefs(store.state.stage, shortlist);

  const users = readVaultUsers();
  if (users[authState.user.id]) {
    users[authState.user.id] = { ...users[authState.user.id], ...authState.user };
    writeVaultUsers(users);
  }
}

export async function updateAccountProfile({ displayName, bio, researchFocus, stage }) {
  if (stage) store.state.stage = stage;
  if (!authState.user) {
    saveGuestBookmarks();
    emit();
    return { ok: true };
  }

  const users = readVaultUsers();
  const u = users[authState.user.id];
  if (u) {
    if (displayName) u.displayName = displayName.trim().slice(0, 80);
    if (typeof bio === "string") u.bio = bio.trim().slice(0, 320);
    if (typeof researchFocus === "string") u.researchFocus = researchFocus.trim().slice(0, 120);
    if (stage) u.stage = stage;
    u.updatedAt = Date.now();
    writeVaultUsers(users);
    hydrateFromUser(u);
  }
  return { ok: true, user: authState.user };
}

export function isBookmarked(id) {
  return authState.bookmarks.some(b => b.id === id);
}

export function getBookmark(id) {
  return authState.bookmarks.find(b => b.id === id) || null;
}

export async function toggleBookmark(item) {
  if (!item || !item.id) return false;
  const idx = authState.bookmarks.findIndex(b => b.id === item.id);
  let saved = false;
  if (idx >= 0) {
    authState.bookmarks = authState.bookmarks.filter(b => b.id !== item.id);
    saved = false;
  } else {
    const entry = {
      id: item.id,
      kind: item.kind || "hub",
      title: String(item.title || item.name || item.id).slice(0, 180),
      subtitle: String(item.subtitle || item.city || "").slice(0, 180),
      url: String(item.url || "").slice(0, 512),
      folder: item.folder || "Shortlist",
      note: String(item.note || "").slice(0, 600),
      savedAt: Date.now()
    };
    authState.bookmarks = [entry, ...authState.bookmarks];
    saved = true;
  }
  emit();
  await persistAccountBookmarks();
  return saved;
}

export async function updateBookmarkMeta(id, { folder, note }) {
  const target = authState.bookmarks.find(b => b.id === id);
  if (!target) return false;
  if (typeof folder === "string" && folder.trim()) target.folder = folder.trim().slice(0, 48);
  if (typeof note === "string") target.note = note.trim().slice(0, 600);
  emit();
  await persistAccountBookmarks();
  return true;
}

export async function addBookmarkFolder(name) {
  const clean = String(name || "").trim().slice(0, 48);
  if (!clean) return false;
  if (!authState.folders.includes(clean)) {
    authState.folders = [...authState.folders, clean];
    emit();
    await persistAccountBookmarks();
  }
  return true;
}

// =========================================================================
// GDPR ARTICLES 17 & 20 DATA CONTROLS
// =========================================================================

export async function exportAccountPackage() {
  return {
    meta: {
      app: SUBJECT_CONFIG.appName,
      exportedAt: new Date().toISOString(),
      gdprBasis: "Article 20 — Right to Data Portability",
      backend: authState.backend
    },
    account: authState.user || { mode: "guest" },
    stage: store.state.stage,
    folders: authState.folders,
    bookmarks: authState.bookmarks
  };
}

export async function deleteAccountPermanently() {
  if (authState.user) {
    const users = readVaultUsers();
    delete users[authState.user.id];
    writeVaultUsers(users);
    try { localStorage.removeItem(VAULT_ACTIVE_KEY); } catch {}
  }
  try {
    localStorage.removeItem(GUEST_BOOKMARKS_KEY);
    localStorage.removeItem(GUEST_FOLDERS_KEY);
  } catch {}
  authState.user = null;
  authState.bookmarks = [];
  authState.folders = [...DEFAULT_FOLDERS];
  emit();
  return { ok: true };
}
