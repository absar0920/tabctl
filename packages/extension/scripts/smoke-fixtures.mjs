/**
 * HTTP fixtures for the real-browser smoke test (`scripts/smoke.mjs`): a form/app page exercising the
 * mapper (shadow DOM, same-origin iframe, hidden content), a long page for full-page screenshots, a big
 * page for mapper performance, and a few resources for network/download checks.
 */

const APP = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Fixture App</title>
<style>
  body { font: 16px sans-serif; margin: 8px; }
  #wrap { position: relative; width: 220px; height: 40px; }
  #veil { position: absolute; inset: 0; background: rgba(0,0,0,.2); }
  #droptarget, #dragsrc { width: 120px; height: 40px; border: 1px solid #888; margin: 4px; }
</style></head>
<body>
<h1>Fixture App</h1>
<nav><a href="/a">Home link</a></nav>
<main>
  <p id="intro">Welcome to the <b>fixture</b>. Price $12.50</p>
  <form id="login" action="/submit" method="post">
    <label for="email">Email</label> <input id="email" name="email" type="email" required placeholder="you@example.com">
    <label>Password <input id="pw" name="pw" type="password"></label>
    <select id="color" name="color"><option value="r">Red</option><option value="g">Green</option></select>
    <label><input id="agree" type="checkbox" name="agree"> I agree</label>
    <textarea id="bio" name="bio"></textarea>
    <button id="submit" type="submit">Sign in</button>
  </form>
  <button id="counter" onclick="this.textContent = 'Clicked ' + (++window.clicks)">Click me</button>
  <div id="custom" role="button" tabindex="0" onclick="window.customClicked = true">Custom widget</div>
  <ul><li>One</li><li>Two <a href="/b">link two</a></li></ul>
  <table><tr><th>Name</th><th>Qty</th></tr><tr><td>Apple</td><td>3</td></tr></table>
  <pre><code class="language-js">const x = 1;</code></pre>
  <div id="host"></div>
  <iframe id="frame" src="/frame" title="Inner frame" style="height: 60px"></iframe>
  <div id="hidden" style="display:none"><button>Hidden button</button></div>
  <div id="later"></div>
  <div id="dragsrc" draggable="true">Drag me</div>
  <div id="droptarget">Drop here</div>
  <input type="file" id="file" multiple>
  <div id="wrap"><button id="covered">Covered</button><div id="veil"></div></div>
</main>
<script>
  window.clicks = 0;
  window.keys = [];
  const host = document.getElementById('host');
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '<button id="shadow-btn">Shadow Button</button>';
  shadow.querySelector('button').addEventListener('click', () => { window.shadowClicked = true; });
  document.getElementById('email').addEventListener('input', (e) => { window.lastInput = e.target.value; });
  document.getElementById('login').addEventListener('submit', (e) => { e.preventDefault(); window.submitted = true; });
  document.addEventListener('keydown', (e) => window.keys.push(e.key));
  document.getElementById('dragsrc').addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', 'payload'));
  const target = document.getElementById('droptarget');
  target.addEventListener('dragover', (e) => e.preventDefault());
  target.addEventListener('drop', (e) => { e.preventDefault(); target.textContent = 'Dropped ' + e.dataTransfer.getData('text/plain'); });
  document.getElementById('custom').addEventListener('mouseenter', () => { window.hovered = true; });
  setTimeout(() => { document.getElementById('later').innerHTML = '<span id="late">Loaded later</span>'; }, 400);
  console.log('fixture ready', { a: 1 });
</script>
</body></html>`;

const FRAME = `<!doctype html><title>Frame</title>
<button id="frame-btn" onclick="parent.frameClicked = true">Frame Button</button>`;

const LONG = `<!doctype html><title>Long</title><body style="margin:0">
<div style="height: 3000px; background: linear-gradient(red, blue)">tall</div></body>`;

function bigPage(rows) {
  const parts = [];
  for (let i = 0; i < rows; i++) {
    parts.push(
      `<div class="row"><span>Row ${i}</span><a href="/item/${i}">Item ${i}</a><button>Buy ${i}</button><input value="${i}"></div>`,
    );
  }
  return `<!doctype html><title>Big</title><body>${parts.join('')}</body>`;
}

const html = (body) => ({ type: 'text/html; charset=utf-8', body });

export const FIXTURES = {
  '/app': html(APP),
  '/frame': html(FRAME),
  '/long': html(LONG),
  // 1 250 rows × 4 interactive elements ≈ 6 250 nodes (SPEC: map a 5 000-node page < 150 ms).
  '/big': html(bigPage(1250)),
  '/data.json': { type: 'application/json', body: '{"ok":true}' },
  '/blocked.js': { type: 'text/javascript', body: 'window.blockedLoaded = true;' },
  '/download.txt': {
    type: 'text/plain',
    body: 'downloaded by tabctl smoke\n',
    headers: { 'content-disposition': 'attachment; filename="tabctl-smoke.txt"' },
  },
};
