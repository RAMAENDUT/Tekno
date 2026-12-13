const API = "/api";
const CLIENT_HEADER = { "X-Jawara-Client": "browser-demo" };
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const KEY_STORE = "jawara-demo-file-keys";

const app = {
  view: "home",
  files: [],
  copies: 1,
  deleteId: null,
  previewUrl: null,
  toastTimer: null,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(app.toastTimer);
  app.toastTimer = setTimeout(() => toast.classList.remove("show"), 3200);
}

function safeBytesToBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function storedKeys() {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(KEY_STORE) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function rememberKey(id, keyBytes) {
  const keys = storedKeys();
  keys[id] = safeBytesToBase64(keyBytes);
  sessionStorage.setItem(KEY_STORE, JSON.stringify(keys));
}

function forgetKey(id) {
  const keys = storedKeys();
  delete keys[id];
  sessionStorage.setItem(KEY_STORE, JSON.stringify(keys));
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(value) {
  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}

function iconLabel(file) {
  return file.contentType.startsWith("image/") ? "IMG" : "PDF";
}

function fileRowMarkup(file) {
  const hasKey = Boolean(storedKeys()[file.id]);
  return `<article class="file-row">
    <span class="file-type-icon${file.contentType.startsWith("image/") ? " image" : ""}">${iconLabel(file)}</span>
    <div class="file-info"><strong title="${escapeHTML(file.name)}">${escapeHTML(file.name)}</strong>
      <small>${formatBytes(file.size)} · ${formatDate(file.createdAt)} <span class="encrypted-mark">♢ ${hasKey ? "Terenkripsi · kunci di tab ini" : "Terenkripsi · kunci tidak tersedia"}</span></small>
    </div>
    <div class="file-actions">
      <button class="small-action primary" data-action="preview" data-id="${file.id}" ${hasKey ? "" : "disabled"}>Pratinjau</button>
      <button class="small-action delete" data-action="delete" data-id="${file.id}">Hapus</button>
    </div>
  </article>`;
}

async function loadFiles() {
  const response = await fetch(`${API}/files`, { headers: CLIENT_HEADER });
  if (!response.ok) throw new Error("Daftar file tidak dapat dimuat.");
  const result = await response.json();
  app.files = result.files;
  renderFiles();
}

function renderFiles() {
  const list = $("#file-list");
  if (!list) return;
  list.innerHTML = app.files.map(fileRowMarkup).join("");
  $("#file-count").textContent = `${app.files.length} file tersimpan terenkripsi`;
  $("#empty-files").hidden = app.files.length !== 0;
  const selectedFile = app.files[0];
  const printButton = $("#print-button");
  printButton.disabled = !selectedFile || !storedKeys()[selectedFile.id];
  printButton.textContent = selectedFile
    ? (storedKeys()[selectedFile.id] ? `Pratinjau ${selectedFile.name} →` : "Kunci file tidak tersedia")
    : "Pilih file untuk mencetak";
}

function setView(viewName) {
  if (!$(`#view-${viewName}`)) return;
  app.view = viewName;
  $$(".view").forEach((view) => view.classList.toggle("active", view.id === `view-${viewName}`));
  $$("[data-view]").forEach((button) => {
    const active = button.dataset.view === viewName;
    button.classList.toggle("active", active);
    if (button.classList.contains("nav-link")) button.setAttribute("aria-current", active ? "page" : "false");
  });
  $("#main-nav").classList.remove("open");
  $("#menu-button").setAttribute("aria-expanded", "false");
  $("#app-main").focus({ preventScroll: true });
  if (viewName === "print") loadFiles().catch((error) => showToast(error.message));
  if (viewName === "admin") loadAdmin().catch((error) => showToast(error.message));
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function loadAdmin() {
  const response = await fetch(`${API}/admin/files`);
  if (!response.ok) throw new Error("Data simulasi admin tidak dapat dimuat.");
  const result = await response.json();
  $("#admin-file-count").textContent = result.files.length;
  $("#admin-db-size").textContent = formatBytes(result.databaseBytes);
  $("#admin-empty").hidden = result.files.length !== 0;
  $("#admin-file-list").innerHTML = result.files.map((file) => `
    <article class="admin-file-row">
      <div class="admin-file-main"><strong>${escapeHTML(file.name)}</strong><small>${file.id} · ${file.contentType} · ${formatBytes(file.encryptedSize)} tersimpan</small></div>
      <div class="cipher-preview"><span>awal blob (hex)</span>${escapeHTML(file.ciphertextPreview || "data terenkripsi")}</div>
      <button class="small-action" data-action="ciphertext" data-id="${file.id}">Unduh ciphertext</button>
    </article>`).join("");
  $("#admin-file-list").hidden = result.files.length === 0;
  if (result.files.length === 0) $("#admin-file-list").innerHTML = "";
}

async function encryptAndUpload(file) {
  if (!window.crypto?.subtle) {
    throw new Error("Browser ini belum mendukung Web Crypto. Buka melalui http://localhost:8000.");
  }
  if (file.size === 0 || file.size > MAX_FILE_BYTES) {
    throw new Error("Pilih file yang berukuran antara 1 byte dan 10 MB.");
  }
  if (!["application/pdf", "image/jpeg", "image/png"].includes(file.type)) {
    throw new Error("Format yang didukung: PDF, JPG, atau PNG.");
  }

  const button = $("#file-input");
  button.disabled = true;
  showToast("Mengenkripsi file di perangkat…");
  try {
    const plaintext = await file.arrayBuffer();
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
    const rawKey = new Uint8Array(await crypto.subtle.exportKey("raw", key));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext));
    const id = crypto.randomUUID();
    const response = await fetch(`${API}/files/${id}`, {
      method: "POST",
      headers: { ...CLIENT_HEADER, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: file.name,
        contentType: file.type,
        size: file.size,
        iv: safeBytesToBase64(iv),
        ciphertext: safeBytesToBase64(encrypted),
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "File tidak berhasil diunggah.");
    rememberKey(id, rawKey);
    showToast("File terenkripsi dan tersimpan. Kunci hanya ada di tab ini.");
    await loadFiles();
  } finally {
    button.disabled = false;
    button.value = "";
  }
}

async function decryptFile(id) {
  const file = app.files.find((item) => item.id === id);
  const encodedKey = storedKeys()[id];
  if (!file || !encodedKey) throw new Error("Kunci file tidak ada di tab ini. File tidak bisa dibuka.");

  const response = await fetch(`${API}/files/${id}/encrypted`, { headers: CLIENT_HEADER });
  if (!response.ok) throw new Error("Ciphertext tidak dapat diambil dari server.");
  const ciphertext = await response.arrayBuffer();
  const rawKey = base64ToBytes(encodedKey);
  const ivResponse = await fetch(`${API}/api-file-iv/${id}`, { headers: CLIENT_HEADER });
  if (!ivResponse.ok) throw new Error("Nonce enkripsi tidak ditemukan.");
  const { iv } = await ivResponse.json();
  const key = await crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: base64ToBytes(iv) }, key, ciphertext);
  return new Blob([plaintext], { type: file.contentType });
}

async function previewFile(id) {
  try {
    const blob = await decryptFile(id);
    if (app.previewUrl) URL.revokeObjectURL(app.previewUrl);
    app.previewUrl = URL.createObjectURL(blob);
    $("#preview-filename").textContent = app.files.find((item) => item.id === id).name;
    $("#preview-frame").src = app.previewUrl;
    $("#preview-dialog").showModal();
  } catch (error) {
    showToast(error.message);
  }
}

function clearPreview() {
  $("#preview-frame").src = "about:blank";
  if (app.previewUrl) URL.revokeObjectURL(app.previewUrl);
  app.previewUrl = null;
}

function openDeleteDialog(id) {
  app.deleteId = id;
  $("#confirm-dialog").showModal();
}

async function deleteFile() {
  const id = app.deleteId;
  if (!id) return;
  const button = $("#confirm-delete");
  button.disabled = true;
  button.textContent = "Menghapus…";
  try {
    const response = await fetch(`${API}/files/${id}`, { method: "DELETE", headers: CLIENT_HEADER });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "File tidak dapat dihapus.");
    forgetKey(id);
    app.files = app.files.filter((file) => file.id !== id);
    renderFiles();
    if (app.view === "admin") await loadAdmin();
    $("#confirm-dialog").close();
    showToast(`File dihapus dari database. ${result.remainingFiles} file tersisa.`);
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = "Hapus file";
    app.deleteId = null;
  }
}

async function downloadCiphertext(id) {
  try {
    const response = await fetch(`${API}/admin/files/${id}/ciphertext`);
    if (!response.ok) throw new Error("Ciphertext tidak tersedia.");
    const blob = await response.blob();
    const file = app.files.find((item) => item.id === id);
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `tidak-terbaca-${file?.name || "file"}.enc`;
    link.click();
    URL.revokeObjectURL(url);
    showToast("Yang diunduh hanya ciphertext; kunci tidak ada di server.");
  } catch (error) {
    showToast(error.message);
  }
}

function updateEstimate() {
  const price = $("#print-mode").value === "Berwarna" ? 1500 : 500;
  $("#estimate-price").textContent = `Rp${(price * app.copies).toLocaleString("id-ID")}`;
  $("#copies").textContent = app.copies;
}

document.addEventListener("click", (event) => {
  const viewButton = event.target.closest("[data-view]");
  if (viewButton) {
    event.preventDefault();
    setView(viewButton.dataset.view);
    return;
  }
  const actionButton = event.target.closest("[data-action]");
  if (actionButton) {
    const { action, id } = actionButton.dataset;
    if (action === "preview") previewFile(id);
    if (action === "delete") openDeleteDialog(id);
    if (action === "ciphertext") downloadCiphertext(id);
    return;
  }
  if (event.target.closest(".add-cart")) {
    showToast("Produk ditambahkan ke keranjang.");
  }
});

$("#menu-button").addEventListener("click", () => {
  const nav = $("#main-nav");
  const open = nav.classList.toggle("open");
  $("#menu-button").setAttribute("aria-expanded", String(open));
});

$("#file-input").addEventListener("change", (event) => {
  const [file] = event.target.files;
  if (file) encryptAndUpload(file).catch((error) => showToast(error.message));
});

$("#upload-drop").addEventListener("dragover", (event) => {
  event.preventDefault();
  $("#upload-drop").classList.add("drag-over");
});
$("#upload-drop").addEventListener("dragleave", () => $("#upload-drop").classList.remove("drag-over"));
$("#upload-drop").addEventListener("drop", (event) => {
  event.preventDefault();
  $("#upload-drop").classList.remove("drag-over");
  const [file] = event.dataTransfer.files;
  if (file) encryptAndUpload(file).catch((error) => showToast(error.message));
});

$("#refresh-files").addEventListener("click", () => loadFiles().catch((error) => showToast(error.message)));
$("#refresh-admin").addEventListener("click", () => loadAdmin().catch((error) => showToast(error.message)));
$("#empty-upload").addEventListener("click", () => $("#file-input").click());
$("#print-button").addEventListener("click", () => {
  const firstFile = app.files[0];
  if (firstFile) previewFile(firstFile.id);
});
$("#copies-minus").addEventListener("click", () => {
  app.copies = Math.max(1, app.copies - 1);
  updateEstimate();
});
$("#copies-plus").addEventListener("click", () => {
  app.copies = Math.min(99, app.copies + 1);
  updateEstimate();
});
$("#print-mode").addEventListener("change", updateEstimate);
$("#cancel-delete").addEventListener("click", () => $("#confirm-dialog").close());
$("#confirm-delete").addEventListener("click", deleteFile);
$("#close-preview").addEventListener("click", () => $("#preview-dialog").close());
$("#preview-dialog").addEventListener("close", clearPreview);
$("#print-preview").addEventListener("click", () => $("#preview-frame").contentWindow?.print());

$("#catalog-search").addEventListener("input", (event) => {
  const query = event.target.value.trim().toLocaleLowerCase("id");
  $$(".catalog-grid .product-card").forEach((card) => {
    card.hidden = !card.textContent.toLocaleLowerCase("id").includes(query);
  });
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") $("#main-nav").classList.remove("open");
});

updateEstimate();
loadFiles().catch((error) => {
  $("#file-count").textContent = "Backend belum terhubung";
  showToast(error.message);
});
