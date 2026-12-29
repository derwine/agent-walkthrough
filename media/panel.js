const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const PHASES = ['Understand', 'Plan', 'Implement', 'Verify', 'Review'];

document.addEventListener('click', (e) => {
  const button = e.target.closest('[data-do]');
  if (!button) return;
  const action = button.dataset.do;
  const text = action === 'start' ? $('ticket').value : $('say').value;
  if ((action === 'ask' || action === 'redirect') && !text.trim()) return $('say').focus();
  vscode.postMessage({ do: action, text, step: Number(button.dataset.step) });
  if (action === 'ask' || action === 'redirect' || action === 'reject') $('say').value = '';
});
$('say').addEventListener('keydown', (e) => {
  if (e.key === 'Escape') vscode.postMessage({ do: 'resume' });
});

function item(tag, text) {
  const el = document.createElement(tag);
  el.textContent = text; // never innerHTML: this text comes from the model and the ticket
  return el;
}

window.addEventListener('message', ({ data: s }) => {
  const active = s && s.state !== 'idle' && s.state !== 'done';
  $('start').hidden = !!active;
  $('controls').hidden = $('talk').hidden = !active;
  $('planbox').hidden = !s || !s.plan.length;
  $('stepbox').hidden = !s || !s.steps.length;
  $('approval').hidden = !s || s.state !== 'awaiting-approval';
  $('phases').replaceChildren(...PHASES.map((p) => {
    const el = item('span', p);
    if (s && s.phase === p) el.className = 'on';
    return el;
  }));
  $('message').textContent = s ? s.message : 'Give me a ticket and I will walk you through the change.';
  if (!s) return;
  $('toggle').textContent = ['paused', 'interrupted', 'answered'].includes(s.state) ? 'Resume' : 'Pause';
  $('speed').textContent = s.speed + 'x';
  $('summary').textContent = s.summary;
  $('plan').replaceChildren(...s.plan.map((p) => item('li', p)));
  $('steps').replaceChildren(...s.steps.map((step) => {
    const li = item('li', '');
    const link = item('button', `${step.id}. ${step.what}`);
    link.dataset.do = 'reveal';
    link.dataset.step = step.id;
    link.className = 'link ' + step.status;
    li.append(link, item('small', `${step.file} · ${step.why}`));
    return li;
  }));
  if (s.state === 'interrupted') $('say').focus();
});
vscode.postMessage({ do: 'ready' });
