#!/usr/bin/env node
// 富士サーフサイトの品質確認。対象は読み取りのみ。外部通信はすべて遮断する。
//   node tests/browser-qa.mjs --ref <commit|branch>   gitの内容を検査(チェックアウト不要)
//   node tests/browser-qa.mjs --root <dir>            ディレクトリを検査(既定: .)
//   --strict  将来項目の失敗も終了コード1にする   --json  全結果をJSONで出力
// 終了コード: 0=必須項目すべて合格 / 1=失敗あり / 2=実行できない
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';

const WIDTHS = [360, 390, 768, 1280];
const MOBILE_MAX = 860; // この幅以下はハンバーガーメニューを期待する(index.htmlのCSSに合わせる)
const ORIGIN = 'http://qa.local';

function die(msg) { console.error(msg); process.exit(2); }
const argv = process.argv.slice(2);
let ref = null, root = '.', strict = false, json = false;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--ref' || a === '--root') {
    const v = argv[++i];
    if (!v || v.startsWith('-')) die(`${a} には値が必要です`);
    if (a === '--ref') ref = v; else root = v;
  } else if (a === '--strict') strict = true;
  else if (a === '--json') json = true;
  else die(`不明な引数: ${a}`);
}

let chromium;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); }
catch { die('playwright が見つかりません。インストール済みの環境で実行してください(このスクリプトは何もインストールしません)。'); }

const git = (...a) => execFileSync('git', a, { maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] });
let files, read, target;
if (ref) {
  try {
    const sha = git('rev-parse', '--verify', `${ref}^{commit}`).toString().trim();
    files = new Set(git('ls-tree', '-r', '-z', '--name-only', '--full-tree', sha).toString().split('\0').filter(Boolean));
    read = f => git('show', `${sha}:${f}`);
    target = `git ${sha}`;
  } catch { die(`ref を解決できません: ${ref}(先に git fetch してください)`); }
} else {
  if (!existsSync(root)) die(`ディレクトリがありません: ${root}`);
  const walk = d => readdirSync(path.join(root, d), { withFileTypes: true }).flatMap(e => {
    if (e.name.startsWith('.') || e.name === 'node_modules') return [];
    const p = d ? `${d}/${e.name}` : e.name;
    return e.isDirectory() ? walk(p) : [p];
  });
  files = new Set(walk(''));
  read = f => readFileSync(path.join(root, f));
  target = `dir ${path.resolve(root)}`;
}
const articles = [...files].filter(f => /^articles\/.+\.html$/.test(f)).sort();
if (!files.has('index.html')) die('index.html がありません');
const pages = ['index.html', ...articles];

const results = [];
const rec = (group, page, width, name, ok, detail = '') => results.push({ group, page, width, name, ok: !!ok, detail: ok ? '' : detail });
const external = new Set();
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };
const toFile = u => { const p = decodeURIComponent(u.pathname).slice(1); return p === '' || p.endsWith('/') ? p + 'index.html' : p; };

let browser;
try { browser = await chromium.launch(); }
catch (e) { die(`Chromium を起動できません: ${e.message.split('\n')[0]}`); }

async function open(file, width, { js = true } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, javaScriptEnabled: js, reducedMotion: 'reduce' });
  context.setDefaultTimeout(3000);
  const errors = [];
  await context.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin !== ORIGIN) return route.abort();
    const f = toFile(u);
    if (f === 'favicon.ico' && !files.has(f)) return route.fulfill({ status: 204 });
    if (!files.has(f)) return route.fulfill({ status: 404, body: 'not found' });
    return route.fulfill({ status: 200, contentType: TYPES[path.extname(f)] || 'application/octet-stream', body: read(f) });
  });
  const page = await context.newPage();
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  context.on('page', p => { if (p !== page) p.close().catch(() => {}); });
  await page.goto(`${ORIGIN}/${file}`);
  return { context, page, errors };
}

// 1回の検査が例外で止まっても、その項目の失敗として記録して続ける
async function check(group, file, width, name, fn, opts) {
  let s;
  try {
    s = await open(file, width, opts);
    const r = await fn(s);
    rec(group, file, width, name, r === true, r === true ? '' : String(r));
  } catch (e) { rec(group, file, width, name, false, e.message.split('\n')[0]); }
  finally { await s?.context.close(); }
}

const expanded = p => p.getAttribute('#menuToggle', 'aria-expanded');
const menuShown = p => p.locator('#navList a').first().isVisible();
const settle = p => p.waitForTimeout(150);
async function openMenu(p) {
  await p.click('#menuToggle'); await settle(p);
  if (await expanded(p) !== 'true' || !await menuShown(p)) throw new Error('前提: メニューを開けない');
}
async function closed(p, what) {
  await settle(p);
  const e = await expanded(p), v = await menuShown(p);
  return e === 'false' && !v ? true : `${what}: aria-expanded=${e}, メニュー表示=${v}`;
}

// 各ページの内容検査
const idsOf = new Map(), linksOf = new Map();
for (const file of pages) for (const width of WIDTHS) {
  let s;
  try {
    s = await open(file, width);
    const d = await s.page.evaluate(() => {
      const de = document.documentElement;
      const wide = [...document.querySelectorAll('body *')].filter(e => {
        const r = e.getBoundingClientRect();
        return r.width && getComputedStyle(e).visibility !== 'hidden' && (r.right > de.clientWidth + 1 || r.left < -1);
      }).slice(0, 5).map(e => e.tagName.toLowerCase() + (e.id ? '#' + e.id : e.classList[0] ? '.' + e.classList[0] : ''));
      const ids = [...document.querySelectorAll('[id]')].map(e => e.id);
      return {
        sw: de.scrollWidth, cw: de.clientWidth, wide, ids,
        links: [...document.querySelectorAll('a[href],link[href],script[src],img[src]')].map(e => e.getAttribute('href') ?? e.getAttribute('src')),
      };
    });
    rec('必須', file, width, '横スクロールなし', d.sw <= d.cw && !d.wide.length, `scrollWidth=${d.sw} clientWidth=${d.cw} はみ出し=${d.wide.join(',')}`);
    const dup = [...new Set(d.ids.filter((x, i) => d.ids.indexOf(x) !== i))];
    rec('必須', file, width, 'ID重複なし', !dup.length, dup.join(','));
    rec('必須', file, width, 'コンソールエラーなし', !s.errors.length, s.errors.join(' | '));
    idsOf.set(file, new Set(d.ids)); linksOf.set(file, d.links);
  } catch (e) { rec('必須', file, width, 'ページ読み込み', false, e.message.split('\n')[0]); }
  finally { await s?.context.close(); }
}

// 内部リンク・アンカー
const internal = new Map();
for (const [file, links] of linksOf) {
  const bad = []; const targets = new Set(); let n = 0;
  for (const href of links) {
    const u = new URL(href, `${ORIGIN}/${file}`);
    if (u.origin !== ORIGIN) { if (u.protocol.startsWith('http')) external.add(u.href); continue; }
    n++;
    const f = toFile(u), hash = decodeURIComponent(u.hash.slice(1));
    targets.add(f);
    if (!files.has(f) || (hash && idsOf.has(f) && !idsOf.get(f).has(hash))) bad.push(href);
  }
  internal.set(file, targets);
  rec('必須', file, '-', `内部リンク/アンカー ${n}件`, !bad.length, bad.join(', '));
}

// 記事の相互リンク(記述の有無と、実際のクリック遷移)
for (const a of articles) {
  rec('必須', a, '-', 'トップから記事へのリンクあり', internal.get('index.html')?.has(a), 'index.html に記事へのリンクがない');
  rec('必須', a, '-', '記事からトップへのリンクあり', internal.get(a)?.has('index.html'), '記事に index.html へのリンクがない');
  for (const width of WIDTHS) for (const [from, to] of [['index.html', a], [a, 'index.html']]) {
    await check('必須', from, width, `クリックで ${to} へ遷移`, async ({ page }) => {
      const links = page.locator('main a[href]');
      for (let i = 0; i < await links.count(); i++) {
        const u = new URL(await links.nth(i).getAttribute('href'), page.url());
        if (u.origin !== ORIGIN || toFile(u) !== to) continue;
        await links.nth(i).click();
        await page.waitForURL(x => toFile(x) === to);
        return true;
      }
      return 'main 内に該当リンクがない';
    });
  }
}

// ナビゲーション(index.html)
for (const width of WIDTHS) {
  if (width > MOBILE_MAX) {
    await check('必須', 'index.html', width, '横並びナビ表示・開閉ボタン非表示', async ({ page }) => {
      const links = await page.locator('#navList a').all();
      const hidden = (await Promise.all(links.map(l => l.isVisible()))).filter(v => !v).length;
      const t = await page.locator('#menuToggle').isVisible();
      return links.length && !hidden && !t ? true : `リンク${links.length}件中${hidden}件非表示, ボタン表示=${t}`;
    });
  } else {
    await check('必須', 'index.html', width, '初期状態とARIA', async ({ page }) => {
      const t = page.locator('#menuToggle');
      const d = { visible: await t.isVisible(), exp: await expanded(page), controls: await t.getAttribute('aria-controls'), label: await t.getAttribute('aria-label'), menu: await menuShown(page) };
      return d.visible && d.exp === 'false' && d.controls === 'navList' && d.label && !d.menu ? true : JSON.stringify(d);
    });
    await check('必須', 'index.html', width, 'ボタンで開閉', async ({ page }) => {
      await openMenu(page);
      await page.click('#menuToggle');
      return closed(page, '再クリック後');
    });
    for (const key of ['Enter', 'Space']) await check('必須', 'index.html', width, `${key}キーで開閉`, async ({ page }) => {
      await page.focus('#menuToggle'); await page.keyboard.press(key); await settle(page);
      if (await expanded(page) !== 'true' || !await menuShown(page)) return '開かない';
      await page.keyboard.press(key);
      return closed(page, '2回目');
    });
    await check('必須', 'index.html', width, 'Escapeで閉じてボタンへフォーカス', async ({ page }) => {
      await openMenu(page);
      await page.locator('#navList a').first().focus();
      await page.keyboard.press('Escape');
      const r = await closed(page, 'Escape後');
      if (r !== true) return r;
      const id = await page.evaluate(() => document.activeElement.id);
      return id === 'menuToggle' ? true : `フォーカス先=${id || '(IDなし)'}`;
    });
    await check('必須', 'index.html', width, 'メニュー内リンクのクリックで閉じる', async ({ page }) => {
      const n = await page.locator('#navList a').count();
      for (let i = 0; i < n; i++) {
        await page.goto(`${ORIGIN}/index.html`);
        await openMenu(page);
        await page.locator('#navList a').nth(i).click();
        const r = await closed(page, `${i + 1}番目のリンク後`);
        if (r !== true) return r;
      }
      return n ? true : 'リンクがない';
    });

    // 今後の修正で満たす予定の項目
    await check('将来', 'index.html', width, '外側クリックで閉じる', async ({ page }) => {
      await openMenu(page);
      await page.mouse.click(width / 2, 750);
      return closed(page, '外側クリック後');
    });
    await check('将来', 'index.html', width, 'フォーカス離脱で閉じる', async ({ page }) => {
      await openMenu(page);
      await page.locator('#navList a').last().focus();
      await page.keyboard.press('Tab');
      return closed(page, '最後のリンクからTab後');
    });
    await check('将来', 'index.html', width, `幅を1280pxへ広げると閉じ状態になる`, async ({ page }) => {
      await openMenu(page);
      await page.setViewportSize({ width: 1280, height: 800 }); await settle(page);
      const e = await expanded(page);
      return e === 'false' ? true : `aria-expanded=${e} のまま`;
    });
    await check('将来', 'index.html', width, 'JavaScript無効でもナビを使える', async ({ page }) => {
      const links = await page.locator('#navList a').all();
      const vis = (await Promise.all(links.map(l => l.isVisible()))).filter(Boolean).length;
      if (links.length && vis === links.length) return true;
      if (await page.locator('#menuToggle').isVisible()) return `リンク${links.length}件中${vis}件のみ表示。ボタンは見えるがJSがないので開けない`;
      return `リンク${links.length}件中${vis}件のみ表示`;
    }, { js: false });
  }
}
await browser.close();

const failed = g => results.filter(r => r.group === g && !r.ok);
if (json) console.log(JSON.stringify({ target, results, external: [...external] }, null, 2));
else {
  console.log(`対象: ${target}\nページ: ${pages.join(', ')}\n幅: ${WIDTHS.join('/')}px`);
  for (const g of ['必須', '将来']) {
    const all = results.filter(r => r.group === g);
    console.log(`\n[${g}] ${all.length - failed(g).length}/${all.length} 合格`);
    for (const r of failed(g)) console.log(`  FAIL ${r.page} ${r.width} ${r.name} — ${r.detail}`);
  }
  console.log(`\n内部リンク:`);
  for (const r of results.filter(r => r.name.startsWith('内部リンク'))) console.log(`  ${r.ok ? 'OK  ' : 'FAIL'} ${r.page}: ${r.name}`);
  console.log(`\n外部リンク(未検査・通信遮断) ${external.size}件:`);
  for (const u of external) console.log(`  ${u}`);
}
process.exit(failed('必須').length || (strict && failed('将来').length) ? 1 : 0);
