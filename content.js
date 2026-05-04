// コンテンツスクリプト: ページのテキストを抽出して検索する
function searchInPage(query) {
  const bodyText = document.body ? document.body.innerText : "";
  const lowerQuery = query.toLowerCase();
  const lowerText = bodyText.toLowerCase();

  if (!lowerText.includes(lowerQuery)) {
    return { found: false, snippets: [] };
  }

  // マッチ箇所の前後スニペットを抽出（最大5件）
  const snippets = [];
  let searchFrom = 0;
  let count = 0;

  while (count < 5) {
    const idx = lowerText.indexOf(lowerQuery, searchFrom);
    if (idx === -1) break;

    const start = Math.max(0, idx - 40);
    const end = Math.min(bodyText.length, idx + query.length + 40);
    let snippet = bodyText.substring(start, end).replace(/\s+/g, " ").trim();

    if (start > 0) snippet = "…" + snippet;
    if (end < bodyText.length) snippet = snippet + "…";

    snippets.push({
      text: snippet,
      matchStart: idx - start + (start > 0 ? 1 : 0),
      matchLength: query.length
    });

    searchFrom = idx + query.length;
    count++;
  }

  return { found: true, snippets };
}

// メッセージリスナー
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "searchInPage") {
    const result = searchInPage(request.query);
    sendResponse(result);
  }
  return true;
});
