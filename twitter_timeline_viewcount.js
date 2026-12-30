
// ==UserScript==
// @name         X タイムライン表示回数を復元
// @name:ja      X タイムライン表示回数を復元
// @name:en      X (Twitter) Timeline View Counts
// @namespace    https://github.com/
// @version      1.1.0
// @description  Xのタイムラインで、いいねボタンの横にポストの表示回数を表示します。
// @description:ja Xのタイムラインで、いいねボタンの横にポストの表示回数を表示します。
// @author       GitHub
// @match        https://x.com/*
// @match        https://twitter.com/*
// @run-at       document-start
// @grant        unsafeWindow
// @license      MIT
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  // ==========================================
  // デバッグ設定
  // ==========================================

  const DEBUG = true;
  const PREFIX = '[X View Counter]';

  function log(...args) {
    if (DEBUG) console.log(PREFIX, ...args);
  }

  function warn(...args) {
    if (DEBUG) console.warn(PREFIX, ...args);
  }

  log('スクリプト起動');
  log('URL:', location.href);
  log('UserAgent:', navigator.userAgent);

  // StayのunsafeWindowからページ本体のwindowを取得
  let page;

  try {
    page = typeof unsafeWindow !== 'undefined'
      ? unsafeWindow
      : window;
  } catch (error) {
    page = window;
    warn('unsafeWindow取得失敗:', error);
  }

  log('ページ本体window:', page === window ? 'window' : 'unsafeWindow');

  // ==========================================
  // キャッシュ
  // ==========================================

  const cache = new Map();
  const pending = new Set();
  const mark = '[data-x-view-num]';

  const drawStates = new WeakMap();

  const fmt = new Intl.NumberFormat('ja-JP', {
    notation: 'compact',
    maximumFractionDigits: 1
  });

  function drawLog(article, state, details = {}) {
    if (!DEBUG) return;

    const current = JSON.stringify({ state, details });

    if (drawStates.get(article) === current) return;

    drawStates.set(article, current);
    log('描画:', state, details);
  }

  // ==========================================
  // データ取得用関数
  // ==========================================

  const idOf = t =>
    t?.rest_id ||
    t?.id_str ||
    t?.legacy?.id_str;

  const status = s =>
    s?.match(/\/status\/(\d+)(?:[/?#]|$)/)?.[1];

  const api = s =>
    /^https:\/\/(?:api\.)?(?:x|twitter)\.com\/(?:i\/api\/)?(?:graphql|1\.1|2)(?:\/|\?|$)/i.test(s) &&
    !/\/(?:dm\/|direct_messages|chat\/|messages\/|inbox|GetDm|DmConversation|XChat)/i.test(s);

  function original(t) {
    const r =
      t?.legacy?.retweeted_status_result?.result ??
      t?.retweeted_status_result?.result ??
      t?.retweeted_status;

    return r?.tweet ?? r ?? t;
  }

  function count(t) {
    const n =
      t?.views?.count ??
      t?.ext_views?.count ??
      t?.legacy?.ext_views?.count;

    if (
      (typeof n === 'string' || typeof n === 'number') &&
      /^\d+$/.test(n) &&
      Number.isSafeInteger(+n)
    ) {
      return +n;
    }
  }

  // ==========================================
  // APIデータ収集
  // ==========================================

  function collect(data) {
    log('collect() 開始');

    const stack = [data];
    const seen = new WeakSet();

    let visited = 0;
    let tweetIds = 0;
    let foundCounts = 0;
    let updatedCounts = 0;
    let changed = false;

    while (stack.length) {
      const t = stack.pop();

      if (!t || typeof t !== 'object' || seen.has(t)) continue;

      seen.add(t);
      visited++;

      const id = idOf(t);

      if (typeof id === 'string' && /^\d+$/.test(id)) {
        tweetIds++;

        const n = count(original(t));

        if (n != null) {
          foundCounts++;

          if (cache.get(id) !== n) {
            cache.delete(id);
            cache.set(id, n);

            updatedCounts++;
            changed = true;

            log('表示回数を取得:', {
              id,
              count: n
            });

            if (cache.size > 3000) {
              cache.delete(cache.keys().next().value);
            }
          }
        }
      }

      for (const v of Object.values(t)) {
        if (v && typeof v === 'object') {
          stack.push(v);
        }
      }
    }

    log('collect() 完了:', {
      visitedObjects: visited,
      tweetIds,
      foundCounts,
      updatedCounts,
      cacheSize: cache.size
    });

    if (changed) {
      log('キャッシュ更新 → refresh()');
      refresh();
    }
  }

  // ==========================================
  // ページ本体のfetchを監視
  // ==========================================

  try {
    const fetch0 = page.fetch;

    log('ページ本体fetch:', typeof fetch0);

    if (typeof fetch0 === 'function') {
      page.fetch = function (...args) {
        const p = fetch0.apply(this, args);

        try {
          p.then(response => {
            if (!response.ok || !api(response.url)) return;

            log('fetch API検出:', response.url);

            response.clone().json().then(data => {
              log('fetch JSON取得成功');
              collect(data);
            }).catch(error => {
              warn('fetch JSON解析失敗:', error);
            });
          }).catch(error => {
            warn('fetch監視エラー:', error);
          });
        } catch (error) {
          warn('fetch監視処理エラー:', error);
        }

        return p;
      };

      log('ページ本体fetch監視を設定しました');
    } else {
      warn('ページ本体fetchが見つかりません');
    }
  } catch (error) {
    warn('fetch監視設定失敗:', error);
  }

  // ==========================================
  // ページ本体のXMLHttpRequestを監視
  // ==========================================

  try {
    const xhr = page.XMLHttpRequest.prototype;
    const send = xhr.send;
    const watched = new WeakSet();

    xhr.send = function (...args) {
      if (!watched.has(this)) {
        watched.add(this);

        this.addEventListener('load', () => {
          if (this.status !== 200 || !api(this.responseURL)) return;

          log('XHR API検出:', this.responseURL);

          try {
            const data = this.responseType === 'json'
              ? this.response
              : JSON.parse(this.responseText);

            log('XHRデータ取得成功');
            collect(data);
          } catch (error) {
            warn('XHR JSON解析失敗:', error);
          }
        });
      }

      return send.apply(this, args);
    };

    log('ページ本体XHR監視を設定しました');
  } catch (error) {
    warn('XHR監視設定失敗:', error);
  }

  // ==========================================
  // DOM要素の識別
  // ==========================================

  const like =
    '[data-engagement-action="like"],[data-testid="like"],[data-testid="unlike"],' +
    '[data-icon^="icon-heart"],use[href^="#icon-heart"],button[aria-label$="Like"],button[aria-label$="Liked"],button[aria-label$="喜欢"],button[aria-label$="点赞"]';

  const peer =
    '[data-engagement-action="reply"],[data-engagement-action="retweet"],[data-testid="reply"],[data-testid="retweet"],' +
    '[data-icon="icon-reply"],use[href="#icon-reply"],button[aria-label$="Reply"],button[aria-label$="回复"]';

  const native =
    'a[href*="/analytics"],[data-icon="icon-bar-chart"],use[href="#icon-bar-chart"],[data-testid="viewCount"],[data-engagement-action="views"]';

  // ==========================================
  // 表示回数の描画
  // ==========================================

  function draw(a) {
    if (!a.isConnected || a.parentElement?.closest('article')) return;

    const own = e =>
      e.closest('article') === a &&
      !e.closest('[data-testid="quoteTweet"],[data-quoted-tweet]');

    const badge = [...a.querySelectorAll(mark)].find(own);

    const remove = reason => {
      if (badge) {
        badge.remove();
        drawLog(a, '表示削除', { reason });
      } else {
        drawLog(a, '表示できない', { reason });
      }
    };

    if (a.closest('aside,[role="dialog"]')) {
      return remove('ダイアログ内');
    }

    // いいねボタンを探す
    let slot = [...a.querySelectorAll(like)].filter(own).at(-1);

    while (
      slot &&
      slot.parentElement !== a &&
      !slot.parentElement.querySelector(peer)
    ) {
      slot = slot.parentElement;
    }

    if (
      !slot ||
      slot.parentElement === a ||
      slot.parentElement.querySelector('time')
    ) {
      return remove('いいねボタンが見つからない');
    }

    // ポストURLを取得
    const links = [
      ...a.querySelectorAll('a[href*="/status/"],[data-href*="/status/"]')
    ].filter(e => {
      const box = e.parentElement.closest('div[role="link"]');

      return own(e) &&
        !e.closest('[data-testid="tweetText"]') &&
        !(box && a.contains(box) && !box.querySelector(peer));
    });

    const link =
      links.find(e => e.matches('time') || e.querySelector('time')) ||
      links.find(e => !/\/analytics/.test(e.href));

    let id =
      a.dataset.postId ||
      a.dataset.tweetId ||
      status(a.dataset.href) ||
      status(link?.getAttribute('href') || link?.dataset.href);

    let n = cache.get(id);

    // ========================================
    // React Fiberから取得
    // ========================================

    if (n == null) {
      const key = Object.keys(a).find(k =>
        k.startsWith('__reactFiber$')
      );

      let f = key && a[key];

      if (!key) {
        drawLog(a, 'React Fiberなし');
      }

      for (let i = 0; f && i < 36; i++, f = f.return) {
        const p = f.memoizedProps;

        const t =
          p?.tweet ??
          p?.post ??
          p?.tweetResult?.result;

        const src = original(t?.tweet ?? t);

        if (
          !idOf(src) ||
          (id && id !== idOf(src) && id !== idOf(t))
        ) {
          continue;
        }

        id ||= idOf(src);
        n = cache.get(idOf(src)) ?? count(src);

        if (n != null) {
          log('React Fiberから表示回数取得:', {
            id,
            count: n
          });

          break;
        }
      }

      // aria-labelから取得
      const label =
        slot.parentElement.getAttribute('aria-label') || '';

      const m = label.match(
        /(?:^|[，,、]\s*)(\d{1,3}(?:,\d{3})+|\d+)\s*(?:views?\b|次查看|次浏览|次觀看|次瀏覽)/i
      );

      if (n == null && m) {
        n = Number(m[1].replaceAll(',', ''));

        log('aria-labelから表示回数取得:', {
          id,
          count: n,
          label
        });
      }
    }

    // ========================================
    // 描画条件チェック
    // ========================================

    if (!id || n == null || status(location.pathname) === id) {
      return remove('IDまたは表示回数を取得できない');
    }

    // X標準の表示回数がある場合は重複防止
    if ([...a.querySelectorAll(native)].some(e =>
      own(e) &&
      e.getClientRects().length &&
      (!e.matches('a') || status(e.href) === id)
    )) {
      return remove('X標準の表示回数が存在する');
    }

    const tag = id + '/' + n;

    if (
      badge?.dataset.xViewNum === tag &&
      badge.previousElementSibling === slot
    ) {
      drawLog(a, '表示済み', { id, count: n });
      return;
    }

    const el = badge || document.createElement('span');

    el.dataset.xViewNum = tag;
    el.title = n.toLocaleString('ja-JP') + ' 回表示';
    el.setAttribute('aria-label', el.title);
    el.setAttribute('role', 'img');

    el.style.cssText =
      'display:inline-flex;align-items:center;align-self:center;gap:3px;min-width:max-content;color:var(--color-text-secondary,#657786);font:13px Arial,sans-serif;cursor:help;white-space:nowrap';

    el.style.flex = getComputedStyle(slot).flex;

    const svg = document.createElementNS(
      'http://www.w3.org/2000/svg',
      'svg'
    );

    svg.setAttribute('viewBox', '0 0 24 24');
    svg.style.cssText = 'width:17px;height:17px;fill:currentColor';

    const path = document.createElementNS(svg.namespaceURI, 'path');

    path.setAttribute(
      'd',
      'M3 9h2v12H3zM8 3h2v18H8zM13 7h2v14h-2zM18 13h2v8h-2z'
    );

    svg.append(path);
    el.replaceChildren(svg, fmt.format(n));

    if (el.previousElementSibling !== slot) {
      slot.after(el);
    }

    drawLog(a, '表示成功', {
      id,
      count: n,
      formatted: fmt.format(n)
    });
  }

  // ==========================================
  // 描画予約
  // ==========================================

  let route = location.pathname;

  function queue(a) {
    if (!pending.size) {
      requestAnimationFrame(() => {
        const batch = [...pending];
        pending.clear();

        log('描画処理開始:', {
          articleCount: batch.length
        });

        for (const item of batch) {
          draw(item);
        }
      });
    }

    pending.add(a);
  }

  // ==========================================
  // タイムライン更新
  // ==========================================

  function refresh() {
    const articles = document.querySelectorAll('article');

    log('refresh():', {
      articleCount: articles.length,
      cacheSize: cache.size
    });

    articles.forEach(queue);
  }

  // ==========================================
  // DOM変更監視
  // ==========================================

  const observer = new MutationObserver(records => {
    if (route !== location.pathname) {
      route = location.pathname;

      log('ページ遷移:', route);
      refresh();
    }

    for (const r of records) {
      if (
        r.target.closest?.(
          mark + ',[role="slider"],.x-animated-count-visual'
        )
      ) {
        continue;
      }

      const a = r.target.closest?.('article');

      if (a) {
        queue(a);
      } else {
        for (const node of r.addedNodes) {
          if (node.matches?.('article')) {
            queue(node);
          } else {
            node.querySelectorAll?.('article').forEach(queue);
          }
        }
      }
    }
  });

  observer.observe(document, {
    subtree: true,
    childList: true,
    attributeFilter: [
      'href',
      'data-href',
      'data-post-id',
      'data-tweet-id',
      'data-testid',
      'data-engagement-action'
    ]
  });

  log('MutationObserver開始');

  // ==========================================
  // ページ復帰・遷移
  // ==========================================

  addEventListener('popstate', () => {
    log('popstate');
    refresh();
  });

  addEventListener('pageshow', () => {
    log('pageshow');
    refresh();
  });

  // ==========================================
  // 初期化
  // ==========================================

  log('初期化完了');
  refresh();

})();
