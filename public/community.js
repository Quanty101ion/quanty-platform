/* Multi-polls, idea likes and contests. Pixel cards, same helpers as common.js. */
const PHASE = { draft: 'черновик', submit: 'приём работ', vote: 'голосование', results: 'итоги' };
function whenMs(ms) { return ms ? fmtTime(new Date(ms).toISOString()) : ''; }

function startCommunity(opts) {
  const headers = () => opts.headers() || {};
  const canVote = () => !!opts.canVote();
  const picks = new Map();

  async function api(method, url, body) {
    const r = await fetch(url, { method, headers: { ...headers(), 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { toast('⚠️ ' + (j.error || 'Ошибка ' + r.status)); return null; }
    return j;
  }

  function pollCard(p) {
    const hidden = p.hidden;
    const closed = p.status === 'closed';
    const optsHtml = p.options.map(o => {
      const locked = closed || !canVote() || (o.authored && p.blockOwn);
      const pct = !hidden && p.total ? Math.round((o.votes || 0) / p.total * 100) : 0;
      const count = hidden ? 'счёт скрыт' : (o.votes + ' ' + plural(o.votes || 0, 'голос', 'голоса', 'голосов'));
      return `<button type="button" class="opt ${o.mine ? 'mine' : ''} ${locked ? 'off' : ''}" data-poll="${p.id}" data-opt="${o.id}" data-multi="${p.multi ? 1 : 0}" ${locked ? 'disabled' : ''}>
        <div class="row"><div class="ico">${px('vote')}</div><div class="txt"><div class="ttl"><span class="tn">${esc(o.title)}</span>${o.mine ? '<span class="tag">твой голос</span>' : ''}${o.authored && p.blockOwn ? '<span class="tag">твой вариант</span>' : ''}</div></div>
        <div class="pc">${hidden ? '··' : pct + '%'}</div></div>
        <div class="bar"><i style="width:${hidden ? 0 : pct}%"></i></div><div class="meta"><span>${count}</span></div></button>`;
    }).join('');
    const suggest = p.suggestions && p.status === 'open' && canVote()
      ? `<div class="form"><input data-suggest="${p.id}" maxlength="100" placeholder="Свой вариант"><button type="button" data-add-opt="${p.id}">Добавить</button></div>` : '';
    const confirm = p.multi && p.status === 'open' && canVote() ? `<div class="form"><button type="button" data-cast="${p.id}">Голосовать (до ${p.maxChoices})</button></div>` : '';
    return `<div class="block" data-poll-block="${p.id}"><h3>${px('vote')} ${esc(p.title)} <span class="phase ${closed ? '' : 'go'}">${closed ? 'итоги' : 'открыт'}</span></h3>
      ${p.description ? `<p class="mini-meta">${esc(p.description)}</p>` : ''}
      <p class="mini-meta">${p.closesAt ? 'до ' + whenMs(p.closesAt) + ' · ' : ''}${hidden ? 'Счёт откроется после закрытия.' : 'Голосов: ' + (p.total ?? 0)}${p.channelTotal != null ? ' · в канале ' + p.channelTotal : ''}${closed ? ' · победитель в канал не уходит' : ''}</p>
      <div class="poll">${optsHtml}</div>${confirm}${suggest}</div>`;
  }

  function ideaCard(i) {
    const locked = i.status !== 'accepted' || i.own || !canVote();
    return `<div class="admin-row"><span>${i.mine ? px('check') + ' ' : ''}<b>#${i.id}</b> ${esc(i.text)}<br><small class="muted">${esc(i.userName || 'аноним')} · ${i.votes} ${plural(i.votes, 'голос', 'голоса', 'голосов')}${i.status === 'closed' ? ' · закрыто' : ''}${i.own ? ' · твоя идея' : ''}</small></span>
      ${locked ? '' : `<button class="small" type="button" data-like="${i.id}">${i.mine ? 'Снять голос' : 'Голосовать'}</button>`}</div>`;
  }

  function contestCard(c) {
    const entries = (c.entries || []).filter(e => e.status === 'in').map(e => {
      const votes = e.votesAudience == null ? '' : ` · ${e.votesAudience}`;
      const jury = e.votesJury == null ? '' : ` · жюри ${e.votesJury}`;
      const btn = c.canVote && canVote() && !e.own ? `<button class="small" type="button" data-centry="${c.id}" data-entry="${e.id}">${(c.myAudienceVote === e.id || c.myJuryVote === e.id) ? 'Твой голос' : 'Голос'}</button>` : '';
      return `<div class="admin-row"><span><b>${esc(e.title)}</b>${esc(e.body ? ' — ' + e.body : '')}<br><small class="muted">${esc(e.authorName || '')}${votes}${jury}${e.own ? ' · твоя работа' : ''}</small></span>${btn}</div>`;
    }).join('') || '<p class="muted">Работ пока нет.</p>';
    const form = c.canSubmit && canVote() ? `<div class="form"><input data-centry-title="${c.id}" maxlength="120" placeholder="Название работы"><input data-centry-body="${c.id}" maxlength="1000" placeholder="Коротко о работе"><button type="button" data-send-entry="${c.id}">Сдать</button></div>` : '';
    const leaders = c.phase === 'results' && c.result ? `<p class="mini-meta">${px('crown')} Итоги на экране. В канал победитель не публикуется.</p>` : '';
    return `<div class="block"><h3>${px('spark')} ${esc(c.title)} <span class="phase ${c.phase === 'vote' || c.phase === 'submit' ? 'go' : c.phase === 'results' ? 'wait' : ''}">${PHASE[c.phase] || c.phase}</span></h3>
      <p class="mini-meta">${esc(c.description || '')}${c.jury ? ' · жюри' : ''}${c.audience ? ' · аудитория' : ''}</p>${leaders}${entries}${form}</div>`;
  }

  function adminHtml() {
    return `<div class="card"><h2>${px('vote')} Опросы</h2>
      <p class="lead">Несколько вариантов, общий счёт Mini App и Discord. В канал — отдельный опрос Telegram. Победителя само не публикуем.</p>
      <form id="pollForm" class="stack">
        <input name="title" placeholder="Вопрос" maxlength="300" required>
        <textarea name="options" placeholder="Варианты, каждый с новой строки" required></textarea>
        <label class="chk"><input type="checkbox" name="multi"> можно выбрать несколько</label>
        <input name="max" type="number" min="1" max="25" value="1" placeholder="Максимум вариантов">
        <input name="closes" type="datetime-local" title="Время по Екатеринбургу">
        <label class="chk"><input type="checkbox" name="hide" checked> скрыть счёт до закрытия</label>
        <label class="chk"><input type="checkbox" name="own" checked> нельзя голосовать за свой вариант</label>
        <label class="chk"><input type="checkbox" name="suggest"> участники могут добавлять варианты</label>
        <button type="submit">Создать опрос</button>
      </form>
      <div id="adminPolls"></div>
    </div>
    <div class="card"><h2>${px('spark')} Конкурсы</h2>
      <p class="lead">Черновик → приём работ → голосование → итоги. Жюри и аудитория по желанию.</p>
      <form id="contestForm" class="stack">
        <input name="title" placeholder="Название конкурса" maxlength="200" required>
        <textarea name="description" placeholder="О чём конкурс"></textarea>
        <label class="chk"><input type="checkbox" name="audience" checked> голосует аудитория</label>
        <label class="chk"><input type="checkbox" name="jury"> есть жюри</label>
        <input name="submitCloses" type="datetime-local" title="Конец приёма, Екатеринбург">
        <input name="voteCloses" type="datetime-local" title="Конец голосования, Екатеринбург">
        <button type="submit">Создать черновик</button>
      </form>
      <div id="adminContests"></div>
    </div>`;
  }

  function adminPolls(polls) {
    const el = document.getElementById('adminPolls'); if (!el) return;
    el.innerHTML = polls.map(p => `<div class="admin-row"><span><b>#${p.id}</b> ${esc(p.title)} <small class="muted">· ${p.status === 'closed' ? 'закрыт' : 'открыт'}${p.hidden ? '' : ' · ' + (p.total ?? 0)}</small></span>
      ${p.status === 'open' ? `<button class="small" type="button" data-close-poll="${p.id}">Закрыть</button><button class="ghost small" type="button" data-channel-poll="${p.id}">В канал</button>` : ''}</div>`).join('') || '<p class="muted">Опросов пока нет.</p>';
  }
  function adminContests(list) {
    const el = document.getElementById('adminContests'); if (!el) return;
    const next = { draft: 'submit', submit: 'vote', vote: 'results' };
    const label = { submit: 'Открыть приём', vote: 'К голосованию', results: 'Подвести итоги' };
    el.innerHTML = list.map(c => `<div class="block"><div class="admin-row"><span><b>#${c.id}</b> ${esc(c.title)} <span class="phase">${PHASE[c.phase]}</span></span>
      ${next[c.phase] ? `<button class="small" type="button" data-phase="${c.id}" data-to="${next[c.phase]}">${label[next[c.phase]]}</button>` : ''}</div>
      ${c.phase !== 'results' && c.jury ? `<div class="form"><input data-jury="${c.id}" placeholder="tg:123 или dc:123"><button type="button" class="small" data-add-jury="${c.id}">В жюри</button></div>` : ''}
      ${(c.entries || []).map(e => `<div class="admin-row"><span>${esc(e.title)} <small class="muted">${esc(e.authorName)} · ${e.status}</small></span>${e.status === 'in' && c.phase !== 'results' ? `<button class="danger small" type="button" data-reject="${c.id}" data-entry="${e.id}">убрать</button>` : ''}</div>`).join('')}
    </div>`).join('') || '<p class="muted">Конкурсов пока нет.</p>';
  }

  async function reload() {
    const pub = opts.publicEl();
    const [polls, ideas, contests] = await Promise.all([
      fetch('/api/polls', { headers: headers() }).then(r => r.json()).catch(() => ({})),
      fetch('/api/ideas', { headers: headers() }).then(r => r.json()).catch(() => ({})),
      fetch('/api/contests', { headers: headers() }).then(r => r.json()).catch(() => ({})),
    ]);
    if (pub) {
      const ps = polls.polls || [], is = ideas.ideas || [], cs = contests.contests || [];
      pub.innerHTML = `<div class="card"><h2>${px('vote')} Опросы</h2><p class="lead">Общий счёт в Mini App и Discord.${canVote() ? '' : ' Голосовать можно в Mini App и Discord.'}</p>${ps.map(pollCard).join('') || '<p class="muted">Открытых опросов пока нет.</p>'}</div>
        <div class="card"><h2>${px('idea')} Идеи сообщества</h2><p class="lead">После одобрения владельцем за идею можно голосовать. Свою — нельзя.</p>${is.map(ideaCard).join('') || '<p class="muted">Пока не за что голосовать.</p>'}</div>
        <div class="card"><h2>${px('spark')} Конкурсы</h2>${cs.map(contestCard).join('') || '<p class="muted">Конкурсов сейчас нет.</p>'}</div>`;
    }
    const admin = opts.adminEl();
    if (admin) {
      if (!admin.dataset.ready) { admin.innerHTML = adminHtml(); admin.dataset.ready = '1'; bindAdmin(admin); }
      adminPolls(polls.polls || []);
      adminContests(contests.contests || []);
    } else if (opts.adminEl && document.getElementById('adminCommunity')) {
      /* owner logged out: leave the node, next reload with admin fills it */
    }
  }

  function bindAdmin(root) {
    root.querySelector('#pollForm').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      const options = f.options.value.split(/\n+/).map(s => s.trim()).filter(Boolean);
      const body = { title: f.title.value.trim(), options, multi: f.multi.checked, maxChoices: Number(f.max.value || 1), hideResults: f.hide.checked, blockOwn: f.own.checked, suggestions: f.suggest.checked, closesAt: f.closes.value || null };
      const r = await api('POST', '/api/admin/polls', body);
      if (r) { toast('Опрос создан'); f.reset(); f.hide.checked = true; f.own.checked = true; reload(); }
    };
    root.querySelector('#contestForm').onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target;
      const r = await api('POST', '/api/admin/contests', { title: f.title.value.trim(), description: f.description.value.trim(), audience: f.audience.checked, jury: f.jury.checked, submitClosesAt: f.submitCloses.value || null, voteClosesAt: f.voteCloses.value || null });
      if (r) { toast('Черновик создан'); f.reset(); f.audience.checked = true; reload(); }
    };
    root.addEventListener('click', async (e) => {
      const t = e.target.closest('button'); if (!t) return;
      if (t.dataset.closePoll && confirm('Закрыть опрос и прислать итоги владельцу? В канал победитель не уйдёт.')) {
        if (await api('POST', '/api/admin/polls/' + t.dataset.closePoll + '/close')) { toast('Опрос закрыт'); reload(); }
      }
      if (t.dataset.channelPoll && confirm('Опубликовать этот опрос в Telegram-канал через sendPoll?')) {
        const r = await api('POST', '/api/admin/polls/' + t.dataset.channelPoll + '/channel');
        if (r) toast(r.url ? 'В канале' : 'Опубликовано');
      }
      if (t.dataset.phase) {
        if (await api('POST', '/api/admin/contests/' + t.dataset.phase + '/phase', { phase: t.dataset.to })) { toast('Фаза обновлена'); reload(); }
      }
      if (t.dataset.addJury) {
        const input = root.querySelector('[data-jury="' + t.dataset.addJury + '"]');
        if (input && await api('POST', '/api/admin/contests/' + t.dataset.addJury + '/jury', { userKey: input.value.trim(), on: true })) { toast('Жюри обновлено'); reload(); }
      }
      if (t.dataset.reject && confirm('Убрать работу из конкурса?')) {
        if (await api('POST', '/api/admin/contests/' + t.dataset.reject + '/entries/' + t.dataset.entry + '/reject')) reload();
      }
    });
  }

  document.addEventListener('click', async (e) => {
    const pub = opts.publicEl();
    if (!pub || !pub.contains(e.target)) return;
    const opt = e.target.closest('[data-opt]');
    if (opt && !opt.disabled) {
      opt.classList.add('react');
      const id = opt.dataset.poll, multi = opt.dataset.multi === '1';
      if (!multi) {
        const r = await api('POST', '/api/polls/' + id + '/vote', { optionIds: [Number(opt.dataset.opt)] });
        if (r) { toast('Голос учтён'); reload(); }
        return;
      }
      let set = picks.get(id);
      if (!set) {
        set = new Set([...pub.querySelectorAll('[data-poll="' + id + '"].mine')].map(b => Number(b.dataset.opt)));
        picks.set(id, set);
      }
      const n = Number(opt.dataset.opt);
      opt.classList.toggle('mine');
      if (set.has(n)) set.delete(n); else set.add(n);
      return;
    }
    const cast = e.target.closest('[data-cast]');
    if (cast) {
      const set = picks.get(cast.dataset.cast) || new Set([...pub.querySelectorAll('[data-poll="' + cast.dataset.cast + '"].mine')].map(b => Number(b.dataset.opt)));
      const r = await api('POST', '/api/polls/' + cast.dataset.cast + '/vote', { optionIds: [...set] });
      if (r) { toast('Голос учтён'); reload(); }
      return;
    }
    const add = e.target.closest('[data-add-opt]');
    if (add) {
      const input = pub.querySelector('[data-suggest="' + add.dataset.addOpt + '"]');
      const r = await api('POST', '/api/polls/' + add.dataset.addOpt + '/options', { title: input.value });
      if (r) { toast('Вариант добавлен'); reload(); }
      return;
    }
    const like = e.target.closest('[data-like]');
    if (like) {
      like.classList.add('react');
      const r = await api('POST', '/api/ideas/' + like.dataset.like + '/vote');
      if (r) { toast(r.on ? 'Голос за идею' : 'Голос снят'); reload(); }
      return;
    }
    const cv = e.target.closest('[data-centry]');
    if (cv) {
      cv.classList.add('react');
      const r = await api('POST', '/api/contests/' + cv.dataset.centry + '/vote', { entryId: Number(cv.dataset.entry) });
      if (r) { toast('Голос учтён'); reload(); }
      return;
    }
    const send = e.target.closest('[data-send-entry]');
    if (send) {
      const title = pub.querySelector('[data-centry-title="' + send.dataset.sendEntry + '"]').value;
      const body = pub.querySelector('[data-centry-body="' + send.dataset.sendEntry + '"]').value;
      const r = await api('POST', '/api/contests/' + send.dataset.sendEntry + '/entries', { title, body });
      if (r) { toast('Работа принята'); reload(); }
    }
  });

  window.communityReload = reload;
  return { reload };
}
