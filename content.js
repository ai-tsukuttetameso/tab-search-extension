// content.js v2 — duplicate injection safe
if (typeof window.__tabSearchV2 === 'undefined') {
  window.__tabSearchV2 = true

  chrome.runtime.onMessage.addListener((req, _sender, sendResponse) => {
    if (req.action === 'searchInPage') {
      try {
        sendResponse(searchInPage(req))
      } catch {
        sendResponse({ found: false, snippets: [] })
      }
      return false
    }
    if (req.action === 'highlightAndScroll') {
      try { highlightAndScroll(req.query) } catch { /* ignore */ }
      sendResponse({ ok: true })
      return false
    }
    // 未知のアクションには応答しない（return true を返さない）
  })
}

function toHiragana(s) {
  return s.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
}

function normStr(s, { caseSensitive, normalize }) {
  let r = String(s).normalize('NFKC')
  if (!caseSensitive) r = r.toLowerCase()
  if (normalize) r = toHiragana(r)
  return r
}

function searchInPage({ query, terms, mode = 'or', caseSensitive = false, normalize = true }) {
  const bodyText = document.body ? document.body.innerText : ''
  if (!bodyText) return { found: false, snippets: [] }

  const opts = { caseSensitive, normalize }
  const normText = normStr(bodyText, opts)
  const normTerms = (terms && terms.length ? terms : [query]).map(t => normStr(t, opts))

  const found = mode === 'and'
    ? normTerms.every(t => normText.includes(t))
    : normTerms.some(t => normText.includes(t))

  if (!found) return { found: false, snippets: [] }

  // Extract snippets around matches (Japanese-aware sentence splitting)
  const sentences = bodyText.split(/(?<=[。！？\n])|(?<=\. )/).filter(s => s.trim().length > 4)
  const snippets = []

  for (const sentence of sentences) {
    if (snippets.length >= 5) break
    const normS = normStr(sentence, opts)
    const hit = mode === 'and'
      ? normTerms.every(t => normS.includes(t))
      : normTerms.some(t => normS.includes(t))
    if (hit) {
      const text = sentence.trim().slice(0, 120)
      snippets.push({ text, matchStart: 0, matchLength: 0 })
    }
  }

  // Fallback: raw context window around first match
  if (!snippets.length) {
    const idx = normText.indexOf(normTerms[0])
    if (idx >= 0) {
      const start = Math.max(0, idx - 40)
      const end = Math.min(bodyText.length, idx + normTerms[0].length + 80)
      const text = (start > 0 ? '…' : '') + bodyText.slice(start, end).replace(/\s+/g, ' ').trim()
      snippets.push({ text, matchStart: 0, matchLength: 0 })
    }
  }

  return { found: true, snippets }
}

function highlightAndScroll(query) {
  // Remove previous highlights
  document.querySelectorAll('.tshl').forEach(el => {
    const parent = el.parentNode
    el.replaceWith(document.createTextNode(el.textContent))
    parent?.normalize()
  })
  if (!query) return

  const lq = query.toLowerCase()
  let first = null

  if (!document.body) return

  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const tag = node.parentElement?.tagName?.toUpperCase() || ''
      return ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT'].includes(tag)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT
    }
  })

  const nodes = []
  let node
  while ((node = walker.nextNode())) {
    if (node.textContent.toLowerCase().includes(lq)) nodes.push(node)
  }

  for (const tn of nodes.slice(0, 20)) {
    const text = tn.textContent
    const lt = text.toLowerCase()
    const frag = document.createDocumentFragment()
    let last = 0, idx = lt.indexOf(lq)
    while (idx >= 0) {
      if (idx > last) frag.appendChild(document.createTextNode(text.slice(last, idx)))
      const mark = document.createElement('mark')
      mark.className = 'tshl'
      mark.style.cssText = 'background:#ffd700;color:#000;border-radius:2px;padding:0 2px'
      mark.textContent = text.slice(idx, idx + query.length)
      frag.appendChild(mark)
      if (!first) first = mark
      last = idx + query.length
      idx = lt.indexOf(lq, last)
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)))
    tn.parentNode?.replaceChild(frag, tn)
  }

  first?.scrollIntoView({ behavior: 'smooth', block: 'center' })
}
