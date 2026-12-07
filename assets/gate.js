'use strict';
// 全站口令。改 PASSWORD 这一行即可。网站源码是公开的，这个口令只挡住直接打开网页的人。
(() => {
  const PASSWORD = 'xiaobai';
  const KEY = 'site-unlocked';
  if (sessionStorage.getItem(KEY) === '1') return;

  document.documentElement.classList.add('locked');
  const gate = document.createElement('form');
  gate.className = 'site-gate';
  gate.innerHTML = `
    <div class="box">
      <h1>商业变现</h1>
      <p>输入口令后进入。</p>
      <input type="password" autocomplete="current-password" placeholder="口令" required />
      <button type="submit">进入</button>
      <p class="err" hidden>口令不对</p>
    </div>`;
  document.body.appendChild(gate);
  const input = gate.querySelector('input');
  const err = gate.querySelector('.err');
  input.focus();
  gate.addEventListener('submit', (e) => {
    e.preventDefault();
    if (input.value !== PASSWORD) {
      err.hidden = false;
      input.select();
      return;
    }
    sessionStorage.setItem(KEY, '1');
    document.documentElement.classList.remove('locked');
    gate.remove();
  });
})();
