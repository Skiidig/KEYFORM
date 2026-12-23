// Adapted from the KF-004A-R2 promoted smoke test. Runs against the actual dist server.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../../', import.meta.url));
const url = new URL(process.env.BASE_URL ?? 'http://127.0.0.1:4185/');
const exe = process.env.EDGE_PATH ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const out = resolve(root, process.env.P0_EVIDENCE_DIR ?? '.tmp/p0-evidence');
const scratch = join(root, '.tmp');
await mkdir(scratch, { recursive: true });
await mkdir(out, { recursive: true });
const profile = await mkdtemp(join(scratch, 'edge-p0-'));
const edge = spawn(exe, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, '--window-size=1440,900', 'about:blank',
], { stdio: 'ignore', windowsHide: true });
let launchError;
edge.on('error', (error) => { launchError = error; });

async function waitFor(read, label) {
  for (let tries = 0; tries < 100; tries++) {
    if (launchError) throw launchError;
    const value = await read();
    if (value) return value;
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + label);
}

let ws;
try {
  const debugPort = await waitFor(async () => {
    if (edge.exitCode !== null) throw new Error('Edge exited with code ' + edge.exitCode);
    try {
      return (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0].trim();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }, 'Edge DevToolsActivePort');
  const cdp = 'http://127.0.0.1:' + debugPort;
  const targets = await (await fetch(cdp + '/json/list')).json();
  const target = targets.find(({type}) => type === 'page');
  assert.ok(target?.webSocketDebuggerUrl);
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((ready, fail) => {
    ws.addEventListener('open', ready, { once: true });
    ws.addEventListener('error', fail, { once: true });
  });
  let id = 0;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener('message', ({data}) => {
    const message = JSON.parse(String(data));
    const command = pending.get(message.id);
    if (command) {
      pending.delete(message.id);
      if (message.error) command.reject(new Error(JSON.stringify(message.error)));
      else command.resolve(message.result);
    }
    for (const listener of listeners.get(message.method) ?? []) listener(message.params);
  });
  ws.addEventListener('close', () => {
    for (const {reject} of pending.values()) reject(new Error('DevTools connection closed'));
    pending.clear();
  });
  const on = (method, listener) => listeners.set(method, [...(listeners.get(method) ?? []), listener]);
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (fn, ...args) => {
    const expression = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')';
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const screenshot = async (name) => {
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(out, name + '.png'), Buffer.from(shot.data, 'base64'));
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  const consoleErrors = [];
  const networkErrors = [];
  const requests = new Map();
  let faultPhase = false;
  const faultErrors = [];
  const recordFailure = (message) => (faultPhase ? faultErrors : consoleErrors).push(message);
  on('Runtime.consoleAPICalled', ({type, args}) => {
    if (type === 'error') recordFailure(args.map((arg) => arg.value ?? arg.description).join(' '));
  });
  on('Runtime.exceptionThrown', ({exceptionDetails}) => recordFailure(exceptionDetails.exception?.description ?? exceptionDetails.text));
  on('Network.requestWillBeSent', ({requestId, request, type, loaderId}) => {
    if (request.url.startsWith('http')) requests.set(requestId, { url: request.url, type, loaderId });
  });
  on('Network.responseReceived', ({requestId, response}) => {
    const row = requests.get(requestId);
    if (!row) return;
    Object.assign(row, { status: response.status, mimeType: response.mimeType });
    if (response.status >= 400) recordFailure(row.url + ' HTTP ' + response.status);
  });
  on('Network.loadingFinished', ({requestId, encodedDataLength}) => {
    const row = requests.get(requestId);
    if (row) row.transferBytes = encodedDataLength;
  });
  on('Network.loadingFailed', ({requestId, canceled, errorText}) => {
    const row = requests.get(requestId);
    if (row) row.canceled = Boolean(canceled);
    if (row && !canceled) recordFailure(row.url + ' ' + errorText);
  });

  let fetchAction = '';
  const pausedFetch = [];
  on('Fetch.requestPaused', ({requestId}) => {
    if (fetchAction === 'fail') {
      void send('Fetch.fulfillRequest', {
        requestId,
        responseCode: 404,
        responseHeaders: [{ name: 'Content-Type', value: 'text/plain' }],
        body: Buffer.from('Not found').toString('base64'),
      });
    } else if (fetchAction === 'hold') {
      pausedFetch.push(requestId);
    } else {
      void send('Fetch.continueRequest', { requestId });
    }
  });
  const enableFetch = async (urlPattern, action) => {
    fetchAction = action;
    await send('Fetch.enable', { patterns: [{ urlPattern }] });
  };
  const disableFetch = async () => {
    await send('Fetch.disable');
    fetchAction = '';
  };

  const navigate = async () => {
    const result = await send('Page.navigate', { url: url.href });
    assert.ok(!result.errorText, result.errorText);
    await waitFor(() => evaluate(async () => {
      const img = document.querySelector('.kf-hero__img');
      if (!img?.complete || !img.naturalWidth || document.readyState !== 'complete') return false;
      await document.fonts.ready;
      return true;
    }), 'static visitor page');
    await delay(300);
    return result.loaderId;
  };
  const geometry = () => {
    const img = document.querySelector('.kf-hero__img');
    const cta = document.querySelector('.kf-hero__actions .kf-btn');
    const secondary = document.querySelector('.kf-hero__actions .kf-btn--secondary');
    const touch = (element) => {
      const bounds = element.getBoundingClientRect();
      return bounds.height >= 44 && bounds.width >= 44;
    };
    const rail = document.querySelector('.kf-hero__datum dd');
    return {
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      heroRatio: img.clientWidth / img.clientHeight,
      heroObjectFit: getComputedStyle(img).objectFit,
      railBelowImage: document.querySelector('.kf-hero__rail').getBoundingClientRect().top >= img.getBoundingClientRect().bottom - 1,
      heroSpecCount: document.querySelectorAll('.kf-hero__datum').length,
      ctaTouchTargetsOk: touch(cta) && touch(secondary),
      heroRailValueText: rail.textContent.trim(),
      heroRailValueFont: getComputedStyle(rail).fontFamily.split(',')[0].replace(/['"]/g, ''),
      heroRailFinish: document.querySelector('.kf-hero__rail-finish').textContent.trim(),
      hero: new URL(img.currentSrc).pathname,
      sections: Array.from(document.querySelectorAll('main > section'), (el) => el.id),
      mainTabIndex: document.querySelector('main').getAttribute('tabindex'),
      footerInsideMain: Boolean(document.querySelector('main footer')),
      footerFollowsMain: document.querySelector('main').nextElementSibling === document.getElementById('closing'),
      footerGap: Math.round(document.getElementById('closing').getBoundingClientRect().top - document.querySelector('main').getBoundingClientRect().bottom),
      footerVisible: document.getElementById('closing').getBoundingClientRect().height > 0,
      lazyImages: document.querySelectorAll('img[loading="lazy"]').length,
      canvases: document.querySelectorAll('canvas').length,
    };
  };
  const defaultCode = 'KF01-FOR-CHR-MTC-L45-ALU';
  const dimensions = [
    ['desktop-1440', 1440, 900, 1, false], ['desktop-1024', 1024, 768, 1, false], ['tablet-768', 768, 1024, 2, true],
    ['mobile-440', 440, 956, 2, true], ['mobile-390', 390, 844, 2, true],
    ['mobile-320', 320, 568, 2, true],
    ['ultrawide-3440', 3440, 1440, 1, false], ['mobile-375', 375, 667, 2, true],
  ];
  const device = ([, width, height, deviceScaleFactor, mobile]) =>
    send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile });
  const viewports = {};
  for (const spec of dimensions) {
    const [name, width] = spec;
    await device(spec);
    requests.clear();
    const loaderId = await navigate();
    const layout = await evaluate(geometry);
    const expected = width < 768 ? 'OR14-mobile-hero' : 'OR13-desktop-hero';
    const unexpectedHero = width < 768 ? 'OR13-desktop-hero' : 'OR14-mobile-hero';
    assert.equal(layout.overflowX, 0, name);
    assert.ok(layout.ctaTouchTargetsOk, name);
    assert.ok(layout.railBelowImage, name);
    assert.equal(layout.heroSpecCount, 4, name);
    if (width < 768) assert.ok(Math.abs(layout.heroRatio - 1) < 0.02, name);
    else assert.equal(layout.heroObjectFit, 'cover', name);
    assert.ok(layout.hero.includes(expected) && layout.hero.endsWith('.avif'), layout.hero);
    assert.deepEqual(layout.sections, ['hero', 'engineering', 'anatomy', 'switch-lab', 'materials', 'build-studio']);
    assert.equal(layout.mainTabIndex, '-1', name);
    assert.equal(layout.footerInsideMain, false, name);
    assert.ok(layout.footerFollowsMain, name);
    assert.ok(Math.abs(layout.footerGap) <= 1, name + ' closing footer flow gap');
    assert.ok(layout.footerVisible, name);
    assert.equal(layout.canvases, 0);
    assert.ok(layout.lazyImages > 0);
    const network = [...requests.values()].filter((row) => row.loaderId === loaderId);
    assert.ok(network.every(({url, mimeType}) => !/\/assets\/kf01\/|\.glb(?:$|\?)|meshopt|three(?:[.-]|\b)|\/audio\/|audio-engine|legend-\d/i.test(url) && !mimeType?.startsWith('audio/')));
    assert.ok(!network.some(({url}) => /A01-desktop-hero|H02-mobile-hero|OR01-provisional-desktop-hero/.test(url)), 'Unexpected legacy hero preload');
    assert.ok(!network.some(({url}) => url.includes(unexpectedHero)), `Unexpected cross-viewport hero requested on ${name}`);
    assert.ok(!network.some(({url}) => url.includes('A02-mobile-hero')), 'Obsolete A02 mobile hero requested');
    const heroes = network.filter(({url}) => url.includes(expected));
    assert.equal(heroes.length, 1, JSON.stringify({ name, heroes }));
    const scripts = network.filter(({type}) => type === 'Script');
    let initialGzip9 = 0;
    for (const {url: script} of scripts) {
      const bytes = await readFile(resolve(root, 'dist', '.' + new URL(script).pathname));
      initialGzip9 += gzipSync(bytes, { level: 9 }).length;
    }
    assert.ok(initialGzip9 <= 90_000, `Aggregate initial JavaScript: ${initialGzip9} B gzip-9`);
    assert.equal(scripts.length, 1, 'Expected only the entry script: ' + scripts.map(({url}) => url).join(', '));
    assert.ok(/\/assets\/index-/.test(scripts[0]?.url ?? ''), 'Missing entry script');
    assert.ok(!network.some(({url}) => url.includes('DesignSystemPreview')), 'Expected lazy preview chunk');
    const images = network.filter(({type}) => type === 'Image');
    const heroTransfer = images.find(({url}) => new URL(url).pathname === layout.hero)?.transferBytes;
    assert.ok(heroTransfer > 0, name);
    const imageTransfer = images.reduce((total, row) => total + (row.transferBytes ?? 0), 0);
    viewports[name] = { ...layout, heroTransfer, imageTransfer, initialGzip9, network };
    if (width === 1440 || width === 390) await screenshot(name);
  }

  const fallback = await evaluate(async () => {
    const img = document.querySelector('.kf-hero__img');
    for (const source of img.parentElement.querySelectorAll('source[type="image/avif"]')) source.remove();
    await img.decode();
    return new URL(img.currentSrc).pathname;
  });
  assert.match(fallback, /OR14-mobile-hero-.+\.webp$/);

  await device(dimensions[0]);
  await navigate();
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await evaluate(() => document.activeElement.getAttribute('href')), '#main-content');
  assert.equal(await evaluate(() => document.activeElement.matches(':focus-visible')), true);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  assert.equal(await evaluate(() => location.hash), '#main-content');

  const origin = url.origin;
  // The static preview assertions exercise the reduced-motion fallback at an eligible stage.
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await send('Browser.grantPermissions', { origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  const interactive = await evaluate(async () => {
    const frame = () => new Promise((ready) => requestAnimationFrame(() => requestAnimationFrame(ready)));
    const studio = document.getElementById('build-studio');
    const code = () => studio.querySelector('.kf-summary-box__code').textContent.trim();
    const image = () => studio.querySelector('.kf-viewport__img');
    const match = () => studio.querySelector('[data-kf-viewport]').dataset.kfPreviewMatch;
    const button = (parent, label) => Array.from(parent.querySelectorAll('button')).find((el) => el.textContent.trim().includes(label));
    studio.scrollIntoView({ behavior: 'instant' });
    const defaultBuildCode = code();
    const enclosures = {};
    for (const radio of studio.querySelectorAll('[aria-label="Enclosure finish"] button')) {
      radio.click();
      await frame();
      await image().decode();
      enclosures[radio.textContent.trim()] = { code: code(), source: image().currentSrc, match: match() };
    }
    button(studio, 'Keycaps').click();
    await frame();
    studio.querySelector('[aria-label="Escape key"] button:nth-of-type(2)').click();
    await frame();
    const partial = match();
    button(studio, 'Rear').click();
    await frame();
    const reference = match();
    const lab = document.getElementById('switch-lab');
    button(lab, 'Tactile 58').click();
    await frame();
    button(lab, 'Apply to Build Studio').click();
    await frame();
    const codeAfterSync = code();
    const closingCode = document.querySelector('.kf-closing__build-code strong').textContent.trim();
    button(studio, 'Copy Build Summary').click();
    await frame();
    const clipboard = await navigator.clipboard.readText();
    const copyFeedback = studio.querySelector('.kf-studio-feedback')?.textContent;
    button(studio, 'Reset').click();
    await frame();
    return {
      defaultBuildCode, enclosures, partial, reference, codeAfterSync, closingCode, clipboard, copyFeedback,
      codeAfterReset: code(),
      viewports: Array.from(document.querySelectorAll('[data-kf-viewport]'), (el) => [el.dataset.kfViewport, el.dataset.kfViewportMode]),
    };
  });
  assert.equal(interactive.defaultBuildCode, defaultCode);
  assert.equal(interactive.codeAfterReset, defaultCode);
  assert.match(interactive.codeAfterSync, /-T58-/);
  assert.equal(interactive.closingCode, interactive.codeAfterSync);
  assert.ok(interactive.clipboard.includes('Build Code: ' + interactive.codeAfterSync));
  assert.ok(interactive.copyFeedback?.includes(interactive.codeAfterSync));
  assert.equal(interactive.partial, 'partial');
  assert.equal(interactive.reference, 'reference');
  for (const [finish, shot] of [['Forest', 'A03'], ['Obsidian', 'B01'], ['Carbon', 'B02'], ['Titanium', 'B03']]) {
    assert.ok(interactive.enclosures[finish].source.includes('/' + shot + '-'));
    assert.equal(interactive.enclosures[finish].match, 'matched');
  }
  assert.deepEqual(interactive.viewports, ['mechanical-anatomy', 'switch-lab', 'build-studio'].map((id) => [id, 'static-fallback']));

  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  const reducedMotion = await evaluate(() => ({
    reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
    revealTransition: getComputedStyle(document.querySelector('.kf-reveal')).transitionDuration,
    revealTransform: getComputedStyle(document.querySelector('.kf-reveal')).transform,
    revealOpacity: getComputedStyle(document.querySelector('.kf-reveal')).opacity,
    previewAnimation: getComputedStyle(document.querySelector('.kf-viewport-host__img')).animationName,
  }));
  assert.equal(reducedMotion.reduced, true);
  assert.ok(reducedMotion.revealTransition.split(',').every((time) => Number.parseFloat(time) <= 0.00001));
  assert.equal(reducedMotion.revealTransform, 'none');
  assert.equal(reducedMotion.revealOpacity, '1');
  assert.equal(reducedMotion.previewAnimation, 'none');
  await evaluate(() => { location.hash = '/design-system'; });
  await waitFor(() => evaluate(() => document.querySelector('main h1')?.textContent.includes('Design System & Brand Lab')), 'lazy design-system preview');
  assert.ok([...requests.values()].some(({url}) => url.includes('DesignSystemPreview')));
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(networkErrors, []);

  // --- Hardening assertions: semantics, controls, fallback frames, lazy placeholders, error boundaries ---
  await device(dimensions[0]);

  const pressKey = async (key, code, windowsVirtualKeyCode) => {
    const text = key === 'Enter' ? '\r' : undefined;
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
  };

  // Keyboard & ARIA semantics for SegmentedControl, SwatchSelector, and the Build Studio panel.
  await navigate();
  await evaluate(() => document.getElementById('build-studio').scrollIntoView({ behavior: 'instant', block: 'start' }));
  const a11yInitial = await evaluate(() => {
    const categoryGroup = document.querySelector('#build-studio [aria-label="Build Studio configuration category"]');
    const panel = document.getElementById('build-studio-panel');
    const swatchGroup = document.querySelector('#build-studio [aria-label="Enclosure finish"]');
    const describe = (el) => ({
      tag: el.tagName,
      type: el.getAttribute('type'),
      pressed: el.getAttribute('aria-pressed'),
      tabIndex: el.tabIndex,
    });
    return {
      categoryRole: categoryGroup.getAttribute('role'),
      category: [...categoryGroup.querySelectorAll('button')].map((b) => ({ text: b.textContent.trim(), ...describe(b) })),
      panelRole: panel?.getAttribute('role'),
      panelLabel: panel?.getAttribute('aria-label'),
      swatchRole: swatchGroup.getAttribute('role'),
      swatches: [...swatchGroup.querySelectorAll('button')].map((b) => ({ text: b.textContent.trim(), ...describe(b) })),
      legacyRoleCount: document.querySelectorAll('#build-studio [role="tab"], #build-studio [role="tablist"], #build-studio [role="radio"], #build-studio [role="radiogroup"]').length,
    };
  });
  assert.equal(a11yInitial.categoryRole, 'group');
  assert.deepEqual(a11yInitial.category.map((b) => [b.text, b.tag, b.type, b.pressed, b.tabIndex]), [
    ['Exterior', 'BUTTON', 'button', 'true', 0],
    ['Keycaps', 'BUTTON', 'button', 'false', 0],
    ['Internals', 'BUTTON', 'button', 'false', 0],
  ]);
  assert.equal(a11yInitial.panelRole, 'region');
  assert.equal(a11yInitial.panelLabel, 'Build Studio configuration');
  assert.equal(a11yInitial.swatchRole, 'group');
  assert.deepEqual(a11yInitial.swatches.map((b) => [b.tag, b.type, b.pressed, b.tabIndex]), [
    ['BUTTON', 'button', 'true', 0],
    ['BUTTON', 'button', 'false', 0],
    ['BUTTON', 'button', 'false', 0],
    ['BUTTON', 'button', 'false', 0],
  ]);
  assert.equal(a11yInitial.legacyRoleCount, 0);
  await evaluate(() => document.querySelector('#build-studio [aria-label="Build Studio configuration category"] button').focus());
  await pressKey('Tab', 'Tab', 9);
  assert.equal(await evaluate(() => document.activeElement?.textContent?.trim()), 'Keycaps');
  await pressKey('Enter', 'Enter', 13);
  const keyboardPanel = await evaluate(() => ({
    pressed: [...document.querySelectorAll('#build-studio [aria-label="Build Studio configuration category"] button')].map((b) => b.getAttribute('aria-pressed')),
    panelKeycaps: Boolean(document.querySelector('#build-studio [aria-label="Keycap set (1.5 mm PBT)"]')),
  }));
  assert.deepEqual(keyboardPanel.pressed, ['false', 'true', 'false']);
  assert.ok(keyboardPanel.panelKeycaps);
  await evaluate(() => {
    const exterior = [...document.querySelectorAll('#build-studio [aria-label="Build Studio configuration category"] button')].find((b) => b.textContent.trim() === 'Exterior');
    exterior.focus();
  });
  await pressKey('Enter', 'Enter', 13);
  await evaluate(() => document.querySelector('#build-studio [aria-label="Enclosure finish"] [aria-pressed="true"]').focus());
  await pressKey('Tab', 'Tab', 9);
  assert.match(await evaluate(() => document.activeElement?.textContent?.trim()), /Obsidian/);
  await pressKey('Enter', 'Enter', 13);
  const keyboardSwatch = await evaluate(() => ({
    pressed: [...document.querySelectorAll('#build-studio [aria-label="Enclosure finish"] button')].map((b) => b.getAttribute('aria-pressed')),
    code: document.querySelector('.kf-summary-box__code')?.textContent?.trim(),
  }));
  assert.deepEqual(keyboardSwatch.pressed, ['false', 'true', 'false', 'false']);
  assert.match(keyboardSwatch.code, /OBS/);

  // Clipboard denial falls back to an explicit ready-to-copy status.
  await navigate();
  await evaluate(() => document.getElementById('build-studio').scrollIntoView({ behavior: 'instant', block: 'start' }));
  const clipboardDenied = await evaluate(async () => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: () => Promise.reject(new DOMException('Clipboard denied', 'NotAllowedError')) },
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
    const button = [...document.querySelectorAll('#build-studio .kf-studio-actions button')].find((b) => b.textContent.trim() === 'Copy Build Summary');
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 80));
    return {
      feedback: document.querySelector('#build-studio .kf-studio-feedback')?.textContent?.trim(),
      code: document.querySelector('#build-studio .kf-summary-box__code')?.textContent?.trim(),
    };
  });
  assert.match(clipboardDenied.feedback ?? '', /^Build code ready:/);
  assert.ok(clipboardDenied.feedback?.includes(clipboardDenied.code), JSON.stringify(clipboardDenied));

  // Static image 404 renders FallbackFrame instead of failing silently.
  faultPhase = true;
  await enableFetch('*A06a-switch-linear45*', 'fail');
  await navigate();
  await evaluate(() => document.getElementById('switch-lab').scrollIntoView({ behavior: 'instant', block: 'center' }));
  await waitFor(() => evaluate(() => Boolean(document.querySelector('[data-kf-viewport="switch-lab"] .kf-media-frame__fallback'))), 'static image FallbackFrame');
  const imageFallback = await evaluate(() => {
    const host = document.querySelector('[data-kf-viewport="switch-lab"]');
    const fallback = host.querySelector('.kf-media-frame__fallback');
    const stage = document.querySelector('#switch-lab .kf-switch-lab__stage');
    return {
      text: fallback?.textContent?.replace(/\s+/g, ' ').trim(),
      visible: Boolean(fallback && fallback.getBoundingClientRect().height > 0),
      hasImg: Boolean(host.querySelector('.kf-viewport-host__img')),
      stageHeight: Math.round(stage.getBoundingClientRect().height),
      hostHeight: Math.round(host.getBoundingClientRect().height),
    };
  });
  assert.ok(imageFallback.visible, JSON.stringify(imageFallback));
  assert.match(imageFallback.text, /Media Unavailable/);
  assert.equal(imageFallback.hasImg, false);
  assert.ok(Math.abs(imageFallback.hostHeight - imageFallback.stageHeight) <= 4, JSON.stringify(imageFallback));
  await disableFetch();
  faultPhase = false;

  // Held lazy interaction chunk renders the non-null curve placeholder at reserved height.
  await enableFetch('*SwitchLabInteractive*', 'hold');
  await navigate();
  await evaluate(() => document.getElementById('switch-lab').scrollIntoView({ behavior: 'instant', block: 'center' }));
  await waitFor(() => pausedFetch.length > 0, 'held SwitchLabInteractive chunk');
  await delay(100);
  const curvePlaceholder = await evaluate(() => {
    const body = document.querySelector('.kf-switch-details__body');
    const placeholder = body.querySelector('.kf-curve-card--placeholder');
    const footer = document.querySelector('.kf-switch-lab__footer');
    const rect = placeholder?.getBoundingClientRect();
    return {
      present: Boolean(placeholder),
      height: rect ? Math.round(rect.height) : 0,
      bodyHeight: Math.round(body.getBoundingClientRect().height),
      footerTop: footer ? Math.round(footer.getBoundingClientRect().top + scrollY) : 0,
      hasCurve: Boolean(body.querySelector('.kf-curve-card:not(.kf-curve-card--placeholder)')),
    };
  });
  assert.ok(curvePlaceholder.present, JSON.stringify(curvePlaceholder));
  assert.ok(curvePlaceholder.height >= 150, JSON.stringify(curvePlaceholder));
  assert.equal(curvePlaceholder.hasCurve, false);
  const footerTopBefore = curvePlaceholder.footerTop;
  for (const requestId of pausedFetch.splice(0)) await send('Fetch.continueRequest', { requestId });
  await disableFetch();
  await waitFor(() => evaluate(() => Boolean(document.querySelector('.kf-switch-details__body .kf-curve-card:not(.kf-curve-card--placeholder)'))), 'loaded force curve');
  await delay(100);
  const curveLoaded = await evaluate(() => ({
    footerTop: Math.round(document.querySelector('.kf-switch-lab__footer').getBoundingClientRect().top + scrollY),
    cardHeight: Math.round(document.querySelector('.kf-curve-card:not(.kf-curve-card--placeholder)').getBoundingClientRect().height),
    bodyHeight: Math.round(document.querySelector('.kf-switch-details__body').getBoundingClientRect().height),
  }));
  assert.ok(Math.abs(curveLoaded.footerTop - footerTopBefore) <= 1, JSON.stringify({ footerTopBefore, curveLoaded }));
  assert.ok(curvePlaceholder.bodyHeight <= curveLoaded.bodyHeight, JSON.stringify({ curvePlaceholder, curveLoaded }));

  // Error boundary around the lazy Design System root shows recovery UI and reload recovers.
  await enableFetch('*DesignSystemPreview*', 'fail');
  await navigate();
  faultPhase = true;
  await evaluate(() => { location.hash = '/design-system'; });
  await waitFor(() => evaluate(() => Boolean(document.querySelector('[role="alert"]'))), 'design-system error boundary');
  const boundary = await evaluate(() => {
    const alert = document.querySelector('[role="alert"]');
    return {
      text: alert?.textContent?.replace(/\s+/g, ' ').trim(),
      button: alert?.querySelector('button')?.textContent?.trim(),
      header: Boolean(document.querySelector('header')),
    };
  });
  assert.match(boundary.text, /could not be displayed/i, JSON.stringify(boundary));
  assert.ok(boundary.button && /reload|retry/i.test(boundary.button), JSON.stringify(boundary));
  assert.ok(boundary.header);
  await disableFetch();
  faultPhase = false;
  await evaluate(() => document.querySelector('[role="alert"] button').click());
  await waitFor(() => evaluate(() => document.querySelector('main h1')?.textContent.includes('Design System & Brand Lab')), 'error boundary reload recovery');

  // Error boundary around the lazy Switch Lab roots isolates chunk failure from the rest of the page.
  await enableFetch('*SwitchLabInteractive*', 'fail');
  await navigate();
  faultPhase = true;
  await evaluate(() => document.getElementById('switch-lab').scrollIntoView({ behavior: 'instant', block: 'center' }));
  await waitFor(() => evaluate(() => Boolean(document.querySelector('#switch-lab [role="alert"]'))), 'switch-lab error boundary');
  const labBoundary = await evaluate(() => {
    const alerts = Array.from(document.querySelectorAll('#switch-lab [role="alert"]'));
    return {
      count: alerts.length,
      texts: alerts.map((el) => el.textContent.replace(/\s+/g, ' ').trim()),
      buttons: alerts.map((el) => el.querySelector('button')?.textContent?.trim()),
      heroIntact: Boolean(document.querySelector('#hero')),
      headerIntact: Boolean(document.querySelector('header')),
    };
  });
  assert.ok(labBoundary.count >= 1, JSON.stringify(labBoundary));
  assert.ok(labBoundary.texts.every((t) => /could not be displayed/i.test(t)), JSON.stringify(labBoundary));
  assert.ok(labBoundary.buttons.every((b) => b && /reload|retry/i.test(b)), JSON.stringify(labBoundary));
  assert.ok(labBoundary.heroIntact && labBoundary.headerIntact, JSON.stringify(labBoundary));
  await disableFetch();
  faultPhase = false;
  assert.deepEqual(consoleErrors, []);
  assert.deepEqual(networkErrors, []);

  const summary = { url: url.href, viewports, fallback, interactive, reducedMotion, consoleErrors, networkErrors, faultErrors };
  await writeFile(join(out, 'browser.json'), JSON.stringify(summary, null, 2) + '\n');
  console.log('Verified eight responsive viewports, static-first network traces, design system, and Build Studio behavior.');
  console.log('Hero / all initial image transfer in bytes (CDP wire counts):');
  console.table(Object.fromEntries(Object.entries(viewports).map(([name, {heroTransfer, imageTransfer}]) => [name, {heroTransfer, imageTransfer}])));
} finally {
  ws?.close();
  edge.kill();
}
