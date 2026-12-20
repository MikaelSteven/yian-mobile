// ============================================================
// 医案 · 手机版：针灸（床位、留针计时、行针 / 拔针闹钟、拔针核对、记事本文字导入）
// 闹钟：装成安卓 App 时用系统闹钟通知（锁屏、息屏也会响）；
//       在浏览器里打开时只能在页面开着的时候提醒（会提示去装 App）
// ============================================================
window.AcuUIFactory = function (api) {
  'use strict';
  const { S, $, $$, esc, sheet, confirmSheet, alertSheet, toast, commit, page, bar, backBtn, chipHtml, go, back, render, getPatient, patientsActive, hhmm, ICON, Logic } = api;
  const Acu = window.Acu;

  const COMMON = ['百会', '四神聪', '印堂', '太阳', '风池', '合谷', '内关', '神门', '中脘', '天枢', '气海', '关元', '足三里', '三阴交', '太冲', '阳陵泉', '血海', '太溪', '肾俞', '委中'];
  const cfg = () => Acu.settingsOf(S.db.settings);
  const acuList = () => (S.db.acu || []).filter((a) => !a.deletedAt);
  const activeList = () => acuList().filter(Acu.isActive);
  const getAcu = (id) => (S.db.acu || []).find((a) => a.id === id && !a.deletedAt) || null;
  const acuOf = (pid) =>
    acuList()
      .filter((a) => a.patientId === pid)
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.startAt || '').localeCompare(a.startAt || ''));
  const lastPointRecord = (d) => d.patientId ? acuOf(d.patientId).find((a) => a.id !== d.id && (a.points || []).length) : null;
  const onBed = (n) => activeList().find((a) => Number(a.bed) === n) || null;
  const nameOf = (a) => {
    const p = getPatient(a.patientId);
    return p ? p.name : '（患者已删除）';
  };
  const mins = (m) => Math.max(0, Math.floor(m));
  const ptsLine = (pts) => (pts || []).join('、');
  const defaultRedPoints = ['脖子', '颈', '颈部', '后颈', '肩颈', '颈肩', '肩井', '肩', '肩部', '侧头', '头侧'];
  const redPoints = () => {
    const saved = S.db.settings?.acu?.redPoints;
    return new Set((Array.isArray(saved) ? saved : defaultRedPoints).map(Acu.pointBase));
  };
  const pointMark = (a, point) => {
    const mark = a.pointMarks?.[Acu.canonPoint(point)];
    return typeof mark === 'boolean' ? mark : undefined;
  };
  const isMarked = (a, point) => pointMark(a, point) ?? Acu.pointBase(point).split('透').some((p) => redPoints().has(p.trim()));
  const savedMarks = (a) => Object.fromEntries(a.points.map((p) => [p, pointMark(a, p)]).filter(([, mark]) => typeof mark === 'boolean'));
  const groups = () => Acu.groupsOf(S.db.settings);
  const customPoints = () => [...Acu.pointUsage(S.db.acu).keys()].filter((k) => !Acu.isKnownPoint(k));
  // 让 Acu 按设置里的自定义穴位来认（补全、标色、导入）
  const useCustom = () => Acu.setCustom(S.db.settings, S.db.acu);

  // ============================================================
  // 闹钟
  // ============================================================
  const Native = (() => {
    const C = window.Capacitor;
    const native = !!(C && C.isNativePlatform && C.isNativePlatform());
    const LN = native && C.Plugins ? C.Plugins.LocalNotifications : null;
    return { native, LN };
  })();
  const isApp = () => !!Native.LN;

  // 权限：通知 + 精确闹钟（安卓 12 以后要单独允许，不然锁屏时可能晚响）
  async function permState() {
    if (!isApp()) return { app: false, notify: typeof Notification !== 'undefined' ? Notification.permission : 'unsupported' };
    let notify = 'prompt';
    let exact = 'granted';
    try {
      notify = (await Native.LN.checkPermissions()).display;
    } catch (e) {
      /* 忽略 */
    }
    try {
      if (Native.LN.checkExactNotificationSetting) exact = (await Native.LN.checkExactNotificationSetting()).exact_alarm;
    } catch (e) {
      /* 忽略 */
    }
    return { app: true, notify, exact };
  }
  async function askPerms() {
    if (!isApp()) {
      if (typeof Notification !== 'undefined' && Notification.permission === 'default') await Notification.requestPermission();
      return permState();
    }
    try {
      const p = await Native.LN.checkPermissions();
      if (p.display !== 'granted') await Native.LN.requestPermissions();
    } catch (e) {
      /* 忽略 */
    }
    try {
      if (Native.LN.checkExactNotificationSetting) {
        const x = await Native.LN.checkExactNotificationSetting();
        if (x.exact_alarm !== 'granted' && (await confirmSheet('允许「闹钟和提醒」', '为了锁屏时也能准时响铃，请在接下来打开的页面里，打开「允许设置闹钟和提醒」，然后返回。', '去打开'))) await Native.LN.changeExactNotificationSetting();
      }
    } catch (e) {
      /* 忽略 */
    }
    return permState();
  }

  function alarmText(a, al) {
    const who = `${a.bed}号床 ${nameOf(a)}`;
    if (al.kind === 'manip') return { title: `行针：${who}`, body: `第 ${al.n} 次行针（已留针 ${al.n * Acu.statusOf(a, cfg()).interval} 分钟）` };
    if (al.n === 0) return { title: `准备拔针：${who}`, body: `距计划拔针还有 1 分 30 秒。${a.manipCancelled ? '' : '可以开始最后一次行针。'}` };
    return { title: `还没拔针：${who}`, body: `已超时 ${al.n * 5} 分钟，请尽快拔针` };
  }

  // 应该响的闹钟（所有正在留针的人、还没到点的）
  const prepareKey = 50; // 与 Acu.alarmsOf 中提前 90 秒的通知编号一致。
  const speakNames = () => S.db.settings?.acu?.speakNames !== false;
  const removalVoice = (a) => {
    const name = a ? getPatient(a.patientId)?.name : '';
    const spokenName = speakNames() ? (name || '').trim().slice(0, 40) : '';
    return `${spokenName}该拔针了`;
  };
  const skipManip = (a, al) => al.kind === 'manip' && (a.manipCancelled || al.n <= (a.manip || []).length);
  function wanted(now = Date.now()) {
    const out = [];
    const settings = cfg();
    for (const a of activeList()) {
      const alarms = Acu.alarmsOf(a, settings);
      for (const al of alarms) {
        if (al.at > now && !skipManip(a, al)) out.push({ a, al, id: Acu.notifId(a.id, al.idx) });
      }
    }
    return out;
  }

  // 网页版：页面开着时用计时器提醒
  const webTimers = new Map();
  function webBeep(kind) {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const notes = kind === 'remove' ? [880, 660, 880, 660, 880, 660] : [660, 880];
      notes.forEach((f, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.frequency.value = f;
        o.connect(g);
        g.connect(ctx.destination);
        const t = ctx.currentTime + i * 0.35;
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.4, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
        o.start(t);
        o.stop(t + 0.32);
      });
    } catch (e) {
      /* 忽略 */
    }
    try {
      if (navigator.vibrate) navigator.vibrate(kind === 'remove' ? [400, 200, 400, 200, 400] : [300, 150, 300]);
    } catch (e) {
      /* 忽略 */
    }
  }

  const testIds = { manip: 999001, remove: 999002 };
  const channelId = (kind) => kind === 'manip' ? 'acu-manip2' : 'acu-remove2';
  const voiceChannel = 'acu-removal-voice';
  const voiceCancellations = new Set();
  const retireVoice = (id) => {
    if (isApp()) voiceCancellations.add(Acu.notifId(id, prepareKey));
  };
  let nativeReconcile;
  async function reconcileNative() {
    try {
      const p = await permState();
      const exact = p.exact === 'granted';
      const { notifications = [] } = await Native.LN.getPending();
      const pending = new Map(notifications.map((n) => [Number(n.id), n]));
      const list = wanted();
      const want = new Set(list.map((x) => x.id));
      const retire = [...voiceCancellations];
      const cancel = [...new Set([...pending.keys(), ...retire])].filter((id) => !want.has(id) && id !== testIds.manip && id !== testIds.remove).map((id) => ({ id }));
      if (cancel.length) await Native.LN.cancel({ notifications: cancel });
      for (const id of retire) voiceCancellations.delete(id);
      if (p.notify !== 'granted') return;

      const add = [];
      for (const { a, al, id } of list) {
        const current = pending.get(id);
        const voice = al.idx === prepareKey;
        const noFinalManip = voice && !!a.manipCancelled;
        const voiceText = voice ? removalVoice(a) : undefined;
        if (current?.extra?.alarmClock === exact && !!current.extra.noFinalManip === noFinalManip && current.extra.voiceText === voiceText && Math.abs(new Date(current.schedule?.at).getTime() - al.at) < 1000) continue;
        if (al.at <= Date.now() || a.removingAt || skipManip(a, al)) continue;
        add.push({
          id, ...alarmText(a, al), channelId: voice ? voiceChannel : channelId(al.kind), sound: voice ? 'due.wav' : `${al.kind}.wav`,
          schedule: { at: new Date(al.at), allowWhileIdle: true }, isExactNotification: exact,
          smallIcon: 'ic_stat_acu', autoCancel: true, extra: { acu: a.id, kind: al.kind, alarmClock: exact, noFinalManip, ...(voice ? { voiceText, voiceAt: al.at } : {}) },
        });
      }
      if (add.length) await Native.LN.schedule({ notifications: add });
    } catch (e) {
      console.warn('闹钟设置失败', e);
      return false;
    }
  }

  async function reconcile() {
    if (isApp()) {
      nativeReconcile = (nativeReconcile || Promise.resolve()).then(reconcileNative);
      return nativeReconcile;
    }
    // 网页版
    const list = wanted();
    const want = new Map(list.map(({ id, al }) => [id, al.at]));
    for (const [id, t] of webTimers) {
      if (want.get(id) === t.at) continue;
      clearTimeout(t.timer);
      webTimers.delete(id);
    }
    for (const x of list) {
      if (webTimers.has(x.id)) continue;
      const delay = x.al.at - Date.now();
      if (delay > 2147000000) continue;
      webTimers.set(x.id, {
        at: x.al.at,
        timer: setTimeout(() => {
          webTimers.delete(x.id);
          const a = getAcu(x.a.id);
          if (!Acu.isActive(a) || a.removingAt || skipManip(a, x.al)) return;
          const t = alarmText(a, x.al);
          webBeep(x.al.kind);
          try {
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') new Notification(t.title, { body: t.body, tag: 'acu' + x.id, requireInteraction: x.al.kind === 'remove' });
          } catch (e) {
            /* 忽略 */
          }
          toast(t.title, x.al.kind === 'remove' ? 'warn' : '');
          refresh();
        }, delay),
      });
    }
  }

  // 测试闹钟：10 秒后响一次
  async function testAlarm(kind, p) {
    if (isApp()) {
      if (p.notify !== 'granted' || p.exact !== 'granted') return toast('请先允许通知和「闹钟和提醒」', 'warn');
      try {
        const at = Date.now() + 10000;
        const voice = kind === 'remove';
        await Native.LN.schedule({ notifications: [{ id: testIds[kind], title: voice ? '测试：拔针提醒' : '测试：行针提醒', body: '闹钟测试（10 秒）', channelId: voice ? voiceChannel : channelId(kind), sound: voice ? 'due.wav' : 'manip.wav', schedule: { at: new Date(at), allowWhileIdle: true }, isExactNotification: true, smallIcon: 'ic_stat_acu', ...(voice ? { extra: { voiceText: removalVoice(), voiceAt: at } } : {}) }] });
        toast('10 秒后响铃，可以锁屏试试');
      } catch (e) {
        toast('未能设置测试闹钟', 'warn');
      }
      return;
    }
    setTimeout(() => webBeep(kind), 10000);
    toast('保持页面打开，10 秒后响铃');
  }

  // ============================================================
  // 床位页
  // ============================================================
  function countdownText(at, now = Date.now()) {
    const left = Math.ceil((at - now) / 1000);
    if (left <= 0) return '该拔针了';
    return `剩 ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  }
  const countdownHtml = (at) => `<span class="acu-countdown" role="timer" data-remove-at="${at}">${countdownText(at)}</span>`;
  function tickCountdowns() {
    const now = Date.now();
    for (const el of $$('[data-remove-at]')) {
      const at = Number(el.dataset.removeAt);
      const label = countdownText(at, now);
      if (el.textContent !== label) el.textContent = label;
      el.closest('.bed')?.classList.toggle('due', now >= at);
    }
  }
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    tickCountdowns();
    maybeAutoRemoval();
  }, 1000);

  function bedCardHtml(n, drafts) {
    const a = onBed(n);
    if (!a) return `<button class="bed empty" data-act="acu-start" data-bed="${n}"><span class="bn">${n}号床</span><span class="plus">＋</span><span class="em">${drafts[n] ? '继续扎针草稿' : '空床，点这里扎针'}</span></button>`;
    const st = Acu.statusOf(a, cfg());
    const removing = !!a.removingAt;
    const due = st.due && !removing;
    const manipLine = a.manipCancelled ? '<span class="nx">已取消行针</span>' : st.nextManip ? `<span class="nx">行针 ${hhmm(new Date(st.nextManip.at).toISOString())}（第${st.nextManip.n}次）</span>` : '';
    const removeTime = `拔针 ${hhmm(new Date(st.removeAt).toISOString())}`;
    const overdue = -st.left >= 1 ? `（超 ${mins(-st.left)} 分）` : '';
    const timeLabel = `<b>${mins(st.elapsed)}</b> / ${st.duration} 分`;
    return `<div class="bed on${due ? ' due' : ''}" data-act="acu-bed" data-id="${esc(a.id)}">
      <span class="bn">${n}号床</span>
      <span class="who">${esc(nameOf(a))}</span>
      ${removing ? `<span class="tm">${timeLabel}</span>` : `<button type="button" class="tm bed-time" data-act="acu-quick-duration" data-id="${esc(a.id)}" aria-label="${n}号床，已留针 ${mins(st.elapsed)} / ${st.duration} 分，调整留针时长">${timeLabel}</button>`}
      <span class="pg"><i style="width:${Math.round(st.progress * 100)}%"></i></span>
      ${removing ? '<span class="nx">拔针核对中 · 计时已停止</span>' : `${manipLine}<span class="nx">${removeTime} ${countdownHtml(st.removeAt)}${overdue}</span>`}
      <span class="acts">
        ${removing ? '' : `<button type="button" class="mini" data-act="acu-toggle-manip" data-id="${esc(a.id)}">${a.manipCancelled ? '恢复行针' : '取消行针'}</button>`}
        <button type="button" class="mini red" data-act="acu-remove" data-id="${esc(a.id)}">${removing ? '继续拔针' : '拔针'}</button>
      </span>
    </div>`;
  }
  function bedsHtml() {
    const c = cfg();
    const L = Acu.bedLayout(c.beds);
    const drafts = readDrafts();
    return `<div class="beds" style="grid-template-columns:repeat(${L.cols},minmax(0,1fr))">${L.beds.map((b) => `<div class="bedcell" style="grid-column:${b.col};grid-row:${b.row}">${bedCardHtml(b.bed, drafts)}</div>`).join('')}</div>`;
  }
  function todayHtml() {
    const t = Acu.todayStr();
    const list = acuList()
      .filter((a) => a.date === t && a.status !== 'active')
      .sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    const undo = [...recentRemovals].reverse().map(([id, entry]) => {
      const current = getAcu(id);
      if (!current || current.updatedAt !== entry.completedAt || Date.now() >= entry.expiresAt) return '';
      return `<div class="card removal-undo"><b>${esc(nameOf(current))} 已拔针</b><button type="button" class="lbtn" data-act="acu-undo-removal" data-id="${esc(id)}">撤回拔针</button></div>`;
    }).join('');
    return undo + (list.length ? `<div class="count">今天已拔针（${list.length} 人）</div><div class="list">${list.map(rowHtml).join('')}</div>` : '');
  }
  function rowHtml(a) {
    return `<button class="vrow" data-act="acu-open" data-id="${esc(a.id)}">
      <div class="h"><b>${esc(nameOf(a))}</b><span style="color:var(--muted)">${esc(a.date || '日期不详')}${Acu.isActive(a) && a.bed ? ` · ${a.bed}号床` : ''}</span>${Acu.isActive(a) ? '<span class="tag">留针中</span>' : ''}</div>
      ${a.symptoms ? `<div class="c">${esc(a.symptoms)}</div>` : ''}
      <div class="r">${esc(ptsLine(a.points)) || '（未写穴位）'}</div>
      ${a.needlingFeeling ? `<div class="r">扎针感觉：${esc(a.needlingFeeling)}</div>` : ''}
      ${a.feeling ? `<div class="r" style="color:var(--green)">针后：${esc(a.feeling)}</div>` : ''}
    </button>`;
  }

  function webHintHtml() {
    if (isApp()) return '';
    return `<div class="warn" style="margin:0 0 10px">这是网页版：手机锁屏或切到别的应用后，闹钟可能不响。要锁屏也响，请安装「医案」安卓 App（设置 → 针灸 → 下载安卓 App）。</div>`;
  }

  function viewHome() {
    S.view = 'acu';
    const n = activeList().length;
    page({
      barHtml: bar('', `针灸<small>${n ? `${n} 人留针中` : '没有人在留针'}</small>`, chipHtml() + `<button class="ibtn" data-act="acu-bed-count" aria-label="增减床位" title="增减床位">${ICON.plus}</button><button class="ibtn" data-act="settings" aria-label="设置">${ICON.gear}</button>`),
      html: `${webHintHtml()}<div id="bedsBox">${bedsHtml()}</div>
        <div class="acu-tools"><button class="btn" data-act="acu-all">全部扎针记录</button><button class="btn" data-act="acu-import">记事本文字导入</button></div>
        <div id="todayBox">${todayHtml()}</div>`,
      tabs: 'acu',
    });
  }

  function refresh() {
    if (S.view === 'acu') {
      const b = $('#bedsBox');
      if (b) b.innerHTML = bedsHtml();
      const t = $('#todayBox');
      if (t) t.innerHTML = todayHtml();
      const s = $('#bar .ttl small');
      const n = activeList().length;
      if (s) s.textContent = n ? `${n} 人留针中` : '没有人在留针';
    }
    const tb = $('.tabs [data-tab=acu] .badge');
    if (tb) {
      const n = activeList().length;
      tb.textContent = n || '';
      tb.hidden = !n;
    }
  }
  setInterval(() => {
    if (document.visibilityState === 'visible') refresh();
  }, 15000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    refresh();
    tickCountdowns();
    maybeAutoRemoval();
    if (nativeReconcile) {
      reconcile();
      fillPerm();
    }
  });

  // ============================================================
  // 穴位输入（小方块 + 补全）
  // ============================================================
  function ptsEditorHtml(d) {
    const points = d.points;
    useCustom();
    return `<div class="pts" id="pts">${points.map((p, i) => `<button type="button" class="pt${Acu.isKnownPoint(p) ? '' : ' unk'}${isMarked(d, p) ? ' marked' : ''}" data-i="${i}">${esc(p)}</button>`).join('')}<input id="ptIn" type="text" placeholder="${points.length ? '继续加穴位…' : '穴位：名称或拼音首字母（zsl＝足三里）'}" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" /></div>
      <div class="sugg" id="ptSug"></div>`;
  }
  let usageCache = null;
  function usage() {
    if (!usageCache || usageCache.rev !== S.rev) usageCache = { rev: S.rev, m: Acu.pointUsage(S.db.acu) };
    return usageCache.m;
  }

  function bindPointOrder(box, inp, d, onChange) {
    const toggle = $('#ptSort');
    const hint = $('#ptSortHint');
    let selected = null;
    let target = null;
    let drag = null;
    const select = (chip) => {
      selected?.classList.remove('pt-selected');
      if (selected) selected.setAttribute('aria-pressed', 'false');
      selected = chip;
      if (chip) {
        chip.classList.add('pt-selected');
        chip.setAttribute('aria-pressed', 'true');
      }
    };
    const highlight = (chip) => {
      target?.classList.remove('pt-drop');
      target = chip;
      target?.classList.add('pt-drop');
    };
    const move = (chip, dest) => {
      select(null);
      if (chip === dest || !dest) return;
      const from = Number(chip.dataset.i);
      const to = Number(dest.dataset.i);
      const [point] = d.points.splice(from, 1);
      d.points.splice(to, 0, point);
      const reference = from < to ? dest.nextElementSibling : dest;
      if (box.moveBefore) box.moveBefore(chip, reference);
      else box.insertBefore(chip, reference);
      $$('.pt', box).forEach((el, i) => (el.dataset.i = i));
      chip.focus({ preventScroll: true });
      onChange();
      toast(`${point}移到第 ${to + 1} 位`);
    };
    const pick = (chip) => {
      if (selected === chip) select(null);
      else if (selected) move(selected, chip);
      else select(chip);
    };
    const clearDrag = () => {
      if (!drag) return;
      const id = drag.id;
      drag = null;
      highlight(null);
      if (box.hasPointerCapture(id)) box.releasePointerCapture(id);
    };
    const mode = (sorting) => {
      clearDrag();
      select(null);
      d._sorting = sorting;
      box.classList.toggle('sorting', sorting);
      toggle.hidden = d.points.length < 2;
      toggle.textContent = sorting ? '完成排序' : '调整顺序';
      hint.hidden = !sorting;
      inp.hidden = sorting;
      $('#ptSug').hidden = sorting;
      for (const chip of $$('.pt', box)) {
        if (sorting) chip.setAttribute('aria-pressed', 'false');
        else chip.removeAttribute('aria-pressed');
      }
    };
    mode(!!d._sorting && d.points.length > 1);
    toggle.onclick = () => mode(!d._sorting);
    box.addEventListener('pointerdown', (e) => {
      const chip = e.target.closest('.pt');
      if (!d._sorting || !chip || e.button !== 0 || drag) return;
      drag = {
        id: e.pointerId, x: e.clientX, y: e.clientY, chip, moved: false,
        slots: $$('.pt', box).map((el) => ({ el, rect: el.getBoundingClientRect() })),
      };
    });
    const destination = (x, y) => {
      const bounds = box.getBoundingClientRect();
      if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return null;
      let closest = null;
      let distance = Infinity;
      for (const { el, rect } of drag.slots) {
        const dx = Math.max(rect.left - x, x - rect.right, 0);
        const dy = Math.max(rect.top - y, y - rect.bottom, 0);
        const candidate = dx * dx + dy * dy;
        if (candidate < distance) {
          closest = el;
          distance = candidate;
        }
      }
      return closest;
    };
    box.addEventListener('pointermove', (e) => {
      if (drag?.id !== e.pointerId) return;
      if (!drag.moved) {
        if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 8) return;
        drag.moved = true;
        box.setPointerCapture(e.pointerId);
        select(drag.chip);
      }
      const dest = destination(e.clientX, e.clientY);
      highlight(dest === drag.chip ? null : dest);
    });
    box.addEventListener('pointerup', (e) => {
      if (drag?.id !== e.pointerId) return;
      const { chip, moved } = drag;
      const dest = moved ? destination(e.clientX, e.clientY) : null;
      clearDrag();
      if (moved) move(chip, dest);
      else pick(chip);
    });
    const abort = (e) => {
      if (drag?.id !== e.pointerId || (e.type === 'lostpointercapture' && e.target !== box)) return;
      clearDrag();
      select(null);
    };
    box.addEventListener('pointercancel', abort);
    box.addEventListener('lostpointercapture', abort);
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && d._sorting) {
        clearDrag();
        select(null);
      }
    });
    return (chip, e) => {
      if (!d._sorting) return false;
      if (chip && e.detail === 0) pick(chip);
      return true;
    };
  }

  function bindPts(d, onChange) {
    const box = $('#pts');
    const inp = $('#ptIn');
    const redraw = () => {
      const keep = document.activeElement === inp;
      const v = inp.value;
      box.outerHTML = ptsEditorHtml(d).replace(/<div class="sugg"[^]*$/, '');
      $('#ptIn').value = v;
      bindPts(d, onChange);
      if (keep) $('#ptIn').focus();
    };
    const sortClick = bindPointOrder(box, inp, d, onChange);
    const add = (txt) => {
      for (const p of Acu.expandGroups(Acu.splitPoints(txt), groups())) Acu.addPoint(d.points, Acu.canonPoint(p));
      inp.value = '';
      onChange();
      redraw();
    };
    function showSug() {
      const s = $('#ptSug');
      const raw = $('#ptIn').value.trim();
      const side = /^(双|两|左|右)/.exec(raw);
      const q = side ? raw.slice(1) : raw;
      let names;
      if (q) names = Acu.searchPoints(q, usage(), 14, groups());
      else {
        const u = [...usage().keys()].sort((a, b) => usage().get(b) - usage().get(a));
        const selected = new Set(d.points.map(Acu.pointBase));
        names = [...new Set([...u, ...COMMON, ...Acu.POINTS])].filter((p) => !selected.has(p)).slice(0, 32);
      }
      names = names.filter((n) => !d.points.some((p) => Acu.pointBase(p) === n));
      const gs = groups();
      s.innerHTML = names.map((n) => (gs[n] ? `<button type="button" class="sg grp" data-name="${esc(n)}" title="${esc(gs[n].join('、'))}">${esc(n)}<small>${gs[n].length}穴</small></button>` : `<button type="button" class="sg${Acu.isCustomPoint(n) ? ' cus' : ''}" data-name="${esc((side ? side[1] : '') + Acu.pickLabel(n))}">${esc((side ? side[1] : '') + Acu.pickLabel(n))}</button>`)).join('') + (q && /[\u4e00-\u9fa5]/.test(q) && !names.includes(q) ? `<button type="button" class="sg raw" data-name="${esc(raw)}">加「${esc(raw)}」</button>` : '');
    }
    $('#ptIn').addEventListener('input', (e) => {
      const v = e.target.value;
      if (/[\s,，、;；]$/.test(v) && v.trim()) return add(v);
      showSug();
    });
    $('#ptIn').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const v = e.target.value.trim();
        if (!v) return;
        const first = $('#ptSug .sg');
        add(first && !first.classList.contains('raw') && !/温针(?:灸)?$/.test(v) ? first.dataset.name : v);
      } else if (e.key === 'Backspace' && !e.target.value && d.points.length) {
        d.points.pop();
        onChange();
        redraw();
      }
    });
    $('#ptSug').onclick = (e) => {
      const b = e.target.closest('.sg');
      if (!b) return;
      add(b.dataset.name);
      $('#ptIn').focus();
    };
    box.onclick = async (e) => {
      const b = e.target.closest('.pt');
      if (sortClick(b, e)) return;
      if (!b) return $('#ptIn').focus();
      const i = Number(b.dataset.i);
      const p = d.points[i];
      const pr = Acu.partsOf(p);
      const has = (m) => pr.tags.includes(m);
      const unknown = pr.name.split('透').filter((x) => x && !Acu.isKnownPoint(x));
      const v = await sheet({
        title: p,
        body: `<div class="chips">${[
          ['双', '双'],
          ['左', '左'],
          ['右', '右'],
          ['', '不分左右'],
        ]
          .map(([x, t]) => `<button type="button" class="lbtn${pr.side === x ? ' on' : ''}" data-pick="side:${x}">${t}</button>`)
          .join('')}</div>
          <div class="chips" style="margin-top:10px">${['刺血', '灸', '温针'].map((m) => `<button type="button" class="lbtn${has(m) ? ' on' : ''}" data-pick="mod:${m}">${m}</button>`).join('')}</div>
          ${unknown.length ? `<div class="chips" style="margin-top:10px"><button type="button" class="lbtn" data-pick="cust">把「${esc(unknown.join('、'))}」存为自定义穴位</button></div>` : ''}
          <div class="chips" style="margin-top:14px"><button type="button" class="lbtn red" data-pick="mark">${isMarked(d, p) ? '取消标红' : '拔针时标红'}</button><button type="button" class="lbtn red" data-pick="del">去掉这个穴位</button></div>`,
        buttons: [{ text: '取消', value: null }],
        onOpen: (bx, done) =>
          bx.addEventListener('click', (ev) => {
            const c = ev.target.closest('[data-pick]');
            if (c) done(c.dataset.pick);
          }),
      });
      if (v == null) return;
      if (v === 'del') {
        d.points.splice(i, 1);
        delete d.pointMarks?.[Acu.canonPoint(p)];
      } else if (v === 'mark') {
        d.pointMarks = { ...d.pointMarks, [Acu.canonPoint(p)]: !isMarked(d, p) };
      } else if (v === 'cust') {
        const cur = useCustom();
        const add = unknown.filter((n) => !cur.some((c) => c.name === n)).map((name) => ({ name, alias: [], mod: '', py: '' }));
        if ((await saveCustom(cur.concat(add))) >= 0) toast('已存为自定义穴位');
        d.points = d.points.map(Acu.canonPoint);
      } else {
        const [k, val] = v.split(':');
        if (k === 'side') pr.side = val;
        else pr.tags = has(val) ? pr.tags.filter((t) => t !== val) : pr.tags.concat(val);
        d.points[i] = Acu.buildLabel(pr);
        const mark = pointMark(d, p);
        if (mark !== undefined) d.pointMarks = { ...d.pointMarks, [Acu.canonPoint(d.points[i])]: mark };
      }
      onChange();
      redraw();
    };
    showSug();
  }

  // ============================================================
  // 开始扎针 / 编辑记录
  // ============================================================
  function copySource(d, pending) {
    const source = d.pointCopySource;
    return source?.date && source.patientId === d.patientId && !pending?.trim() ? source : null;
  }
  function copyButtonText(d, pending) {
    const source = copySource(d, pending);
    if (source?.kind === 'last') return '复制上次穴位';
    return source ? '复制本诊穴位' : '复制当前穴位';
  }
  function updateCopyButton(d) {
    const button = $('[data-act="acu-copy"]');
    if (button) button.textContent = copyButtonText(d, $('#ptIn')?.value);
  }
  function clearCopySourceIfEdited(d, before) {
    if (d.pointCopySource && (d.pointCopySource.patientId !== d.patientId ||
      before.length !== d.points.length || before.some((point, i) => point !== d.points[i]))) delete d.pointCopySource;
  }
  const draftStoreKey = () => 'yian.acuDrafts.' + S.cfg.repo;
  let draftFallback = null;
  function readDrafts() {
    if (draftFallback) return draftFallback;
    try {
      return JSON.parse(localStorage.getItem(draftStoreKey())) || {};
    } catch {
      return {};
    }
  }
  function writeDraft(d, draft) {
    const drafts = readDrafts();
    if (draft) drafts[d._draftKey] = draft;
    else delete drafts[d._draftKey];
    try {
      localStorage.setItem(draftStoreKey(), JSON.stringify(drafts));
      draftFallback = null;
    } catch {
      if (!draftFallback) toast('手机存储写入失败，请先保留应用运行', 'warn');
      draftFallback = drafts;
    }
  }
  function newDraft(entry) {
    const pid = entry.startsWith('p:') ? entry.slice(2) : null;
    const d = {
      _for: location.hash, _draftKey: pid ? 'p:' + pid : String(Number(entry) || 0),
      _sessionId: Acu.uid(), id: null, patientId: pid, bed: pid ? null : Number(entry) || null,
      points: [], symptoms: '', q: '', pending: '',
    };
    const saved = readDrafts()[d._draftKey];
    if (saved && !(S.db.acu || []).some((a) => a.id === saved._sessionId)) return Object.assign(d, saved);
    if (saved) writeDraft(d, null);
    return d;
  }
  function persistNewDraft() {
    const d = S.acuDraft;
    if (!S.cfg || S.view !== 'acunew' || !d?._draftKey || !$('#aform')) return;
    const pending = $('#ptIn').value;
    const symptoms = $('#aSym').value;
    const hasContent = !!(d.newName || d.points.length || pending.trim() || symptoms.trim());
    const { _sessionId, patientId, newName, newGender, points, pointMarks, pointCopySource } = d;
    if (hasContent) writeDraft(d, {
      _sessionId, patientId, newName, newGender, points, pointMarks, pointCopySource, pending, symptoms,
      bed: Number($('#aBed').value) || null, durationMin: $('#aDuration').value,
    });
    else if (readDrafts()[d._draftKey]) writeDraft(d, null);
    $('#discardAcuDraft').hidden = !hasContent;
  }
  window.addEventListener('pagehide', persistNewDraft);
  function clearDrafts() {
    draftFallback = null;
    localStorage.removeItem(draftStoreKey());
  }

  function patientPickHtml(d) {
    if (d.patientId) {
      const p = getPatient(d.patientId);
      return `<div class="picked"><span class="avatar ${p && p.gender === '男' ? 'm' : p && p.gender === '女' ? 'f' : ''}">${esc(((p && p.name) || '?').slice(0, 1))}</span><b>${esc(p ? p.name : '')}</b><small>${esc(p ? [p.gender, Logic.ageText(p)].filter(Boolean).join(' ') : '')}</small>${d.id ? '' : '<button type="button" class="lbtn" data-act="acu-repick">换人</button>'}</div>`;
    }
    if (d.newName) return `<div class="picked"><span class="avatar ${d.newGender === '男' ? 'm' : d.newGender === '女' ? 'f' : ''}">${esc(d.newName.slice(0, 1))}</span><b>${esc(d.newName)}</b><small>新患者${d.newGender ? ' · ' + d.newGender : ''}</small><button type="button" class="lbtn" data-act="acu-repick">换人</button></div>`;
    return `<input id="pq" type="search" placeholder="搜姓名 / 拼音首字母 / 电话" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(d.q || '')}" /><div class="plist" id="pres">${pickResults(d)}</div>`;
  }
  function pickResults(d) {
    const q = (d.q || '').trim();
    let list = patientsActive().filter((p) => Logic.matchPatient(p, q));
    // 没输入时：最近扎过针 / 看过病的排前面
    const recent = new Map();
    for (const a of acuList()) recent.set(a.patientId, Math.max(recent.get(a.patientId) || 0, Date.parse(a.startAt || a.date) || 0) + 1e13);
    for (const v of S.db.visits) if (!v.deletedAt) recent.set(v.patientId, Math.max(recent.get(v.patientId) || 0, Date.parse(v.date) || 0));
    const busy = new Set(activeList().map((a) => a.patientId));
    list.sort((a, b) => (recent.get(b.id) || 0) - (recent.get(a.id) || 0));
    if (!q) list = list.slice(0, 8);
    const exact = q && patientsActive().some((p) => p.name === q);
    return (
      list.map((p) => `<button type="button" class="prow" data-act="acu-pick" data-id="${esc(p.id)}"><span class="avatar ${p.gender === '男' ? 'm' : p.gender === '女' ? 'f' : ''}">${esc((p.name || '?').slice(0, 1))}</span><b>${esc(p.name)}</b><small>${esc([p.gender, Logic.ageText(p)].filter(Boolean).join(' '))}${busy.has(p.id) ? ' · 正在留针' : ''}</small></button>`).join('') +
      (q && !exact && /^[一-龥·]{1,8}$/.test(q) ? `<button type="button" class="prow new" data-act="acu-newp"><span class="avatar">＋</span><b>新患者「${esc(q)}」</b></button>` : '') +
      (!list.length && !q ? '<div class="empty" style="padding:16px">还没有患者</div>' : '')
    );
  }

  function sessionFields(d, c) {
    const beds = Array.from({ length: c.beds }, (_, i) => {
      const bed = i + 1;
      const occupied = onBed(bed);
      const busy = occupied && occupied.id !== d.id;
      return `<option value="${bed}" ${Number(d.bed) === bed ? 'selected' : ''} ${busy ? 'disabled' : ''}>${bed}号床${busy ? '（占用）' : ''}</option>`;
    }).join('');
    return `<div class="two acu-session-fields">
      <label class="field"><span>床位</span><select id="aBed" name="bed" required><option value="">选空床</option>${beds}</select></label>
      ${durationField(d.durationMin ?? c.duration)}
    </div>`;
  }
  const durationField = (value) => `<label class="field"><span>留针时长（分钟）</span><input type="number" id="aDuration" name="duration" inputmode="numeric" min="5" max="240" step="1" required value="${esc(value)}" /></label>`;

  async function quickDuration(id) {
    const a = getAcu(id);
    if (!Acu.isActive(a) || a.removingAt) return;
    const st = Acu.statusOf(a, cfg());
    const value = await sheet({
      title: '调整留针时长',
      body: `<p class="sheet-sub">已留针 ${mins(st.elapsed)} 分钟，输入此次留针的总时长。</p><form id="quickDuration">${durationField(st.duration)}</form>`,
      buttons: [{ text: '取消', value: null }, { text: '保存', value: null, primary: true }],
      onOpen: (box, done) => {
        const form = $('#quickDuration', box);
        const input = $('#aDuration', form);
        const save = $$('.btns .btn', box)[1];
        save.type = 'submit';
        save.setAttribute('form', form.id);
        save.addEventListener('click', (e) => e.stopImmediatePropagation(), true);
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          done(input.valueAsNumber);
        });
      },
    });
    if (value == null || value === st.duration) return;
    const ok = await commit(() => {
      const current = getAcu(id);
      if (!Acu.isActive(current) || current.removingAt) throw new Error('该床已进入拔针核对或已结束留针');
      current.durationMin = value;
      delete current.plannedRemoveAt;
      current.updatedAt = new Date().toISOString();
    });
    if (!ok) return;
    refresh();
    if ((await reconcile()) === false) return toast('时长已保存，系统闹钟未更新', 'warn');
    toast(`留针时长已改为 ${value} 分钟`);
  }

  function formHtml(d) {
    const isNew = !d.id;
    const active = Acu.isActive(d);
    const c = cfg();
    const last = lastPointRecord(d);
    return `<form id="aform" autocomplete="off" onsubmit="return false">
      <div class="card"><h3>患者${active && d.removingAt && d.bed ? `<span class="bedtag">${d.bed}号床</span>` : ''}</h3><div id="pickBox">${patientPickHtml(d)}</div>${isNew || (active && !d.removingAt) ? sessionFields(d, c) : ''}</div>
      <div class="card"><h3 class="hflex">穴位 <small id="ncount">${d.points.length ? `${d.points.length} 穴` : ''}</small></h3><div class="chips acu-point-tools"><button type="button" class="lbtn" data-act="acu-copy">${copyButtonText(d, d.pending)}</button><button type="button" class="lbtn" id="ptSort" hidden>调整顺序</button>${last ? `<button type="button" class="lbtn" data-act="acu-last">用上次的（${esc(last.date)}）</button>` : ''}</div><p class="hint pt-sort-hint" id="ptSortHint" hidden>拖动穴位，或依次点选穴位和目标位置。</p>${ptsEditorHtml(d)}</div>
      <div class="card"><h3>症状 <small>选填</small></h3><textarea id="aSym" rows="2" placeholder="这次哪里不舒服">${esc(d.symptoms || '')}</textarea></div>
      ${
        isNew
          ? `<p class="hint" style="margin:0 4px 90px">拔针前 1 分 30 秒${isApp() ? '语音提醒' : '响铃'}。${c.interval ? `留针期间每 ${c.interval} 分钟提醒行针。` : ''}</p>`
          : `<div class="card"><h3>针后感觉 <small>选填</small></h3><textarea id="aFeel" rows="2">${esc(d.feeling || '')}</textarea></div>
        <div class="card"><h3>时间</h3>
          <label class="field"><span>日期</span><input type="date" id="aDate" value="${esc(d.date || '')}" /></label>
        </div><div style="height:80px"></div>`
      }
    </form>`;
  }

  function viewForm(id, entry = '') {
    const a = id ? getAcu(id) : null;
    S.view = id ? 'acuedit' : 'acunew';
    S.formHash = location.hash;
    if (!S.acuDraft || S.acuDraft._for !== location.hash) {
      S.acuDraft = a ? Object.assign(JSON.parse(JSON.stringify(a)), { _for: location.hash, points: (a.points || []).map(Acu.canonPoint) }) : newDraft(entry);
      if (a?.date && a.date < Acu.todayStr() && !Acu.isActive(a)) {
        S.acuDraft.pointCopySource = { kind: 'record', patientId: a.patientId, date: a.date };
      }
    }
    const d = S.acuDraft;
    page({
      barHtml: bar(backBtn, id ? (Acu.isActive(a) ? '留针中' : '扎针记录') : '开始扎针', id ? '' : '<button type="button" class="lbtn" id="discardAcuDraft" data-act="acu-discard-draft" hidden>丢弃草稿</button>'),
      html: formHtml(d),
      savebar: id ? `<button class="red" data-act="acu-del" type="button">删除</button>${Acu.isActive(a) ? '<button class="gray" data-act="acu-remove" data-id="' + esc(id) + '" type="button">拔针</button>' : ''}<button data-act="acu-save" type="button">保存</button>` : `<button data-act="acu-go" type="button">开始留针</button>`,
    });
    bindForm(d);
  }
  function bindForm(d) {
    $('#ptIn').value = d.pending || '';
    const pq = $('#pq');
    if (pq)
      pq.addEventListener('input', (e) => {
        d.q = e.target.value;
        $('#pres').innerHTML = pickResults(d);
      });
    let before = d.points.slice();
    bindPts(d, () => {
      clearCopySourceIfEdited(d, before);
      before = d.points.slice();
      updateCopyButton(d);
      S.dirty = !!d.id;
      const n = $('#ncount');
      if (n) n.textContent = d.points.length ? `${d.points.length} 穴` : '';
      if (!d.id) persistNewDraft();
    });
    $('#aform').addEventListener('input', (e) => {
      if (e.target.id === 'ptIn') updateCopyButton(d);
      if (!d.id) return persistNewDraft();
      if (e.target.id === 'ptIn' || e.target.id === 'pq') return;
      if (d.id) S.dirty = true;
    });
    if (!d.id) persistNewDraft();
  }
  function readForm(d) {
    const before = d.points.slice();
    const v = (id) => {
      const el = $('#' + id);
      return el ? el.value : undefined;
    };
    if (v('aSym') !== undefined) d.symptoms = v('aSym').trim();
    if (v('aFeel') !== undefined) d.feeling = v('aFeel').trim();
    const pending = v('ptIn');
    if (pending && pending.trim()) for (const p of Acu.expandGroups(Acu.splitPoints(pending), groups())) Acu.addPoint(d.points, Acu.canonPoint(p));
    d.pending = '';
    $('#ptIn').value = '';
    d.points = (d.points || []).map(Acu.canonPoint);
    clearCopySourceIfEdited(d, before);
    updateCopyButton(d);
    if (v('aDate') !== undefined && v('aDate')) d.date = v('aDate');
    if (v('aBed') !== undefined) d.bed = Number(v('aBed')) || null;
    if (v('aDuration') !== undefined) d.durationMin = v('aDuration');
  }

  function validSessionFields(d) {
    const bed = $('#aBed');
    const duration = $('#aDuration');
    if (bed && !bed.reportValidity()) return false;
    if (duration && !duration.reportValidity()) return false;
    const occupied = onBed(d.bed);
    if (d.bed && (d.bed > cfg().beds || (occupied && occupied.id !== d.id))) {
      toast(`${d.bed}号床已不可用，请选其他空床`, 'warn');
      bed?.focus();
      return false;
    }
    return true;
  }

  function createPatientIfNeeded(db, d, now) {
    if (d.patientId) return d.patientId;
    const id = Logic.uid('p');
    db.patients.push({ id, name: d.newName, gender: d.newGender || '', birth: '', birthYear: '', phone: '', allergy: '', history: '', note: '', tags: [], py: null, pyFull: null, createdAt: now, updatedAt: now });
    return id;
  }

  async function startSession() {
    const d = S.acuDraft;
    if (!d?._draftKey) return;
    readForm(d);
    persistNewDraft();
    if (!d.patientId && !d.newName) return toast('先选患者', 'warn');
    if (!validSessionFields(d)) return;
    if (!d.points.length && !(await confirmSheet('还没写穴位', '不写穴位也可以开始，拔针时就没法逐个核对了。要先加穴位吗？', '直接开始'))) return;
    if (d.patientId && activeList().some((a) => a.patientId === d.patientId) && !(await confirmSheet('这位患者正在留针', '还要再开一个床位吗？', '继续'))) return;
    const now = new Date();
    const iso = now.toISOString();
    const c = cfg();
    const id = d._sessionId;
    const ok = await commit((db) => {
      if (db.acu?.some((a) => a.id === id)) throw new Error('这份草稿已经开始留针');
      if (d.bed > cfg().beds || onBed(d.bed)) throw new Error('这张床已不可用，请选其他空床');
      if (!Array.isArray(db.acu)) db.acu = [];
      const patientId = createPatientIfNeeded(db, d, iso);
      db.acu.push({ id, patientId, date: Acu.todayStr(now), bed: d.bed, points: d.points.slice(), pointMarks: savedMarks(d), symptoms: d.symptoms || '', feeling: '', note: '', status: 'active', startAt: iso, endAt: null, durationMin: Number(d.durationMin), intervalMin: c.interval, manip: [], createdAt: iso, updatedAt: iso });
    });
    if (!ok) return;
    writeDraft(d, null);
    S.acuDraft = null;
    S.dirty = false;
    await maybeAskPerms();
    await reconcile();
    toast(`开始留针，${hhmm(new Date(now.getTime() + Number(d.durationMin) * 60000).toISOString())} 拔针`);
    back('/acu');
  }

  async function saveForm({ auto = false } = {}) {
    const d = S.acuDraft;
    if (!d || !d.id || !$('#aform')) return true;
    const initialDuration = Number($('#aDuration')?.defaultValue);
    readForm(d);
    if (!validSessionFields(d)) return false;
    const now = new Date().toISOString();
    const ok = await commit((db) => {
      const x = db.acu.find((q) => q.id === d.id);
      if (!x) throw new Error('这条记录已被删除');
      Object.assign(x, { points: d.points.slice(), pointMarks: savedMarks(d), symptoms: d.symptoms || '', feeling: d.feeling || '', date: d.date || x.date, updatedAt: now });
      if (Acu.isActive(x) && !x.removingAt) {
        x.bed = d.bed;
        if (initialDuration && Number(d.durationMin) !== initialDuration) {
          x.durationMin = Number(d.durationMin) || x.durationMin;
          delete x.plannedRemoveAt;
        }
      }
      if (x.status === 'done') {
        Object.assign(x, { bed: null, startAt: null, endAt: null, manip: [] });
        delete x.manipCancelled;
        delete x.removingAt;
        delete x.plannedRemoveAt;
      }
    });
    if (!ok) return false;
    S.dirty = false;
    await reconcile();
    toast(auto ? '已自动保存' : '已保存');
    return true;
  }

  let askedPerm = false;
  async function maybeAskPerms() {
    if (askedPerm) return;
    askedPerm = true;
    const p = await permState();
    if (p.app ? p.notify !== 'granted' || p.exact !== 'granted' : p.notify === 'default') await askPerms();
  }

  // ============================================================
  // 行针、拔针
  // ============================================================
  const changingManip = new Set();
  async function toggleManip(id) {
    const a = getAcu(id);
    if (!Acu.isActive(a) || a.removingAt || changingManip.has(id)) return;
    const cancelled = !a.manipCancelled;
    changingManip.add(id);
    try {
      const ok = await commit(() => {
        a.manipCancelled = cancelled;
        a.updatedAt = new Date().toISOString();
      });
      if (!ok) return;
      refresh();
      const updated = await reconcile();
      if (updated === false) toast('闹钟未更新，请检查闹钟权限后重试', 'warn');
      else toast(cancelled ? '已取消行针，拔针照常提醒' : '已恢复后续行针提醒');
    } finally {
      changingManip.delete(id);
    }
  }

  const removalOpen = new Set();
  const removalChecks = new Map();
  const shownDeadlines = new Map();
  const recentRemovals = new Map();
  const undoDuration = 5 * 60000;
  async function undoRemoval(id) {
    const entry = recentRemovals.get(id);
    if (!entry || Date.now() >= entry.expiresAt) return toast('这次拔针已过撤回时间', 'warn');
    const ok = await commit(() => {
      const current = getAcu(id);
      if (!current || current.status !== 'done' || current.updatedAt !== entry.completedAt) throw new Error('记录已变化，请重新查看');
      if (entry.bed > cfg().beds || onBed(Number(entry.bed))) throw new Error('原床位已不可用，暂时无法撤回');
      const { completedAt, expiresAt, ...active } = entry;
      Object.assign(current, active, { status: 'active', updatedAt: new Date().toISOString() });
      const deadline = Acu.statusOf(current, cfg()).removeAt;
      if (deadline <= Date.now()) shownDeadlines.set(id, deadline);
    });
    if (!ok) return;
    recentRemovals.delete(id);
    refresh();
    if ((await reconcile()) === false) return toast('已撤回拔针，系统闹钟未更新', 'warn');
    toast('已撤回拔针，恢复留针');
  }
  let notificationBed;
  function maybeAutoRemoval() {
    if (!S.cfg || document.visibilityState !== 'visible' || removalOpen.size || $('#sheetRoot .sheet-mask')) return;
    const now = Date.now();
    const editing = S.view === 'acuedit' && (S.dirty || $('#ptIn')?.value.trim()) ? S.acuDraft?.id : null;
    const pending = activeList().filter((a) => !a.removingAt && a.id !== editing)
      .map((a) => ({ id: a.id, at: Acu.statusOf(a, cfg(), now).removeAt }))
      .filter(({ at }) => at <= now)
      .sort((a, b) => a.at - b.at);
    const target = pending.find(({ id }) => id === notificationBed)
      || pending.find(({ id, at }) => shownDeadlines.get(id) !== at);
    if (!target) return;
    if (target.id === notificationBed) notificationBed = null;
    void removeFlow(target.id, true);
  }

  async function removeFlow(id, automatic = false) {
    if (!Acu.isActive(getAcu(id)) || removalOpen.has(id)) return;
    removalOpen.add(id);
    const pressedAt = new Date().toISOString();
    try {
      if (!automatic && S.view === 'acuedit' && S.acuDraft?.id === id && (S.dirty || $('#ptIn')?.value.trim())) {
        if (!(await saveForm())) return;
      }
      const a = getAcu(id);
      if (!Acu.isActive(a)) return;
      if (!automatic && !a.removingAt && !(await setRemoving(id, pressedAt))) return;
      const current = getAcu(id);
      if (Acu.isActive(current)) {
        const status = Acu.statusOf(current, cfg());
        if (status.due) shownDeadlines.set(id, status.removeAt);
        await checkRemoval(current);
      }
    } finally {
      removalOpen.delete(id);
    }
  }

  async function setRemoving(id, at) {
    const ok = await commit((db) => {
      const a = db.acu.find((item) => item.id === id);
      if (!Acu.isActive(a)) throw new Error('这条记录已结束留针');
      if (at) a.removingAt = at;
      else delete a.removingAt;
      a.updatedAt = new Date().toISOString();
    });
    if (!ok) return false;
    if (at) retireVoice(id);
    refresh();
    if ((await reconcile()) === false) toast('系统闹钟未更新，请检查闹钟权限', 'warn');
    return true;
  }

  async function extendSession(a) {
    const oldDeadline = Acu.statusOf(a, cfg()).removeAt;
    const clockLabel = (target, now) => {
      const date = new Date(target);
      const day = date.toDateString() === new Date(now).toDateString() ? '今天' : '次日';
      return `${day} ${hhmm(date)}`;
    };
    const at = await sheet({
      title: '继续留针',
      body: `<form id="extendAcu">
        <div class="chips">
          <label><input type="radio" name="extension" value="minutes" checked /> 延长多久</label>
          <label><input type="radio" name="extension" value="clock" /> 扎到几点</label>
        </div>
        <label class="field"><span>延长分钟数</span><input id="extendMinutes" name="minutes" type="number" min="1" max="240" inputmode="numeric" required value="10" /></label>
        <label class="field" hidden><span>拔针时刻</span><input id="extendClock" name="clock" type="time" required disabled /></label>
        <p class="sheet-sub acu-extension-preview" id="extensionPreview"></p>
      </form>`,
      buttons: [{ text: '返回核对', value: null }, { text: '继续留针', value: null, primary: true }],
      onOpen: (box, done) => {
        const form = $('#extendAcu', box);
        const minutes = $('#extendMinutes', form);
        const clock = $('#extendClock', form);
        clock.value = hhmm(new Date(Math.ceil(Math.max(Date.now(), oldDeadline) / 60000) * 60000 + 10 * 60000));
        const save = $$('.btns .btn', box)[1];
        save.type = 'submit';
        save.setAttribute('form', form.id);
        save.addEventListener('click', (e) => e.stopImmediatePropagation(), true);
        const getAt = (now) => {
          if (clock.disabled) return Math.max(now, oldDeadline) + minutes.valueAsNumber * 60000;
          const [hour, minute] = clock.value.split(':').map(Number);
          if (!clock.value) return NaN;
          const date = new Date(now);
          date.setHours(hour, minute, 0, 0);
          if (date <= now) date.setDate(date.getDate() + 1);
          return date.getTime();
        };
        const update = () => {
          const useClock = form.elements.extension.value === 'clock';
          minutes.disabled = minutes.parentElement.hidden = useClock;
          clock.disabled = clock.parentElement.hidden = !useClock;
          clock.setCustomValidity('');
          const now = Date.now();
          const target = getAt(now);
          $('#extensionPreview', form).textContent = target > Math.max(now, oldDeadline) ? `预计拔针 ${clockLabel(target, now)}` : '';
        };
        form.addEventListener('input', update);
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          const now = Date.now();
          const target = getAt(now);
          if (target <= Math.max(now, oldDeadline)) {
            clock.setCustomValidity('请选择比原计划拔针更晚的时刻');
            clock.reportValidity();
            return;
          }
          done(target);
        });
        update();
      },
    });
    if (!Number.isFinite(at)) return false;
    const ok = await commit(() => {
      const current = getAcu(a.id);
      if (!Acu.isActive(current) || at <= Math.max(Date.now(), Acu.statusOf(current, cfg()).removeAt)) throw new Error('拔针时间已变化，请重新选择');
      current.plannedRemoveAt = new Date(at).toISOString();
      current.durationMin = Acu.statusOf(current, cfg()).duration;
      delete current.removingAt;
      current.updatedAt = new Date().toISOString();
    });
    if (!ok) return false;
    removalChecks.delete(a.id);
    refresh();
    if ((await reconcile()) === false) toast('时间已保存，系统闹钟未更新', 'warn');
    else toast(`已续针，${clockLabel(at, Date.now())} 拔针`);
    return true;
  }

  // 拔针：列出所有穴位，一个一个点过才能确认
  async function checkRemoval(a) {
    const id = a.id;
    const pts = (a.points || []).filter(Acu.needsRemoval);
    const skip = (a.points || []).filter((p) => !Acu.needsRemoval(p));
    const body = document.createElement('div');
    const timing = a.removingAt ? '计时已停止。' : '已到拔针时间。';
    body.innerHTML = `${pts.length ? `<p class="sheet-sub"><span id="removalTiming">${timing}</span>拔一个点一个，全部点完才能确认（共 ${pts.length} 处）${skip.length ? `<br>刺血、灸的不用拔：${esc(skip.join('、'))}` : ''}</p>
        <div class="rmv">${pts.map((p, i) => {
          const marked = isMarked(a, p);
          return `<button type="button" class="rp${marked ? ' marked' : ''}" data-i="${i}" aria-pressed="false"><span>${esc(p)}</span>${marked ? '<span class="rp-attn">重点</span>' : ''}${Acu.needleCount(p) > 1 ? '<small>两侧</small>' : ''}</button>`;
        }).join('')}</div>
        <p class="rmv-c" id="rmvC">已核对 0 / ${pts.length}</p>`
      : `<p>${timing}这次没有写穴位，无法逐个核对。请自己确认针都拔干净了。</p>`}
      <button type="button" class="lbtn" id="extendAcuBtn">继续留针</button>
      <label class="field" style="margin-top:10px"><span>针后感觉（选填）</span><textarea id="rFeel" rows="2" style="min-height:60px">${esc(a.feeling || '')}</textarea></label>`;
    const signature = JSON.stringify(pts);
    const previous = removalChecks.get(id);
    const done = previous?.signature === signature ? previous.done : new Set();
    removalChecks.set(id, { signature, done });
    let pauseOnCheck;
    const v = await sheet({
      title: `拔针：${a.bed ? a.bed + '号床 ' : ''}${nameOf(a)}`,
      body,
      buttons: [
        { text: '恢复计时', value: 'leave' },
        { text: '确认已全部拔针', value: 'ok', primary: true },
      ],
      onOpen: (box, closeChecklist) => {
        const [backBtn, okBtn] = $$('.btns .btn', box);
        const extend = $('#extendAcuBtn', box);
        extend.addEventListener('click', () => {
          if (!done.size && !pauseOnCheck) closeChecklist('extend');
        });
        const upd = () => {
          backBtn.textContent = done.size ? '稍后继续' : getAcu(id)?.removingAt ? '撤回拔针' : '关闭';
          extend.hidden = !!done.size || !!pauseOnCheck;
          okBtn.disabled = done.size < pts.length;
          okBtn.textContent = done.size < pts.length ? `还有 ${pts.length - done.size} 个没核对` : '确认已全部拔针';
          const c = $('#rmvC', box);
          if (c) c.textContent = `已核对 ${done.size} / ${pts.length}`;
          $$('.rmv .rp', box).forEach((b, i) => {
            b.classList.toggle('ok', done.has(i));
            b.setAttribute('aria-pressed', String(done.has(i)));
          });
        };
        box.addEventListener('click', async (e) => {
          const b = e.target.closest('.rp');
          if (!b) return;
          if (pauseOnCheck || !getAcu(id)?.removingAt) {
            extend.hidden = true;
            pauseOnCheck ||= setRemoving(id, new Date().toISOString());
            if (!(await pauseOnCheck)) {
              pauseOnCheck = null;
              upd();
              return;
            }
            $('#removalTiming', box).textContent = '计时已停止。';
          }
          const i = Number(b.dataset.i);
          if (done.has(i)) done.delete(i);
          else done.add(i);
          upd();
        });
        upd();
      },
    });
    if (v === 'extend') {
      if (!(await extendSession(a))) {
        const current = getAcu(id);
        if (Acu.isActive(current)) await checkRemoval(current);
      }
      return;
    }
    if (v === 'leave' && !done.size && getAcu(id)?.removingAt && await setRemoving(id, null)) {
      removalChecks.delete(id);
      toast('已撤回拔针，恢复计时');
    }
    if (v !== 'ok') return;
    const feel = ($('#rFeel', body) || {}).value || '';
    const now = new Date().toISOString();
    let snapshot;
    const ok = await commit((db) => {
      const x = db.acu.find((q) => q.id === id);
      if (!Acu.isActive(x)) throw new Error('这条记录已结束留针');
      const { bed, startAt, durationMin, intervalMin, plannedRemoveAt, manipCancelled, manip } = x;
      snapshot = { bed, startAt, durationMin, intervalMin, plannedRemoveAt, manipCancelled, manip, completedAt: now, expiresAt: Date.now() + undoDuration };
      Object.assign(x, { status: 'done', date: x.date || Acu.todayStr(new Date(x.startAt || now)), bed: null, startAt: null, endAt: null, manip: [], feeling: feel.trim(), updatedAt: now });
      delete x.manipCancelled;
      delete x.removingAt;
      delete x.plannedRemoveAt;
    });
    if (!ok) return;
    recentRemovals.set(id, snapshot);
    setTimeout(() => {
      if (recentRemovals.get(id) !== snapshot) return;
      recentRemovals.delete(id);
      refresh();
    }, undoDuration);
    retireVoice(id);
    removalChecks.delete(id);
    shownDeadlines.delete(id);
    await reconcile();
    toast(`${nameOf(a)} 已拔针`, 'ok');
    if (S.view === 'acuedit' && S.acuDraft?.id === id) {
      S.acuDraft = null;
      S.dirty = false;
      back('/acu');
    } else refresh();
  }

  async function bedSheet(id, draftFeeling) {
    const a = getAcu(id);
    if (!Acu.isActive(a)) return;
    if (a.removingAt) return removeFlow(id);
    const st = Acu.statusOf(a, cfg());
    const savedFeeling = a.needlingFeeling || '';
    const body = document.createElement('div');
    body.innerHTML = `<div class="kv"><b>开始</b><span>${hhmm(a.startAt)}（已留 ${mins(st.elapsed)} 分）</span></div>
      <div class="kv"><b>拔针</b><span>${hhmm(new Date(st.removeAt).toISOString())} ${countdownHtml(st.removeAt)}</span></div>
      <div class="kv"><b>穴位</b><span>${esc(ptsLine(a.points)) || '—'}</span></div>
      ${a.symptoms ? `<div class="kv"><b>症状</b><span>${esc(a.symptoms)}</span></div>` : ''}
      <label class="field"><span>扎针感觉（选填，关闭时保存）</span><textarea rows="2">${esc(draftFeeling ?? savedFeeling)}</textarea></label>`;
    const v = await sheet({
      title: `${a.bed}号床 · ${nameOf(a)}`,
      body,
      buttons: [
        { text: '修改', value: 'edit' },
        { text: '拔针', value: 'remove', primary: true },
      ],
    });
    const feeling = $('textarea', body).value.trim();
    if (feeling !== savedFeeling) {
      const ok = await commit(() => {
        const current = getAcu(id);
        if (!current) throw new Error('没有找到这次扎针记录');
        current.needlingFeeling = feeling;
        current.updatedAt = new Date().toISOString();
      });
      if (!ok) return bedSheet(id, feeling);
      refresh();
      toast('已保存扎针感觉');
    }
    if (v === 'edit') go('/acu/e/' + encodeURIComponent(id));
    else if (v === 'remove') removeFlow(id);
  }

  // ============================================================
  // 全部记录
  // ============================================================
  function viewAll() {
    S.view = 'acuall';
    const q = S.acuQ || '';
    const list = acuList()
      .filter((a) => {
        if (!q) return true;
        const p = getPatient(a.patientId);
        return (p && Logic.matchPatient(p, q)) || (a.points || []).some((x) => x.includes(q)) || (a.symptoms || '').includes(q);
      })
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.startAt || '').localeCompare(a.startAt || ''));
    const byDate = new Map();
    for (const a of list) {
      if (!byDate.has(a.date)) byDate.set(a.date, []);
      byDate.get(a.date).push(a);
    }
    const body = list.length ? [...byDate].map(([d, arr]) => `<div class="count">${esc(d || '没有日期')}（${arr.length} 人）</div><div class="list">${arr.map(rowHtml).join('')}</div>`).join('') : `<div class="empty">${q ? '没有找到' : '还没有扎针记录'}</div>`;
    page({
      barHtml: bar(backBtn, `扎针记录<small>${acuList().length} 条</small>`),
      html: `<div class="search"><input id="aq" type="search" placeholder="姓名 / 拼音 / 穴位 / 症状" value="${esc(q)}" autocomplete="off" autocapitalize="off" spellcheck="false" /></div><div id="alist">${body}</div>`,
    });
    $('#aq').addEventListener('input', (e) => {
      S.acuQ = e.target.value;
      const pos = e.target.selectionStart;
      viewAll();
      const n = $('#aq');
      n.focus();
      n.setSelectionRange(pos, pos);
    });
  }

  // ============================================================
  // 记事本文字导入
  // ============================================================
  function viewImport() {
    S.view = 'acuimport';
    const st = S.acuImp || (S.acuImp = { text: '', items: null });
    page({
      barHtml: bar(backBtn, '记事本文字导入'),
      html: st.items ? importPreviewHtml(st) : `<div class="card"><h3>把记事本里的扎针记录粘贴到下面</h3>
          <p class="hint">可以一次粘贴很多条。每条以日期开头最好（如「11月8日」「2026.11.8」），没写日期的沿用上一条的日期。<br>能认出：日期、已有患者的名字、穴位（含左右双），其余的当作症状；「针后…」后面的当作针后感觉。识别后可以逐条检查修改再导入。</p>
          <textarea id="impText" rows="12" style="width:100%;min-height:240px;padding:10px;border:1px solid var(--line-2);border-radius:8px;font-size:15px" placeholder="例如：\n11月8日 张三 失眠 百会 四神聪 神门（双）三阴交 针后睡意明显\n11月9日 李四 腰痛 肾俞双侧 委中">${esc(st.text)}</textarea>
          <button class="btn primary block" data-act="acu-parse">识别</button></div>`,
    });
  }
  function importPreviewHtml(st) {
    const items = st.items;
    const nOk = items.filter((x) => x.on).length;
    return `<div class="count">识别出 ${items.length} 条，勾选的会导入。不对的地方直接改。</div>
      ${items
        .map(
          (x, i) => `<div class="card imp${x.on ? '' : ' off'}" data-i="${i}">
        <label class="impchk"><input type="checkbox" data-k="on" ${x.on ? 'checked' : ''}/> 导入这条${x.dup ? ' <span class="tag red">可能重复</span>' : ''}</label>
        <div class="two"><label class="field"><span>日期${x.noDate ? ' <em class="newp">原文没写日期</em>' : ''}</span><input type="date" data-k="date" value="${esc(x.date || '')}" /></label>
        <label class="field"><span>患者${x.patientId ? '' : ` <em class="newp">新建${esc([x.gender, x.age != null ? x.age + '岁' : ''].filter(Boolean).join(' '))}</em>`}</span><input type="text" data-k="name" value="${esc(x.name || '')}" list="impNames" /></label></div>
        <label class="field"><span>穴位（${x.points.length}）</span><input type="text" data-k="points" value="${esc(x.points.join('、'))}" /></label>
        <label class="field"><span>症状</span><input type="text" data-k="symptoms" value="${esc(x.symptoms || '')}" /></label>
        <label class="field"><span>针后感觉</span><input type="text" data-k="feeling" value="${esc(x.feeling || '')}" /></label>
        <details><summary>原文</summary><pre>${esc(x.raw)}</pre></details>
      </div>`
        )
        .join('')}
      <datalist id="impNames">${patientsActive()
        .map((p) => `<option value="${esc(p.name)}"></option>`)
        .join('')}</datalist>
      <div style="height:80px"></div>`;
  }
  function bindImport() {
    const st = S.acuImp;
    if (!st || !st.items) {
      const t = $('#impText');
      if (t) t.addEventListener('input', (e) => (st.text = e.target.value));
      return;
    }
    const sb = document.createElement('div');
    sb.className = 'savebar';
    sb.innerHTML = `<button class="gray" data-act="acu-reparse" type="button">重新粘贴</button><button data-act="acu-doimport" type="button" id="impGo">导入 ${st.items.filter((x) => x.on).length} 条</button>`;
    document.body.appendChild(sb);
    $('#view').addEventListener('input', (e) => {
      const card = e.target.closest('.imp');
      if (!card) return;
      const x = st.items[Number(card.dataset.i)];
      const k = e.target.dataset.k;
      if (k === 'on') {
        x.on = e.target.checked;
        card.classList.toggle('off', !x.on);
        $('#impGo').textContent = `导入 ${st.items.filter((y) => y.on).length} 条`;
      } else if (k === 'points') x.points = Acu.splitPoints(e.target.value);
      else if (k === 'name') {
        x.name = e.target.value.trim();
        const p = patientsActive().find((q) => q.name === x.name);
        x.patientId = p ? p.id : null;
        const em = $('.newp', card);
        if (em) em.hidden = !!x.patientId;
      } else x[k] = e.target.value.trim();
    });
  }
  function parseNow() {
    const st = S.acuImp;
    const t = ($('#impText') || {}).value || st.text;
    st.text = t;
    useCustom();
    const items = Acu.parseImport(t, { patients: patientsActive(), today: Acu.todayStr(), custom: customPoints(), groups: groups() });
    if (!items.length) return toast('没有识别出内容', 'warn');
    const have = new Set(acuList().map((a) => a.patientId + '|' + a.date + '|' + (a.points || []).map(Acu.pointBase).sort().join(',')));
    for (const x of items) {
      x.dup = !!(x.patientId && have.has(x.patientId + '|' + x.date + '|' + x.points.map(Acu.pointBase).sort().join(',')));
      x.on = !x.dup && !!(x.name || x.patientId);
    }
    st.items = items;
    viewImport();
    bindImport();
    window.scrollTo(0, 0);
  }
  async function doImport() {
    const st = S.acuImp;
    const items = st.items.filter((x) => x.on);
    const bad = items.find((x) => !(x.patientId || x.name));
    if (bad) return toast('有一条没有患者，请补上或取消勾选', 'warn');
    const nd = items.filter((x) => !x.date).length;
    if (nd && !(await confirmSheet('有记录没有日期', `有 ${nd} 条没有日期，会记成「日期不详」，以后可以再补。继续吗？`, '继续'))) return;
    const newNames = [...new Set(items.filter((x) => !x.patientId).map((x) => x.name))];
    const infoOf = (name) => items.find((x) => !x.patientId && x.name === name && (x.gender || x.age != null)) || {};
    if (newNames.length && !(await confirmSheet('会新建患者', `下面这些名字在患者列表里没有，会新建档案：\n${newNames.join('、')}`, '继续导入'))) return;
    const now = new Date().toISOString();
    const ok = await commit((db) => {
      if (!Array.isArray(db.acu)) db.acu = [];
      const made = new Map();
      for (const x of items) {
        let pid = x.patientId;
        if (!pid) {
          pid = made.get(x.name);
          if (!pid) {
            pid = Logic.uid('p');
            made.set(x.name, pid);
            const inf = infoOf(x.name);
            const by = inf.age != null ? String(+String(inf.date || Acu.todayStr()).slice(0, 4) - inf.age) : '';
            db.patients.push({ id: pid, name: x.name, gender: inf.gender || '', birth: '', birthYear: by, phone: '', allergy: '', history: '', note: '', tags: [], py: null, pyFull: null, createdAt: now, updatedAt: now });
          }
        }
        db.acu.push({ id: Acu.uid(), patientId: pid, date: x.date || null, bed: null, points: x.points.slice(), symptoms: x.symptoms || '', feeling: x.feeling || '', note: '', status: 'done', startAt: null, endAt: null, manip: [], imported: true, createdAt: now, updatedAt: now });
      }
    });
    if (!ok) return;
    toast(`已导入 ${items.length} 条`, 'ok');
    S.acuImp = null;
    $('.savebar') && $('.savebar').remove();
    history.replaceState({ d: S.depth }, '', '#/acu/all');
    render();
  }

  // ============================================================
  // 患者页里的「扎针记录」、设置页里的「针灸」
  // ============================================================
  function patientSectionHtml(pid) {
    const list = acuOf(pid);
    return `<div class="count" style="display:flex;align-items:center">扎针记录（${list.length} 次）<button class="lbtn right" data-act="acu-startp" data-id="${esc(pid)}">＋ 扎针</button></div>${list.length ? `<div class="list">${list.slice().reverse().map(rowHtml).join('')}</div>` : ''}`;
  }

  function settingsCardHtml() {
    const c = cfg();
    return `<div class="card"><h3>针灸</h3>
      <div class="kv"><b>床位</b><span class="stepper"><button type="button" class="lbtn" data-act="acu-beds" data-d="-1">－</button><b>${c.beds} 张</b><button type="button" class="lbtn" data-act="acu-beds" data-d="1">＋</button></span></div>
      <div class="kv"><b>留针</b><span class="stepper"><button type="button" class="lbtn" data-act="acu-dur" data-d="-5">－</button><b>${c.duration} 分钟</b><button type="button" class="lbtn" data-act="acu-dur" data-d="5">＋</button></span></div>
      <div class="kv"><b>行针间隔</b><span class="stepper"><button type="button" class="lbtn" data-act="acu-int" data-d="-5">－</button><b>${c.interval ? c.interval + ' 分钟' : '不提醒'}</b><button type="button" class="lbtn" data-act="acu-int" data-d="5">＋</button></span></div>
      <div class="kv"><b>闹钟</b><span id="permBox">检查中…</span></div>
      <button type="button" class="btn block" data-act="acu-library">穴位库 · 默认标红</button>
      <label class="field" style="margin-top:8px"><span>穴组（一行一个：名称：穴位、穴位…）</span><textarea id="grpText" rows="3" style="width:100%;padding:8px;border:1px solid var(--line-2);border-radius:8px;font-size:15px">${esc(groupsText())}</textarea></label>
      <button class="btn block" data-act="acu-groups">保存穴组</button>
      <label class="field" style="margin-top:8px"><span>自定义穴位（书上没有的穴位、常刺血的部位，一行一个。别名：间谷=间骨；平时刺血的：脚刺痛处（刺血））</span><textarea id="custText" rows="4" style="width:100%;padding:8px;border:1px solid var(--line-2);border-radius:8px;font-size:15px">${esc(Acu.customText(useCustom()))}</textarea></label>
      <button class="btn block" data-act="acu-custom">保存自定义穴位</button>
      ${isApp() ? `<div class="kv"><b>拔针语音播报</b><button type="button" class="lbtn" data-act="acu-voice-names">${speakNames() ? '播报姓名' : '不播报姓名'}</button></div>` : ''}
      <div class="two"><button class="btn" data-act="acu-test" data-k="manip">试听行针铃</button><button class="btn" data-act="acu-test" data-k="remove">${isApp() ? '试听拔针语音' : '试听拔针铃'}</button></div>
      <p class="hint">床位排布：右上 1、右下 2、左上 3、左下 4，加的床位继续往左排。改了留针时长只影响之后开始的人。</p>
    </div>`;
  }

  function viewPointLibrary() {
    S.view = 'acupoints';
    const custom = useCustom().map((p) => p.name);
    const saved = redPoints();
    const selected = new Set(saved);
    const used = [...usage().keys()].flatMap((p) => p.split('透'));
    const names = [...new Set([...saved, ...defaultRedPoints, ...Acu.POINTS, ...custom, ...used].map(Acu.pointBase).filter(Boolean))];
    const counts = new Map();
    for (const [point, count] of usage()) {
      for (const part of new Set(point.split('透').map(Acu.pointBase))) {
        counts.set(part, (counts.get(part) || 0) + count);
      }
    }
    const searchNames = new Map(names.map((p) => [p, counts.get(p) || 0]));
    const frequent = [...names].sort((a, b) => searchNames.get(b) - searchNames.get(a) || a.localeCompare(b, 'zh'));
    page({
      barHtml: bar(backBtn, '穴位库'),
      html: `<form id="pointLibrary">
        <label class="field"><span>搜索穴位</span><input type="search" id="libraryQuery" name="query" placeholder="名称或拼音首字母" autocomplete="off" /></label>
        <label class="point-option"><input type="checkbox" id="librarySelected" name="onlyMarked" />只看默认标红</label>
        <div class="list point-library" id="pointChoices"></div>
      </form>`,
      savebar: '<button type="submit" form="pointLibrary">保存默认标红</button>',
    });
    const form = $('#pointLibrary');
    const query = $('#libraryQuery');
    const markedOnly = $('#librarySelected');
    const choices = $('#pointChoices');
    const draw = () => {
      const q = query.value.trim();
      const matches = q ? Acu.searchPoints(q, searchNames, names.length) : frequent;
      choices.innerHTML = matches.filter((p) => !markedOnly.checked || selected.has(p))
        .map((p) => `<label class="point-option"><input type="checkbox" name="point" value="${esc(p)}" ${selected.has(p) ? 'checked' : ''} /><span>${esc(p)}</span></label>`).join('')
        || '<p class="empty">没有找到穴位</p>';
    };
    draw();
    query.addEventListener('input', draw);
    query.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) e.preventDefault();
    });
    markedOnly.addEventListener('change', draw);
    choices.addEventListener('change', (e) => {
      const { checked, value } = e.target;
      if (checked) selected.add(value);
      else selected.delete(value);
      if (markedOnly.checked) {
        draw();
        markedOnly.focus();
      }
    });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const submit = e.submitter || $('.savebar button');
      submit.disabled = true;
      const ok = await commit((db) => {
        const current = redPoints();
        for (const point of saved) if (!selected.has(point)) current.delete(point);
        for (const point of selected) if (!saved.has(point)) current.add(point);
        db.settings = db.settings || {};
        db.settings.acu = { ...db.settings.acu, redPoints: [...current] };
      });
      if (!ok) {
        submit.disabled = false;
        return;
      }
      toast('已保存默认标红');
      back('/set');
    });
  }
  function groupsText() {
    const g = groups();
    return Object.keys(g)
      .map((k) => `${k}：${g[k].join('、')}`)
      .join('\n');
  }
  async function saveGroups() {
    const t = ($('#grpText') || {}).value || '';
    const out = {};
    for (const line of t.split('\n')) {
      const m = /^\s*([^：:]+?)\s*[：:]\s*(.+)$/.exec(line);
      if (!m) continue;
      const pts = Acu.splitPoints(m[2]);
      if (pts.length) out[m[1]] = pts;
    }
    // 默认的穴组被删掉了：记成空，表示不要
    for (const k of Object.keys(Acu.DEFAULT_GROUPS)) if (!out[k]) out[k] = [];
    const ok = await commit((db) => {
      db.settings = db.settings || {};
      db.settings.acu = Object.assign({}, db.settings.acu, { groups: out });
    });
    if (ok) toast('穴组已保存');
  }

  // 存好自定义穴位，并把所有记录里的别名 / 写错的名字换成正式名称。返回改了几条记录（失败 -1）
  // 拼音首字母在电脑上补（手机上没有拼音库），补好后同步回来
  async function saveCustom(list) {
    let n = 0;
    const ok = await commit((db) => {
      db.settings = db.settings || {};
      db.settings.acu = Object.assign({}, db.settings.acu, { custom: list });
      Acu.setCustom(db.settings, db.acu);
      const now = new Date().toISOString();
      for (const a of db.acu || []) {
        if (a.deletedAt || !Array.isArray(a.points)) continue;
        const pts = a.points.map(Acu.canonPoint);
        if (pts.join('|') !== a.points.join('|')) {
          a.points = pts;
          a.updatedAt = now;
          n++;
        }
      }
    });
    useCustom();
    return ok ? n : -1;
  }
  async function saveCustomText() {
    const cur = useCustom();
    const n = await saveCustom(Acu.parseCustomText(($('#custText') || {}).value || '', cur));
    if (n < 0) return;
    toast(n ? `已保存，${n} 条记录里的别名改成了正式名称` : '自定义穴位已保存');
    const t = $('#custText');
    if (t) t.value = Acu.customText(useCustom());
  }

  async function fillPerm() {
    const box = $('#permBox');
    if (!box) return;
    const p = await permState();
    if (!p.app) {
      box.innerHTML = `网页版（锁屏后可能不响）<br><a href="https://mikaelsteven.github.io/yian-mobile/yian.apk" target="_blank" rel="noopener">下载安卓 App</a>`;
      return;
    }
    const ok = p.notify === 'granted' && p.exact === 'granted';
    box.innerHTML = ok ? '<span style="color:var(--green)">已允许，锁屏也会响</span>' : `<span style="color:var(--red)">${p.notify !== 'granted' ? '没有通知权限' : '没有允许「闹钟和提醒」'}</span> <button type="button" class="lbtn" data-act="acu-perm">去允许</button>`;
  }
  async function changeSetting(key, delta) {
    const c = cfg();
    let v = c[key] + delta;
    if (key === 'beds') {
      v = Math.max(1, Math.min(12, v));
      if (v < c.beds && onBed(c.beds)) return toast(`${c.beds}号床有人在留针，先拔针再减少床位`, 'warn');
    } else if (key === 'duration') v = Math.max(10, Math.min(180, v));
    else v = Math.max(0, Math.min(60, v));
    await commit((db) => {
      db.settings = db.settings || {};
      db.settings.acu = Object.assign({}, db.settings.acu, { [key]: v });
    });
    render({ keep: true });
  }

  // ============================================================
  // 路由、事件
  // ============================================================
  function route(r) {
    if (r.name !== 'acu') return false;
    if (r.a === 'new') viewForm(null, r.b);
    else if (r.a === 'e' && getAcu(r.b)) viewForm(r.b);
    else if (r.a === 'all') viewAll();
    else if (r.a === 'library') viewPointLibrary();
    else if (r.a === 'import') {
      viewImport();
      bindImport();
    } else viewHome();
    if (S.view === 'settings') fillPerm();
    return true;
  }

  const acts = {
    'tab-acu': () => {
      try {
        localStorage.setItem('yian.tab', 'acu');
      } catch (e) {
        /* 忽略 */
      }
      history.replaceState({ d: 0 }, '', '#/acu');
      S.depth = 0;
      render();
    },
    'acu-start': (el) => {
      S.acuDraft = null;
      go('/acu/new/' + el.dataset.bed);
    },
    'acu-startp': (el) => {
      S.acuDraft = null;
      go('/acu/new/p:' + encodeURIComponent(el.dataset.id));
    },
    'acu-quick-duration': (el) => quickDuration(el.dataset.id),
    'acu-library': () => go('/acu/library'),
    'acu-discard-draft': async () => {
      const d = S.acuDraft;
      if (!d?._draftKey || !(await confirmSheet('丢弃扎针草稿', '这份草稿里填写的内容会被清除。', '丢弃', true)) || S.acuDraft !== d) return;
      writeDraft(d, null);
      S.acuDraft = null;
      viewForm(null, d._draftKey);
    },
    'acu-bed': (el, e) => {
      if (e && e.target.closest('.mini')) return;
      bedSheet(el.dataset.id);
    },
    'acu-copy': async () => {
      const draft = S.acuDraft;
      if (!draft) return;
      const pending = $('#ptIn')?.value;
      const points = draft.points.map(Acu.canonPoint);
      for (const point of Acu.expandGroups(Acu.splitPoints(pending), groups())) Acu.addPoint(points, Acu.canonPoint(point));
      if (!points.length) return toast('还没有穴位可复制', 'warn');
      const name = getPatient(draft.patientId)?.name || draft.newName;
      if (!name) return toast('请先选患者', 'warn');
      const date = copySource(draft, pending)?.date;
      const [, month, day] = /^(?:\d{4})-(\d{2})-(\d{2})$/.exec(date || '') || [];
      const shortDate = month && day ? `${Number(month)}.${Number(day)}` : '';
      const text = `${name}${shortDate}：${points.join('，')}`;
      try {
        await navigator.clipboard.writeText(text);
        toast('穴位已复制');
      } catch (e) {
        await sheet({ title: '长按复制穴位', body: `<textarea aria-label="穴位" readonly rows="3">${esc(text)}</textarea>`, buttons: [{ text: '关闭', value: null }] });
      }
    },
    'acu-toggle-manip': (el) => toggleManip(el.dataset.id),
    'acu-undo-removal': (el) => undoRemoval(el.dataset.id),
    'acu-voice-names': async () => {
      const enabled = !speakNames();
      const ok = await commit((db) => {
        db.settings.acu = { ...db.settings.acu, speakNames: enabled };
      });
      if (!ok) return;
      render({ keep: true });
      await reconcile();
    },
    'acu-remove': (el) => removeFlow(el.dataset.id),
    'acu-open': (el) => go('/acu/e/' + encodeURIComponent(el.dataset.id)),
    'acu-all': () => go('/acu/all'),
    'acu-import': () => {
      S.acuImp = null;
      go('/acu/import');
    },
    'acu-parse': () => parseNow(),
    'acu-reparse': () => {
      S.acuImp.items = null;
      $('.savebar') && $('.savebar').remove();
      viewImport();
      bindImport();
    },
    'acu-doimport': () => doImport(),
    'acu-pick': (el) => {
      S.acuDraft.patientId = el.dataset.id;
      readForm(S.acuDraft);
      viewForm(null, S.acuDraft.bed);
    },
    'acu-newp': async () => {
      const d = S.acuDraft;
      const name = (d.q || '').trim();
      const g = await sheet({ title: `新患者「${name}」`, body: '<p>性别（之后可以在档案里补全其他信息）</p>', buttons: [{ text: '男', value: '男' }, { text: '女', value: '女' }, { text: '先不填', value: '' }] });
      if (g === null || S.acuDraft !== d) return;
      d.newName = name;
      d.newGender = g;
      readForm(d);
      viewForm(null, d.bed);
    },
    'acu-repick': () => {
      const d = S.acuDraft;
      readForm(d);
      d.patientId = null;
      delete d.pointCopySource;
      d.newName = '';
      d.q = '';
      viewForm(null, d.bed);
      const pq = $('#pq');
      if (pq) pq.focus();
    },
    'acu-last': () => {
      const d = S.acuDraft;
      const last = lastPointRecord(d);
      if (!last) return;
      readForm(d);
      d.points = [];
      for (const p of last.points) Acu.addPoint(d.points, Acu.canonPoint(p));
      d.pointCopySource = { kind: 'last', patientId: d.patientId, date: last.date };
      d.pointMarks = savedMarks({ points: d.points, pointMarks: last.pointMarks });
      if (!d.symptoms && last.symptoms) d.symptoms = last.symptoms;
      if (d.id) S.dirty = true;
      viewForm(d.id, d.bed);
    },
    'acu-pt': () => {},
    'acu-go': () => startSession(),
    'acu-save': async () => {
      if (await saveForm()) {
        S.acuDraft = null;
        back('/acu');
      }
    },
    'acu-del': async () => {
      const d = S.acuDraft;
      if (!(await confirmSheet('删除这条扎针记录', Acu.isActive(getAcu(d.id)) ? '这个人还在留针，删除后闹钟也会取消。确定删除吗？' : '确定删除吗？', '删除', true))) return;
      const now = new Date().toISOString();
      const ok = await commit((db) => {
        const x = db.acu.find((q) => q.id === d.id);
        if (x) Object.assign(x, { deletedAt: now, updatedAt: now });
      });
      if (!ok) return;
      S.acuDraft = null;
      S.dirty = false;
      await reconcile();
      back('/acu');
    },
    'acu-bed-count': async () => {
      const v = await sheet({ title: `床位 · ${cfg().beds} 张`, buttons: [{ text: '减少一张', value: -1 }, { text: '增加一张', value: 1, primary: true }] });
      if (v) await changeSetting('beds', v);
    },
    'acu-beds': (el) => changeSetting('beds', Number(el.dataset.d)),
    'acu-dur': (el) => changeSetting('duration', Number(el.dataset.d)),
    'acu-int': (el) => changeSetting('interval', Number(el.dataset.d)),
    'acu-test': async (el) => {
      const p = await askPerms();
      await reconcile();
      await testAlarm(el.dataset.k, p);
      fillPerm();
    },
    'acu-groups': () => saveGroups(),
    'acu-custom': () => saveCustomText(),
    'acu-perm': async () => {
      await askPerms();
      await reconcile();
      fillPerm();
    },
  };

  // 点通知打开 App 时：直接到针灸页
  if (isApp()) {
    try {
      Native.LN.addListener('localNotificationActionPerformed', ({ notification } = {}) => {
        if (notification?.extra?.kind === 'remove') notificationBed = notification.extra.acu;
        history.replaceState({ d: 0 }, '', '#/acu');
        S.depth = 0;
        render();
      });
    } catch (e) {
      /* 忽略 */
    }
  }

  return {
    route,
    acts,
    refresh,
    reconcile,
    persistNewDraft,
    clearDrafts,
    fillPerm,
    patientSectionHtml,
    settingsCardHtml,
    isForm: (v) => v === 'acuedit',
    saveForm,
    activeCount: () => activeList().length,
    isApp,
    _t: { wanted, permState },
  };
};
