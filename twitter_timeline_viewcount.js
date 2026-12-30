// ==UserScript==
// @name         X タイムライン表示回数を復元
// @name:ja      X タイムライン表示回数を復元
// @name:en      X (Twitter) Timeline View Counts
// @namespace    https://github.com/
// @version      1.0.2
// @description  Xのタイムラインで、いいねボタンの横にポストの表示回数を表示します。
// @description:ja Xのタイムラインで、いいねボタンの横にポストの表示回数を表示します。マウスを乗せると正確な数値を確認できます。
// @author       GitHub
// @match        https://x.com/*
// @match        https://twitter.com/*
// @run-at       document-start
// @inject-into  page
// @sandbox      raw
// @grant        none
// @license      MIT
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  // 表示回数のキャッシュと処理待ちのポスト
  const cache = new Map();
  const pending = new Set();
  const mark = '[data-x-view-num]';

  // 日本語形式で数値を省略表示（例：1.2万、3.4億）
  const fmt = new Intl.NumberFormat('ja-JP', {
    notation: 'compact',
    maximumFractionDigits: 1
  });

  // ポストIDを取得
  const idOf = t => t?.rest_id || t?.id_str || t?.legacy?.id_str;

  // URLからポストIDを取得
  const status = s => s?.match(/\/status\/(\d+)(?:[/?#]|$)/)?.[1];

  // XのAPIリクエストかどうかを判定
  const api = s => /^https:\/\/(?:api\.)?(?:x|twitter)\.com\/(?:i\/api\/)?(?:graphql|1\.1|2)(?:\/|\?|$)/i.test(s)
    && !/\/(?:dm\/|direct_messages|chat\/|messages\/|inbox|GetDm|DmConversation|XChat)/i.test(s);

  // リポストの場合は元のポストを取得
  function original(t) {
    const r = t?.legacy?.retweeted_status_result?.result ?? t?.retweeted_status_result?.result ?? t?.retweeted_status;
    return r?.tweet ?? r ?? t;
  }

  // 表示回数を取得
  function count(t) {
    const n = t?.views?.count ?? t?.ext_views?.count ?? t?.legacy?.ext_views?.count;
    if ((typeof n === 'string' || typeof n === 'number') && /^\d+$/.test(n) && Number.isSafeInteger(+n)) return +n;
  }

  // Xから取得したデータからポストIDと表示回数を収集
  // キャッシュにはポストIDと表示回数のみ保存
  function collect(data) {
    const stack = [data];
    const seen = new WeakSet();
    let changed = false;

    while (stack.length) {
      const t = stack.pop();
      if (!t || typeof t !== 'object' || seen.has(t)) continue;
      seen.add(t);

      const id = idOf(t);
      if (typeof id === 'string' && /^\d+$/.test(id)) {
        const n = count(original(t));

        if (n != null && cache.get(id) !== n) {
          cache.delete(id);
          cache.set(id, n);

          // キャッシュの上限は3000件
          if (cache.size > 3000) {
            cache.delete(cache.keys().next().value);
          }

          changed = true;
        }
      }

      for (const v of Object.values(t)) {
        if (v && typeof v === 'object') stack.push(v);
      }
    }

    if (changed) refresh();
  }

  // fetchによるAPIレスポンスを監視
  const fetch0 = window.fetch;

  window.fetch = function (...args) {
    const p = fetch0.apply(this, args);

    p.then(r => {
      if (r.ok && api(r.url)) {
        return r.clone().json().then(collect);
      }
    }).catch(() => {});

    return p;
  };

  // XMLHttpRequestによるAPIレスポンスを監視
  const xhr = XMLHttpRequest.prototype;
  const send = xhr.send;
  const watched = new WeakSet();

  xhr.send = function (...args) {
    if (!watched.has(this)) {
      watched.add(this);

      this.addEventListener('load', () => {
        if (this.status !== 200 || !api(this.responseURL)) return;

        try {
          collect(
            this.responseType === 'json'
              ? this.response
              : JSON.parse(this.responseText)
          );
        } catch {}
      });
    }

    return send.apply(this, args);
  };

  // いいねボタンの識別
  const like =
    '[data-engagement-action="like"],[data-testid="like"],[data-testid="unlike"],' +
    '[data-icon^="icon-heart"],use[href^="#icon-heart"],button[aria-label$="Like"],button[aria-label$="Liked"],button[aria-label$="喜欢"],button[aria-label$="点赞"]';

  // リプライ・リポストボタンの識別
  const peer =
    '[data-engagement-action="reply"],[data-engagement-action="retweet"],[data-testid="reply"],[data-testid="retweet"],' +
    '[data-icon="icon-reply"],use[href="#icon-reply"],button[aria-label$="Reply"],button[aria-label$="回复"]';

  // X標準の表示回数要素
  const native =
    'a[href*="/analytics"],[data-icon="icon-bar-chart"],use[href="#icon-bar-chart"],[data-testid="viewCount"],[data-engagement-action="views"]';

  // ポストに表示回数を追加
  function draw(a) {
    if (!a.isConnected || a.parentElement?.closest('article')) return;

    const own = e =>
      e.closest('article') === a &&
      !e.closest('[data-testid="quoteTweet"],[data-quoted-tweet]');

    const badge = [...a.querySelectorAll(mark)].find(own);
    const remove = () => badge?.remove();

    // ダイアログなどでは表示しない
    if (a.closest('aside,[role="dialog"]')) return remove();

    // いいねボタンを探す
    let slot = [...a.querySelectorAll(like)].filter(own).at(-1);

    while (slot && slot.parentElement !== a && !slot.parentElement.querySelector(peer)) {
      slot = slot.parentElement;
    }

    if (!slot || slot.parentElement === a || slot.parentElement.querySelector('time')) {
      return remove();
    }

    // ポストのURLを取得
    const links = [...a.querySelectorAll('a[href*="/status/"],[data-href*="/status/"]')].filter(e => {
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

    if (n == null) {
      // キャッシュにない場合はReact内部のデータを確認
      const key = Object.keys(a).find(k => k.startsWith('__reactFiber$'));
      let f = key && a[key];

      for (let i = 0; f && i < 36; i++, f = f.return) {
        const p = f.memoizedProps;
        const t = p?.tweet ?? p?.post ?? p?.tweetResult?.result;
        const src = original(t?.tweet ?? t);

        if (!idOf(src) || (id && id !== idOf(src) && id !== idOf(t))) {
          continue;
        }

        id ||= idOf(src);
        n = cache.get(idOf(src)) ?? count(src);

        if (n != null) break;
      }

      // aria-labelから表示回数を取得
      const label = slot.parentElement.getAttribute('aria-label') || '';

      const m = label.match(
        /(?:^|[，,、]\s*)(\d{1,3}(?:,\d{3})+|\d+)\s*(?:views?\b|次查看|次浏览|次觀看|次瀏覽)/i
      );

      if (n == null && m) {
        n = Number(m[1].replaceAll(',', ''));
      }
    }

    // IDまたは表示回数が取得できない場合は表示しない
    // ポスト詳細画面でも表示しない
    if (!id || n == null || status(location.pathname) === id) {
      return remove();
    }

    // X標準の表示回数がある場合は重複表示を防ぐ
    if ([...a.querySelectorAll(native)].some(e =>
      own(e) &&
      e.getClientRects().length &&
      (!e.matches('a') || status(e.href) === id)
    )) {
      return remove();
    }

    // 同じポストに同じ表示回数が既に表示されている場合は更新不要
    const tag = id + '/' + n;

    if (badge?.dataset.xViewNum === tag && badge.previousElementSibling === slot) {
      return;
    }

    const el = badge || document.createElement('span');

    el.dataset.xViewNum = tag;
    el.title = n.toLocaleString('ja-JP') + ' 回表示';
    el.setAttribute('aria-label', el.title);
    el.setAttribute('role', 'img');

    // 表示回数のデザイン
    el.style.cssText =
      'display:inline-flex;align-items:center;align-self:center;gap:3px;min-width:max-content;color:var(--color-text-secondary,#657786);font:13px Arial,sans-serif;cursor:help;white-space:nowrap';

    el.style.flex = getComputedStyle(slot).flex;

    // グラフアイコンを作成
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');

    svg.setAttribute('viewBox', '0 0 24 24');
    svg.style.cssText = 'width:17px;height:17px;fill:currentColor';

    const path = document.createElementNS(svg.namespaceURI, 'path');

    path.setAttribute(
      'd',
      'M3 9h2v12H3zM8 3h2v18H8zM13 7h2v14h-2zM18 13h2v8h-2z'
    );

    svg.append(path);
    el.replaceChildren(svg, fmt.format(n));

    // いいねボタンの横に挿入
    if (el.previousElementSibling !== slot) {
      slot.after(el);
    }
  }

  // 更新処理をフレーム単位でまとめる
  let route = location.pathname;

  function queue(a) {
    if (!pending.size) {
      requestAnimationFrame(() => {
        const batch = [...pending];
        pending.clear();

        for (const item of batch) {
          draw(item);
        }
      });
    }

    pending.add(a);
  }

  // タイムライン全体を更新
  function refresh() {
    document.querySelectorAll('article').forEach(queue);
  }

  // DOMの変更を監視
  new MutationObserver(records => {
    if (route !== location.pathname) {
      route = location.pathname;
      refresh();
    }

    for (const r of records) {
      if (r.target.closest?.(mark + ',[role="slider"],.x-animated-count-visual')) {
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
  }).observe(document, {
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

  // ブラウザの戻る・進む操作やページ復帰時に再更新
  addEventListener('popstate', refresh);
  addEventListener('pageshow', refresh);

  refresh();
})();
