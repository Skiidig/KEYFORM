// Runs the local verification matrix: typecheck -> build -> preview server -> every verify:* suite.
// The preview server is always terminated in the finally block, even when a suite fails.
import { spawn } from 'node:child_process';
import { connect } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';

const root = new URL('../../', import.meta.url);
const base = 'http://127.0.0.1:4185/';
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const shell = process.platform === 'win32';

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, stdio: 'inherit', ...options });
    child.on('error', reject);
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
}

async function runScript(name, ...args) {
  console.log(`\n=== npm run ${name}${args.length ? ' -- ' + args.join(' ') : ''} ===`);
  const { code, signal } = await run(
    npm,
    ['run', name, ...(args.length ? ['--', ...args] : [])],
    { shell },
  );
  if (code !== 0) {
    throw new Error(`npm run ${name} exited with ${code ?? signal}`);
  }
}

function portOpen() {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port: 4185 });
    const finish = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => resolve(false));
  });
}

async function startPreview() {
  const child = spawn(process.execPath, ['tests/scripts/serve-dist.mjs'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let exited = false;
  child.on('exit', () => { exited = true; });
  child.stdout.on('data', (chunk) => {
    output += chunk;
    process.stdout.write(`[preview] ${chunk}`);
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
    process.stderr.write(`[preview] ${chunk}`);
  });
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (exited) throw new Error(`Preview server exited early: ${output.trim()}`);
    try {
      const response = await fetch(base + 'index.html', { signal: AbortSignal.timeout(1000) });
      if (response.ok) return child;
    } catch {
      // Server not accepting connections yet.
    }
    await delay(100);
  }
  await stopPreview(child);
  throw new Error(`Timed out waiting for preview server: ${output.trim()}`);
}

async function stopPreview(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
  const deadline = Date.now() + 5000;
  while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
    await delay(50);
  }
  if (child.exitCode === null && child.signalCode === null) {
    if (process.platform === 'win32') {
      await new Promise((resolve) => {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
        killer.once('error', resolve);
        killer.once('exit', resolve);
      });
    } else {
      child.kill('SIGKILL');
    }
  }
  const portDeadline = Date.now() + 5000;
  while (Date.now() < portDeadline && (await portOpen())) await delay(50);
}

let server;
try {
  await runScript('typecheck');
  await runScript('build');
  server = await startPreview();
  await runScript('verify:assets');
  await runScript('verify:browser');
  await runScript('verify:runtime', '--strict');
  await runScript('verify:mechanics');
  await runScript('verify:kf005');
  await runScript('verify:kf006a');
  await runScript('verify:kf008b');
  console.log('\nAll verification suites passed.');
} catch (error) {
  process.exitCode = 1;
  console.error(`\nVerification failed: ${error.message}`);
} finally {
  await stopPreview(server);
}
