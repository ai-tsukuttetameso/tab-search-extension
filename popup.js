const searchInput = document.getElementById("searchInput");
const resultsEl = document.getElementById("results");
const statusText = document.getElementById("statusText");
const countText = document.getElementById("countText");

let debounceTimer = null;

searchInput.addEventListener("input", () => {
  clearTimeout(debounceTimer);
  const query = searchInput.value.trim();

  if (query.length === 0) {
    showEmpty("キーワードを入力して全タブを横断検索");
    statusText.textContent = "全タブを検索します";
    countText.textContent = "";
    return;
  }

  if (query.length < 2) {
    showEmpty("2文字以上入力してください");
    return;
  }

  debounceTimer = setTimeout(() => doSearch(query), 300);
});

function showEmpty(msg) {
  resultsEl.innerHTML = `
    <div class="empty-state">
      <div class="empty-icon">⌕</div>
      <div class="empty-text">${msg}</div>
    </div>`;
}

function showLoading() {
  resultsEl.innerHTML = `
    <div class="loading">
      <div class="dots">
        <span></span><span></span><span></span>
      </div>
    </div>`;
}

async function doSearch(query) {
  showLoading();
  statusText.textContent = "検索中…";
  countText.textContent = "";

  try {
    const tabs = await chrome.tabs.query({});
    const results = [];

    await Promise.all(tabs.map(async (tab) => {
      const titleMatch = tab.title && tab.title.toLowerCase().includes(query.toLowerCase());
      let pageResult = { found: false, snippets: [] };

      // ページ内テキスト検索（http/httpsのみ）
      if (tab.url && (tab.url.startsWith("http://") || tab.url.startsWith("https://"))) {
        try {
          // content scriptを注入してから検索
          await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ["content.js"]
          });

          pageResult = await chrome.tabs.sendMessage(tab.id, {
            action: "searchInPage",
            query: query
          });
        } catch (e) {
          // アクセス不能なタブはスキップ
        }
      }

      if (titleMatch || pageResult.found) {
        results.push({ tab, titleMatch, pageResult, query });
      }
    }));

    renderResults(results, query);

  } catch (err) {
    showEmpty("エラーが発生しました");
    console.error(err);
  }
}

function highlightText(text, query) {
  if (!query) return escapeHtml(text);
  const escaped = escapeHtml(text);
  const escapedQuery = escapeHtml(query);
  const regex = new RegExp(`(${escapedQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi");
  return escaped.replace(regex, "<mark>$1</mark>");
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderResults(results, query) {
  if (results.length === 0) {
    showEmpty(`「${query}」は見つかりませんでした`);
    statusText.textContent = "結果なし";
    countText.textContent = "";
    return;
  }

  statusText.textContent = "検索完了";
  countText.innerHTML = `<span class="count">${results.length}</span> 件のタブ`;

  resultsEl.innerHTML = "";

  results.forEach(({ tab, titleMatch, pageResult, query }, i) => {
    const card = document.createElement("div");
    card.className = "tab-card";
    card.style.animationDelay = `${i * 40}ms`;

    const snippetCount = pageResult.snippets?.length || 0;
    const totalMatches = (titleMatch ? 1 : 0) + snippetCount;

    const faviconHtml = tab.favIconUrl
      ? `<img class="tab-favicon" src="${escapeHtml(tab.favIconUrl)}" onerror="this.outerHTML='<div class=tab-favicon-placeholder></div>'">`
      : `<div class="tab-favicon-placeholder"></div>`;

    const titleHtml = highlightText(tab.title || "無題", query);
    const urlShort = tab.url ? tab.url.replace(/^https?:\/\//, "").split("/")[0] : "";

    let snippetsHtml = "";
    if (pageResult.snippets && pageResult.snippets.length > 0) {
      snippetsHtml = `<div class="snippets">`;
      pageResult.snippets.forEach(s => {
        snippetsHtml += `<div class="snippet">${highlightText(s.text, query)}</div>`;
      });
      snippetsHtml += `</div>`;
    }

    card.innerHTML = `
      <div class="tab-header">
        ${faviconHtml}
        <div class="tab-title">${titleHtml}</div>
        <div class="tab-match-badge">${totalMatches} 件</div>
      </div>
      <div class="tab-url">${escapeHtml(urlShort)}</div>
      ${snippetsHtml}
    `;

    // クリックでタブに移動
    card.addEventListener("click", () => {
      chrome.tabs.update(tab.id, { active: true });
      chrome.windows.update(tab.windowId, { focused: true });
    });

    resultsEl.appendChild(card);
  });
}
