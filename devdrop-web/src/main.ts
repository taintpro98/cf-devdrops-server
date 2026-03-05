import "./main.css";

const STORAGE_KEY = "devdrop-api-url";
const DEFAULT_API_URL = "http://localhost:8787";

function getApiUrl(): string {
  return localStorage.getItem(STORAGE_KEY) || DEFAULT_API_URL;
}

function setApiUrl(url: string): void {
  localStorage.setItem(STORAGE_KEY, url);
}

interface DropResponse {
  id: string;
  token: string;
  uploadUrl: string;
  shareUrl: string;
  expiresAt: number;
}

async function createDrop(
  apiUrl: string,
  filename: string,
  contentType: string,
  expiresInSeconds: number
): Promise<DropResponse> {
  const res = await fetch(`${apiUrl}/drops`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      filename,
      contentType,
      expiresInSeconds,
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Failed to create drop: ${res.status}`);
  }
  return res.json();
}

async function uploadFile(
  uploadUrl: string,
  file: File
): Promise<{ ok: boolean; id: string }> {
  const formData = new FormData();
  formData.append("file", file);

  const res = await fetch(uploadUrl, {
    method: "POST",
    body: formData,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || `Upload failed: ${res.status}`);
  }
  return res.json();
}

function render(): void {
  const apiUrl = getApiUrl();
  const root = document.getElementById("root")!;

  root.innerHTML = `
    <div class="app">
      <header class="header">
        <h1>DevDrop</h1>
        <p class="tagline">Share files with expiring links</p>
      </header>

      <div class="config">
        <label for="api-url">API URL</label>
        <div class="config-row">
          <input
            id="api-url"
            type="text"
            value="${apiUrl}"
            placeholder="http://localhost:8787 or https://devdrop-api.xxx.workers.dev"
          />
          <button id="save-url" type="button">Save</button>
        </div>
      </div>

      <main class="main">
        <section class="upload-card">
          <h2>Upload a file</h2>
          <form id="upload-form">
            <div class="field">
              <label for="file">Choose file</label>
              <input id="file" type="file" required />
            </div>
            <div class="field">
              <label for="expiry">Expires in</label>
              <select id="expiry">
                <option value="3600">1 hour</option>
                <option value="86400" selected>24 hours</option>
                <option value="604800">7 days</option>
              </select>
            </div>
            <button type="submit" id="submit-btn">Create & Upload</button>
          </form>
        </section>

        <section id="result" class="result-card hidden">
          <h2>Share link</h2>
          <div class="share-row">
            <input id="share-url" type="text" readonly />
            <button id="copy-btn" type="button">Copy</button>
          </div>
          <p class="hint">Anyone with this link can download the file until it expires.</p>
        </section>

        <section id="error" class="error-card hidden">
          <h2>Error</h2>
          <p id="error-msg"></p>
        </section>
      </main>

      <footer class="footer">
        <a href="${apiUrl}/docs" target="_blank" rel="noopener">API Docs</a>
      </footer>
    </div>
  `;

  // Event listeners
  document.getElementById("save-url")!.addEventListener("click", () => {
    const input = document.getElementById("api-url") as HTMLInputElement;
    const url = input.value.trim().replace(/\/$/, "");
    if (url) {
      setApiUrl(url);
      input.value = url;
      render();
    }
  });

  document.getElementById("upload-form")!.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fileInput = document.getElementById("file") as HTMLInputElement;
    const expirySelect = document.getElementById("expiry") as HTMLSelectElement;
    const submitBtn = document.getElementById("submit-btn") as HTMLButtonElement;
    const resultSection = document.getElementById("result")!;
    const errorSection = document.getElementById("error")!;

    const file = fileInput.files?.[0];
    if (!file) return;

    resultSection.classList.add("hidden");
    errorSection.classList.add("hidden");
    submitBtn.disabled = true;
    submitBtn.textContent = "Uploading...";

    try {
      const baseUrl = getApiUrl();
      const expiresIn = parseInt(expirySelect.value, 10);

      const drop = await createDrop(
        baseUrl,
        file.name,
        file.type || "application/octet-stream",
        expiresIn
      );

      await uploadFile(drop.uploadUrl, file);

      const shareInput = document.getElementById("share-url") as HTMLInputElement;
      shareInput.value = drop.shareUrl;
      resultSection.classList.remove("hidden");
      fileInput.value = "";
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Upload failed";
      (document.getElementById("error-msg")!).textContent = msg;
      errorSection.classList.remove("hidden");
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = "Create & Upload";
    }
  });

  document.getElementById("copy-btn")!.addEventListener("click", () => {
    const input = document.getElementById("share-url") as HTMLInputElement;
    input.select();
    navigator.clipboard.writeText(input.value);
    const btn = document.getElementById("copy-btn")!;
    btn.textContent = "Copied!";
    setTimeout(() => (btn.textContent = "Copy"), 2000);
  });
}

document.addEventListener("DOMContentLoaded", render);
