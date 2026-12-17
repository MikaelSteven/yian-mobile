// 电脑和手机共用一组处方切换规则，当前方序只存在于编辑器，随草稿切换。
'use strict';
window.createRxTabs = function ({ mobile, draft, read, write, dirty, confirm, dialog, copyAll, toast }) {
  const selected = new WeakMap();
  const index = (d) => selected.get(d) || 0;
  const current = (d) => index(d) ? d.extraRx[index(d) - 1] : d.rx;
  const filled = (r) => !!r.herbs?.length;
  const field = (key) => document.querySelector(`[data-rx="${key}"]`);
  const tabTitle = (rx, i) => [`方${i + 1}`, rx.name || rx.usage?.slice(0, 12)].filter(Boolean).join(' · ');

  function button(text, click, active = false, danger = false) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.className = mobile ? 'lbtn' + (active ? ' on' : danger ? ' red' : '')
      : active ? 'btn sm primary' : danger ? 'btn sm danger-text' : 'link-btn';
    b.onclick = click;
    return b;
  }

  function show(i) {
    const d = draft();
    selected.set(d, i);
    const rx = current(d);
    for (const key of ['name', 'doses', 'usage']) field(key).value = rx[key] ?? '';
    write(rx.herbs || []);
    render();
  }

  function replaceAll(list) {
    const d = draft();
    Logic.setPrescriptions(d, list);
    show(0);
    dirty();
  }

  // 不保存仅由误点“另开”产生的空白页。保留有名字或说明的未完成处方。
  function trimBlank(d) {
    if (!d.extraRx?.length) return;
    const list = Logic.prescriptions(d);
    const keep = list.filter((r, i) => !i || filled(r) || r.name || r.usage || r.doses);
    if (keep.length === list.length) return;
    const active = keep.indexOf(current(d));
    Logic.setPrescriptions(d, keep);
    show(Math.max(0, active));
  }

  function render() {
    const bar = document.getElementById('rxTabs');
    if (!bar) return;
    const d = draft();
    const list = Logic.prescriptions(d);
    const multi = list.length > 1;
    bar.replaceChildren();
    const inline = document.getElementById('rxAddHere');
    if (inline) {
      inline.replaceChildren();
      inline.hidden = multi;
      bar.style.display = multi ? '' : 'none';
    }
    if (multi) field('usage').placeholder = '如：外洗，或感冒好后再服';
    else field('usage').removeAttribute('placeholder');
    if (multi) list.forEach((rx, i) => {
      const b = button(tabTitle(rx, i), () => {
        if (index(d) === i || read() === false) return;
        show(i);
      }, i === index(d));
      b.dataset.rxTab = i;
      b.setAttribute('aria-pressed', String(i === index(d)));
      b.title = Logic.rxLabel(rx, i);
      b.style.overflowWrap = 'anywhere';
      bar.append(b);
    });
    const add = button('＋ 另开一方', () => {
      if (read() === false) return;
      const old = current(d);
      if (!filled(old) && !old.name) return toast('请先填写当前方的药味或方名', 'warn');
      const next = Logic.prescriptions(d);
      next.push({ name: '', herbs: [], doses: '', usage: '' });
      Logic.setPrescriptions(d, next);
      show(next.length - 1);
      dirty();
      field('name').focus();
    });
    add.id = 'addRx';
    (inline && !multi ? inline : bar).append(add);
    if (!multi) return;
    const copy = button('复制全部方药', () => {
      if (read() === false) return;
      copyAll(Logic.prescriptions(d));
    });
    copy.id = 'copyAllRx';
    const remove = button('删除本方', async () => {
      if (read() === false) return;
      const n = index(d);
      if (!await confirm('删除本方', `只删除“${Logic.rxLabel(current(d), n)}”？其他处方和本次病历会保留。`, '删除本方', true)) return;
      if (draft() !== d || index(d) !== n) return;
      const next = Logic.prescriptions(d);
      next.splice(n, 1);
      Logic.setPrescriptions(d, next);
      show(Math.min(n, next.length - 1));
      dirty();
    }, false, true);
    remove.id = 'removeRx';
    bar.append(copy, remove);
  }

  function choose(v) {
    const list = Logic.prescriptions(v);
    if (list.length === 1) return list[0];
    const body = document.createElement('div');
    return dialog({
      title: `选择带入的处方 · ${v.date || ''}`, body,
      buttons: [{ text: '取消', value: null }],
      onOpen: (_, close) => list.forEach((rx, i) => {
        if (!filled(rx)) return;
        const b = button(Logic.rxLabel(rx, i) + '　' + Logic.rxLine(rx), () => close(rx));
        b.dataset.rxSource = i;
        b.style.cssText = 'display:block;width:100%;text-align:left;white-space:normal;overflow-wrap:anywhere;margin:8px 0';
        body.append(b);
      }),
    });
  }
  return { index, current, render, replaceAll, trimBlank, choose };
};
