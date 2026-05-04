'use strict'

// ================================================================
// DOM
// ================================================================
const $ = id => document.getElementById(id)
const searchInput  = $('searchInput')
const resultsEl    = $('results')
const statusText   = $('statusText')
const countText    = $('countText')
const optCase      = $('optCase')
const optNorm      = $('optNorm')
const optRegex     = $('optRegex')
const modeOR       = $('modeOR')
const modeAND      = $('modeAND')
const historyRow   = $('historyRow')
const groupFilter  = $('groupFilter')
const resultsToolbar = $('resultsToolbar')
const copyUrlsBtn  = $('copyUrlsBtn')
const exportBtn    = $('exportBtn')
const exportMenu   = $('exportMenu')
const settingsPanel = $('settingsPanel')
const statsPanel   = $('statsPanel')
const statsBody    = $('statsBody')
const excludeInput = $('excludeInput')
const excludeList  = $('excludeList')

// ================================================================
// STATE
// ================================================================
const state = {
  results: [],
  pinnedIds: new Set(),
  excludedDomains: [],
  history: [],
  groups: [],
  selectedGroupId: null,
  currentQuery: '',
  currentMatcher: null,
  options: { caseSensitive: false, normalize: true, regex: false, mode: 'OR', theme: 'dark', accentColor: '#7cffb2', textColor: '', hintColor: '', placeholderColor: '' },
}

// ================================================================
// STORAGE
// ================================================================
async function loadStorage() {
  return new Promise(resolve => {
    chrome.storage.local.get(['options', 'pinnedIds', 'excludedDomains', 'history'], data => {
      if (data.options)          Object.assign(state.options, data.options)
      if (data.pinnedIds)        state.pinnedIds = new Set(data.pinnedIds)
      if (data.excludedDomains)  state.excludedDomains = data.excludedDomains
      if (data.history)          state.history = data.history
      resolve()
    })
  })
}

function saveStorage() {
  chrome.storage.local.set({
    options:          state.options,
    pinnedIds:        [...state.pinnedIds],
    excludedDomains:  state.excludedDomains,
    history:          state.history,
  })
}

// ================================================================
// UTILS
// ================================================================
function escHtml(s) {
  return String(s)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;')
}
function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }
function getDomain(url) { try { return new URL(url).hostname } catch { return '' } }

// ================================================================
// NORMALIZATION
// ================================================================
function toHiragana(s) {
  return s.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
}
function normStr(s) {
  let r = String(s).normalize('NFKC')
  if (!state.options.caseSensitive) r = r.toLowerCase()
  if (state.options.normalize) r = toHiragana(r)
  return r
}

// ================================================================
// MATCHERS
// ================================================================
function buildMatcher(raw) {
  const q = raw.trim()

  // /pattern/flags → regex
  if (state.options.regex) {
    const m = q.match(/^\/(.+)\/([gimsuy]*)$/)
    if (m) {
      try {
        const flags = m[2] || (state.options.caseSensitive ? '' : 'i')
        return { type: 'regex', re: new RegExp(m[1], flags), raw: q }
      } catch (e) {
        return { type: 'error', message: e.message }
      }
    }
  }

  // Explicit AND / OR operators
  if (q.includes(' AND ')) {
    const terms = q.split(' AND ').map(t => t.trim()).filter(Boolean)
    return { type: 'and', terms, raw: q }
  }
  if (q.includes(' OR ')) {
    const terms = q.split(' OR ').map(t => t.trim()).filter(Boolean)
    return { type: 'or', terms, raw: q }
  }

  // Space-split + mode toggle
  const terms = q.split(/\s+/).filter(Boolean)
  return { type: state.options.mode.toLowerCase(), terms, raw: q }
}

function testMatch(text, matcher) {
  if (!text || matcher.type === 'error') return false
  if (matcher.type === 'regex') return matcher.re.test(text)
  const n = normStr(text)
  const check = t => n.includes(normStr(t))
  return matcher.type === 'and' ? matcher.terms.every(check) : matcher.terms.some(check)
}

// Highlight matches in text → HTML string
function hlText(text, matcher) {
  if (!text || matcher.type === 'error') return escHtml(text || '')

  if (matcher.type === 'regex') {
    const re = new RegExp(matcher.re.source, 'g' + matcher.re.flags.replace(/g/g, ''))
    const parts = []; let last = 0, m
    while ((m = re.exec(text)) !== null) {
      parts.push(escHtml(text.slice(last, m.index)))
      parts.push(`<mark>${escHtml(m[0])}</mark>`)
      last = m.index + m[0].length
      if (!m[0].length) re.lastIndex++
    }
    return parts.join('') + escHtml(text.slice(last))
  }

  // Find match intervals on normalized text, map back to original positions
  const intervals = []
  const normT = normStr(text)
  for (const term of matcher.terms) {
    const nt = normStr(term); if (!nt) continue
    let i = 0
    while (true) {
      const pos = normT.indexOf(nt, i)
      if (pos < 0) break
      intervals.push([pos, pos + nt.length])
      i = pos + Math.max(1, nt.length)
    }
  }
  if (!intervals.length) return escHtml(text)

  intervals.sort((a, b) => a[0] - b[0])
  const merged = [[...intervals[0]]]
  for (let i = 1; i < intervals.length; i++) {
    const last = merged[merged.length - 1]
    if (intervals[i][0] <= last[1]) last[1] = Math.max(last[1], intervals[i][1])
    else merged.push([...intervals[i]])
  }
  let html = '', pos = 0
  for (const [s, e] of merged) {
    html += escHtml(text.slice(pos, s))
    html += `<mark>${escHtml(text.slice(s, e))}</mark>`
    pos = e
  }
  return html + escHtml(text.slice(pos))
}

// ================================================================
// SEARCH
// ================================================================
let debounceTimer = null

function triggerSearch() {
  clearTimeout(debounceTimer)
  const query = searchInput.value.trim()
  state.currentQuery = query

  if (!query) {
    renderEmpty('キーワードを入力して全タブを横断検索')
    statusText.textContent = '全タブを検索します'
    countText.textContent = ''
    resultsToolbar.style.display = 'none'
    renderHistoryRow()
    return
  }
  if (query.length < 2) {
    renderEmpty('2文字以上入力してください')
    return
  }
  historyRow.style.display = 'none'
  debounceTimer = setTimeout(() => doSearch(query), 280)
}

// タイムアウト付き Promise ラッパー
function withTimeout(promise, ms = 3000) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms)),
  ])
}

async function doSearch(query) {
  renderLoading()
  statusText.textContent = '検索中…'
  countText.textContent = ''

  const matcher = buildMatcher(query)
  state.currentMatcher = matcher

  if (matcher.type === 'error') {
    renderEmpty(`正規表現エラー: ${matcher.message}`)
    statusText.textContent = 'エラー'
    return
  }

  try {
    let tabs = await chrome.tabs.query({})

    // Group filter
    if (state.selectedGroupId !== null) {
      tabs = tabs.filter(t => t.groupId === state.selectedGroupId)
    }
    // Excluded domains
    tabs = tabs.filter(t => {
      const d = getDomain(t.url || '')
      return !state.excludedDomains.some(ex => d.includes(ex))
    })

    const results = []
    await Promise.all(tabs.map(async tab => {
      const titleMatch = testMatch(tab.title || '', matcher)
      const urlMatch   = testMatch(tab.url   || '', matcher)
      let pageResult   = { found: false, snippets: [] }

      if (tab.url?.startsWith('http')) {
        try {
          await withTimeout(
            chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] })
          )
          pageResult = await withTimeout(
            chrome.tabs.sendMessage(tab.id, {
              action: 'searchInPage',
              query: matcher.raw,
              terms: matcher.terms || [matcher.raw],
              mode: matcher.type === 'and' ? 'and' : 'or',
              caseSensitive: state.options.caseSensitive,
              normalize: state.options.normalize,
            })
          )
        } catch { /* inaccessible or timed out — skip */ }
      }

      if (titleMatch || urlMatch || pageResult.found) {
        results.push({ tab, titleMatch, urlMatch, pageResult })
      }
    }))

    state.results = results
    addHistory(query)
    renderResults(matcher)

  } catch (err) {
    renderEmpty('エラーが発生しました')
    console.error(err)
  }
}

// ================================================================
// RENDER
// ================================================================
function renderEmpty(msg) {
  resultsEl.innerHTML = `<div class="empty-state"><div class="empty-icon">⌕</div><div class="empty-text">${escHtml(msg)}</div></div>`
  resultsToolbar.style.display = 'none'
}

function renderLoading() {
  resultsEl.innerHTML = `<div class="loading"><div class="dots"><span></span><span></span><span></span></div></div>`
}

function renderResults(matcher) {
  if (!state.results.length) {
    renderEmpty(`「${escHtml(state.currentQuery)}」は見つかりませんでした`)
    statusText.textContent = '結果なし'
    countText.textContent = ''
    resultsToolbar.style.display = 'none'
    return
  }

  statusText.textContent = '検索完了'
  countText.innerHTML = `<span class="count">${state.results.length}</span> 件`
  resultsToolbar.style.display = 'flex'

  const sorted = [...state.results].sort((a, b) => {
    const ap = state.pinnedIds.has(a.tab.id) ? 0 : 1
    const bp = state.pinnedIds.has(b.tab.id) ? 0 : 1
    return ap - bp
  })

  resultsEl.innerHTML = ''
  sorted.forEach((item, i) => resultsEl.appendChild(makeCard(item, matcher, i)))
}

function makeCard({ tab, titleMatch, urlMatch, pageResult }, matcher, i) {
  const card = document.createElement('div')
  card.className = 'tab-card' + (state.pinnedIds.has(tab.id) ? ' is-pinned' : '')
  card.tabIndex = 0
  card.style.animationDelay = `${i * 25}ms`

  const isPinned  = state.pinnedIds.has(tab.id)
  const snippets  = pageResult.snippets || []
  const matchCount = (titleMatch ? 1 : 0) + (urlMatch ? 1 : 0) + snippets.length
  const domain = getDomain(tab.url || '')

  const faviconHtml = tab.favIconUrl
    ? `<img class="tab-favicon" src="${escHtml(tab.favIconUrl)}" onerror="this.outerHTML='<div class=tab-favicon-placeholder></div>'">`
    : `<div class="tab-favicon-placeholder"></div>`

  let snippetsHtml = ''
  if (snippets.length) {
    snippetsHtml = '<div class="snippets">' +
      snippets.map(s => `<div class="snippet">${hlText(s.text, matcher)}</div>`).join('') +
      '</div>'
  }

  card.innerHTML = `
    <div class="tab-header">
      ${isPinned ? '<span class="pin-star" title="ピン留め済み">★</span>' : ''}
      ${faviconHtml}
      <div class="tab-title">${hlText(tab.title || '無題', matcher)}</div>
      <div class="tab-match-badge">${matchCount}件</div>
      <button class="pin-btn ${isPinned ? 'pinned' : ''}" data-id="${tab.id}" title="${isPinned ? 'ピン解除' : 'ピン留め'}">${isPinned ? '★' : '☆'}</button>
    </div>
    <div class="tab-url">${urlMatch ? hlText(domain, matcher) : escHtml(domain)}</div>
    ${snippetsHtml}
  `

  // Navigate to tab + highlight jump
  card.addEventListener('click', async e => {
    if (e.target.classList.contains('pin-btn')) return
    if (pageResult.found) {
      try {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] })
        chrome.tabs.sendMessage(tab.id, { action: 'highlightAndScroll', query: state.currentQuery })
      } catch { /* ignore */ }
    }
    chrome.tabs.update(tab.id, { active: true })
    chrome.windows.update(tab.windowId, { focused: true })
  })

  // Pin toggle
  card.querySelector('.pin-btn').addEventListener('click', e => {
    e.stopPropagation()
    const id = parseInt(e.currentTarget.dataset.id)
    state.pinnedIds.has(id) ? state.pinnedIds.delete(id) : state.pinnedIds.add(id)
    saveStorage()
    renderResults(state.currentMatcher)
  })

  return card
}

// ================================================================
// HISTORY
// ================================================================
function addHistory(query) {
  state.history = [query, ...state.history.filter(h => h !== query)].slice(0, 10)
  saveStorage()
}

function renderHistoryRow() {
  if (!state.history.length) { historyRow.style.display = 'none'; return }
  historyRow.innerHTML =
    '<span class="history-label">🕐</span>' +
    state.history.slice(0, 8).map(h =>
      `<button class="history-pill">${escHtml(h)}</button>`
    ).join('') +
    '<button class="history-clear" title="履歴をクリア">✕</button>'
  historyRow.style.display = 'flex'

  historyRow.querySelectorAll('.history-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      searchInput.value = btn.textContent
      triggerSearch()
    })
  })
  historyRow.querySelector('.history-clear').addEventListener('click', () => {
    state.history = []
    saveStorage()
    historyRow.style.display = 'none'
  })
}

// ================================================================
// GROUP FILTER
// ================================================================
async function loadGroups() {
  try {
    if (!chrome.tabGroups) return
    state.groups = await chrome.tabGroups.query({})
    if (!state.groups.length) return

    groupFilter.innerHTML =
      '<span class="group-label">グループ:</span>' +
      `<button class="group-chip ${state.selectedGroupId === null ? 'active' : ''}" data-id="null">すべて</button>` +
      state.groups.map(g =>
        `<button class="group-chip color-${g.color} ${state.selectedGroupId === g.id ? 'active' : ''}" data-id="${g.id}">
          ${escHtml(g.title || '名前なし')}
        </button>`
      ).join('')
    groupFilter.style.display = 'flex'

    groupFilter.querySelectorAll('.group-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedGroupId = btn.dataset.id === 'null' ? null : parseInt(btn.dataset.id)
        groupFilter.querySelectorAll('.group-chip').forEach(b => b.classList.remove('active'))
        btn.classList.add('active')
        if (state.currentQuery.length >= 2) triggerSearch()
      })
    })
  } catch { /* tabGroups API unavailable */ }
}

// ================================================================
// COPY / EXPORT
// ================================================================
function copyUrls() {
  const text = state.results.map(r => r.tab.url).filter(Boolean).join('\n')
  navigator.clipboard.writeText(text).then(() => {
    copyUrlsBtn.textContent = '✓ コピー済み'
    setTimeout(() => { copyUrlsBtn.textContent = '📋 URLをコピー' }, 1600)
  })
}

function exportResults(format) {
  const res = state.results
  let content = '', ext = 'txt', mime = 'text/plain'

  if (format === 'markdown') {
    content = `# Tab Search: \`${state.currentQuery}\`\n\n` +
      res.map(r => `- [${(r.tab.title || '無題').replace(/[\[\]]/g, '')}](${r.tab.url})`).join('\n')
    ext = 'md'; mime = 'text/markdown'
  } else if (format === 'csv') {
    content = '"title","url"\n' +
      res.map(r =>
        `"${(r.tab.title || '').replace(/"/g, '""')}","${(r.tab.url || '').replace(/"/g, '""')}"`
      ).join('\n')
    ext = 'csv'; mime = 'text/csv'
  } else {
    content = res.map(r => `${r.tab.title || '無題'}\n${r.tab.url}`).join('\n\n')
  }

  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(new Blob([content], { type: mime })),
    download: `tab-search-${Date.now()}.${ext}`,
  })
  a.click()
  URL.revokeObjectURL(a.href)
  exportMenu.classList.remove('open')
}

// ================================================================
// APPEARANCE / THEME
// ================================================================
const DARK_VARS = {
  '--bg': '#0d0d0f', '--surface': '#16161a', '--surface2': '#1e1e24',
  '--border': '#2a2a32', '--muted': '#5a5a72', '--text-default': '#e8e8f0',
  '--hint-default': '#9090aa', '--placeholder-default': '#5a5a72',
}
const LIGHT_VARS = {
  '--bg': '#f5f5f8', '--surface': '#ffffff', '--surface2': '#ebebf0',
  '--border': '#d0d0da', '--muted': '#8080a0', '--text-default': '#1a1a2e',
  '--hint-default': '#7070a0', '--placeholder-default': '#8080a0',
}

function applyTheme() {
  const root = document.documentElement
  const vars = state.options.theme === 'light' ? LIGHT_VARS : DARK_VARS
  Object.entries(vars).forEach(([k, v]) => { if (!k.endsWith('-default')) root.style.setProperty(k, v) })
  root.style.setProperty('--text', state.options.textColor || vars['--text-default'])
  root.style.setProperty('--hint',        state.options.hintColor        || vars['--hint-default'])
  root.style.setProperty('--placeholder', state.options.placeholderColor || vars['--placeholder-default'])

  const accent = state.options.accentColor || '#7cffb2'
  root.style.setProperty('--accent', accent)
  const r = parseInt(accent.slice(1, 3), 16)
  const g = parseInt(accent.slice(3, 5), 16)
  const b = parseInt(accent.slice(5, 7), 16)
  root.style.setProperty('--accent-dim',  `rgba(${r},${g},${b},0.15)`)
  root.style.setProperty('--accent-dim2', `rgba(${r},${g},${b},0.07)`)

  $('themeBtn').textContent = state.options.theme === 'light' ? '☀️' : '🌙'
  $('themeDark')?.classList.toggle('active', state.options.theme !== 'light')
  $('themeLight')?.classList.toggle('active', state.options.theme === 'light')
}

const ACCENT_PRESETS = ['#7cffb2', '#60a5fa', '#c4b5fd', '#f9a8d4', '#fb923c', '#fde68a', '#ff6b6b']
const TEXT_PRESETS_DARK  = ['#e8e8f0', '#bfdbfe', '#a7f3d0', '#fde68a', '#fca5a5']
const TEXT_PRESETS_LIGHT = ['#1a1a2e', '#1e3a8a', '#14532d', '#78350f', '#4a044e']
const HINT_PRESETS_DARK        = ['#9090aa', '#a0a8c0', '#80b0b0', '#a0b880', '#c0a060', '#cc8888']
const HINT_PRESETS_LIGHT       = ['#7070a0', '#5080b0', '#508080', '#607040', '#905030', '#904060']
const PLACEHOLDER_PRESETS_DARK  = ['#5a5a72', '#6a7a9a', '#5a8a8a', '#7a8a5a', '#9a8050', '#9a5050']
const PLACEHOLDER_PRESETS_LIGHT = ['#9090b0', '#7090c0', '#609090', '#708060', '#a07040', '#a06060']

function renderSwatches(containerId, presets, selected, onChange, includeReset) {
  const container = $(containerId)
  if (!container) return

  const isCustom = selected && !presets.includes(selected)

  let html = ''
  if (includeReset) {
    html += `<button class="swatch-reset ${!selected ? 'active' : ''}" data-color="">既定</button>`
  }
  presets.forEach(color => {
    html += `<button class="swatch ${selected === color ? 'active' : ''}" style="background:${color}" data-color="${color}" title="${color}"></button>`
  })
  html += `<input type="color" class="color-custom" value="${isCustom ? selected : '#ffffff'}" title="カスタムカラー">`

  container.innerHTML = html

  container.querySelectorAll('.swatch, .swatch-reset').forEach(btn => {
    btn.addEventListener('click', () => onChange(btn.dataset.color))
  })
  container.querySelector('.color-custom').addEventListener('input', e => onChange(e.target.value))
}

function renderAppearanceSettings() {
  applyTheme()
  const isLight = state.options.theme === 'light'
  renderSwatches('accentSwatches',      ACCENT_PRESETS,                                               state.options.accentColor,      onAccentChange,      false)
  renderSwatches('textSwatches',        isLight ? TEXT_PRESETS_LIGHT : TEXT_PRESETS_DARK,             state.options.textColor,        onTextChange,        true)
  renderSwatches('hintSwatches',        isLight ? HINT_PRESETS_LIGHT : HINT_PRESETS_DARK,             state.options.hintColor,        onHintChange,        true)
  renderSwatches('placeholderSwatches', isLight ? PLACEHOLDER_PRESETS_LIGHT : PLACEHOLDER_PRESETS_DARK, state.options.placeholderColor, onPlaceholderChange, true)
}

function onAccentChange(color) {
  state.options.accentColor = color; saveStorage(); applyTheme()
  renderSwatches('accentSwatches', ACCENT_PRESETS, state.options.accentColor, onAccentChange, false)
}
function onTextChange(color) {
  state.options.textColor = color; saveStorage(); applyTheme()
  const presets = state.options.theme === 'light' ? TEXT_PRESETS_LIGHT : TEXT_PRESETS_DARK
  renderSwatches('textSwatches', presets, state.options.textColor, onTextChange, true)
}
function onHintChange(color) {
  state.options.hintColor = color; saveStorage(); applyTheme()
  const presets = state.options.theme === 'light' ? HINT_PRESETS_LIGHT : HINT_PRESETS_DARK
  renderSwatches('hintSwatches', presets, state.options.hintColor, onHintChange, true)
}
function onPlaceholderChange(color) {
  state.options.placeholderColor = color; saveStorage(); applyTheme()
  const presets = state.options.theme === 'light' ? PLACEHOLDER_PRESETS_LIGHT : PLACEHOLDER_PRESETS_DARK
  renderSwatches('placeholderSwatches', presets, state.options.placeholderColor, onPlaceholderChange, true)
}

// ================================================================
// SETTINGS
// ================================================================
function renderExcludeList() {
  excludeList.innerHTML = state.excludedDomains.map((d, i) =>
    `<div class="exclude-item">
      <span>${escHtml(d)}</span>
      <button class="exclude-remove" data-i="${i}">✕</button>
    </div>`
  ).join('')
  excludeList.querySelectorAll('.exclude-remove').forEach(btn => {
    btn.addEventListener('click', () => {
      state.excludedDomains.splice(+btn.dataset.i, 1)
      saveStorage()
      renderExcludeList()
    })
  })
}

function addExcludeDomain() {
  const v = excludeInput.value.trim().toLowerCase()
  if (!v || state.excludedDomains.includes(v)) return
  state.excludedDomains.push(v)
  excludeInput.value = ''
  saveStorage()
  renderExcludeList()
}

// ================================================================
// STATS
// ================================================================
async function renderStats() {
  statsBody.innerHTML = `<div class="loading"><div class="dots"><span></span><span></span><span></span></div></div>`
  const tabs = await chrome.tabs.query({})
  const wins = new Set(tabs.map(t => t.windowId)).size

  const domCount = {}
  tabs.forEach(t => {
    const d = getDomain(t.url || '')
    if (d) domCount[d] = (domCount[d] || 0) + 1
  })
  const topDomains = Object.entries(domCount).sort((a, b) => b[1] - a[1]).slice(0, 5)

  const withAccess = tabs.filter(t => t.lastAccessed).sort((a, b) => a.lastAccessed - b.lastAccessed)
  const oldest = withAccess[0]
  let ageStr = '—'
  if (oldest) {
    const ms = Date.now() - oldest.lastAccessed
    const days  = Math.floor(ms / 86400000)
    const hours = Math.floor(ms / 3600000)
    const mins  = Math.floor(ms / 60000)
    ageStr = days > 0 ? `${days}日前` : hours > 0 ? `${hours}時間前` : `${mins}分前`
  }

  statsBody.innerHTML = `
    <div class="stat-row"><span class="stat-label">開いているタブ</span><span class="stat-value">${tabs.length} 個</span></div>
    <div class="stat-row"><span class="stat-label">ウィンドウ数</span><span class="stat-value">${wins} 個</span></div>
    ${state.groups.length ? `<div class="stat-row"><span class="stat-label">グループ数</span><span class="stat-value">${state.groups.length} 個</span></div>` : ''}
    <div class="stat-row"><span class="stat-label">最終アクセスが最も古いタブ</span><span class="stat-value">${ageStr}</span></div>
    <div class="stat-section-label">ドメイン別 Top 5</div>
    ${topDomains.map(([d, n]) =>
      `<div class="stat-row"><span class="stat-label">${escHtml(d)}</span><span class="stat-value">${n} タブ</span></div>`
    ).join('')}
  `
}

// ================================================================
// OPTIONS UI SYNC
// ================================================================
function syncOptions() {
  optCase.classList.toggle('active', state.options.caseSensitive)
  optNorm.classList.toggle('active', state.options.normalize)
  optRegex.classList.toggle('active', state.options.regex)
  modeOR.classList.toggle('active',  state.options.mode === 'OR')
  modeAND.classList.toggle('active', state.options.mode === 'AND')
}

function toggleOpt(key, btn) {
  state.options[key] = !state.options[key]
  syncOptions(); saveStorage()
  if (state.currentQuery.length >= 2) triggerSearch()
}

// ================================================================
// KEYBOARD NAVIGATION
// ================================================================
searchInput.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    resultsEl.querySelector('.tab-card')?.focus()
  }
})

resultsEl.addEventListener('keydown', e => {
  const cards = [...resultsEl.querySelectorAll('.tab-card')]
  const idx   = cards.indexOf(document.activeElement)
  if (e.key === 'ArrowDown') { e.preventDefault(); cards[Math.min(idx + 1, cards.length - 1)]?.focus() }
  if (e.key === 'ArrowUp')   { e.preventDefault(); idx <= 0 ? searchInput.focus() : cards[idx - 1]?.focus() }
  if (e.key === 'Enter' && document.activeElement?.classList.contains('tab-card')) { e.preventDefault(); document.activeElement.click() }
  if (e.key === 'Escape')    { searchInput.focus() }
})

// ================================================================
// EVENT LISTENERS
// ================================================================
searchInput.addEventListener('input', triggerSearch)
searchInput.addEventListener('focus', () => { if (!searchInput.value.trim()) renderHistoryRow() })

optCase.addEventListener('click',  () => toggleOpt('caseSensitive', optCase))
optNorm.addEventListener('click',  () => toggleOpt('normalize', optNorm))
optRegex.addEventListener('click', () => toggleOpt('regex', optRegex))

modeOR.addEventListener('click',  () => { state.options.mode = 'OR';  syncOptions(); saveStorage(); if (state.currentQuery.length >= 2) triggerSearch() })
modeAND.addEventListener('click', () => { state.options.mode = 'AND'; syncOptions(); saveStorage(); if (state.currentQuery.length >= 2) triggerSearch() })

$('settingsBtn').addEventListener('click', () => { renderExcludeList(); renderAppearanceSettings(); settingsPanel.classList.add('open') })

$('themeBtn').addEventListener('click', () => {
  state.options.theme = state.options.theme === 'dark' ? 'light' : 'dark'
  saveStorage(); applyTheme()
})
$('themeDark').addEventListener('click', () => {
  state.options.theme = 'dark'; saveStorage(); renderAppearanceSettings()
})
$('themeLight').addEventListener('click', () => {
  state.options.theme = 'light'; saveStorage(); renderAppearanceSettings()
})
$('closeSettings').addEventListener('click', () => settingsPanel.classList.remove('open'))
$('addExclude').addEventListener('click', addExcludeDomain)
excludeInput.addEventListener('keydown', e => { if (e.key === 'Enter') addExcludeDomain() })

$('statsBtn').addEventListener('click', () => { renderStats(); statsPanel.classList.add('open') })
$('closeStats').addEventListener('click', () => statsPanel.classList.remove('open'))

copyUrlsBtn.addEventListener('click', copyUrls)

exportBtn.addEventListener('click', e => { e.stopPropagation(); exportMenu.classList.toggle('open') })
document.addEventListener('click', () => exportMenu.classList.remove('open'))
exportMenu.querySelectorAll('button[data-format]').forEach(btn => {
  btn.addEventListener('click', e => { e.stopPropagation(); exportResults(btn.dataset.format) })
})

// ================================================================
// INIT
// ================================================================
async function init() {
  await loadStorage()
  applyTheme()
  syncOptions()
  await loadGroups()
  renderHistoryRow()
  $('brandVersion').textContent = `v${chrome.runtime.getManifest().version}`
  searchInput.focus()
}

init()
