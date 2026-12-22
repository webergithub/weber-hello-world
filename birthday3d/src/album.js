/* The same album as the first player, read in the same order: family server → this browser → album/album.js → album/N.jpg → placeholders. */
export function loadAlbum() {
  const T = window.TenUp, CFG = window.TENUP_CONFIG || {}, file = window.TENUP_ALBUM || null;
  const exists = url => new Promise(res => { const i = new Image(); i.onload = () => res(true); i.onerror = () => res(false); i.src = url; });
  function probe(list) {
    if (CFG.albumFolder === false || T.cloud.on) return Promise.resolve(list);
    return Promise.all(list.map(p => {
      const cover = p.src ? Promise.resolve() : exists('album/' + p.age + '.jpg').then(y => { if (y) p.src = 'album/' + p.age + '.jpg'; });
      const more = j => { if (p.more.length >= T.MAX_MORE) return null; const u = 'album/' + p.age + '-' + j + '.jpg'; return exists(u).then(y => { if (y) { p.more.push(u); return more(j + 1); } return null; }); };
      return cover.then(() => p.more.length ? null : more(1)).then(() => p);
    }));
  }
  return Promise.all([T.store.get('photos'), T.store.get('meta'), T.store.get('music')]).then(r => {
    const saved = r[0] || [], meta = r[1] || {}, fname = (file && file.name) || {}, base = CFG.name || {}, a = meta.avatars || {}, b = (file && file.avatars) || {};
    const pick = (l, age) => (l || []).filter(x => x.age === age)[0] || {};
    const out = { music: T.music.defaults(r[2] || (file && file.music)), name: { zh: meta.zh || fname.zh || base.zh || '小寿星', en: meta.en || fname.en || base.en || 'Birthday Girl' }, avatars: { girl: a.girl || b.girl || '', dad: a.dad || b.dad || '', mom: a.mom || b.mom || '' } };
    return probe(T.photos.map(p => {
      const s = pick(saved, p.age), f = pick(file && file.photos, p.age), own = s.more && s.more.length;
      return { age: p.age, zh: s.zh || f.zh || p.zh, en: s.en || f.en || p.en, src: s.src || f.src || '', note: s.src ? s.note || null : f.note || null, video: (s.src ? s.video : f.video) || '',
        more: (own ? s.more : f.more || []).slice(0, T.MAX_MORE), moreNotes: (own ? s.moreNotes : f.moreNotes) || [], moreVideos: (own ? s.moreVideos : f.moreVideos) || [] };
    })).then(photos => Object.assign(out, { photos }));
  });
}
/* With the family server a visitor who is not signed in goes to the login page and comes back here. */
export function gate() {
  if (!/^https?:$/.test(location.protocol)) return Promise.resolve();
  return fetch('api/state', { credentials: 'same-origin' }).then(r => r.ok ? r.json() : null).then(j => {
    if (j && j.server === 'tenup' && j.state !== 'ok') { location.replace('login.html?next=' + encodeURIComponent('../birthday3d/index.html' + location.search)); return new Promise(() => {}); }
  }).catch(() => {});
}
