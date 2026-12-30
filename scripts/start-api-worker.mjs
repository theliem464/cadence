/**
 * Chạy API + worker BullMQ trong cùng một container (dùng cho Render Free Web Service:
 * gói free không có background worker riêng). Tự khởi động lại worker nếu crash; tắt cả hai khi nhận SIGTERM/SIGINT.
 */
import { spawn } from 'node:child_process';

const children = new Map();
let shuttingDown = false;

function start(name, args) {
  const child = spawn(process.execPath, args, { stdio: 'inherit', env: process.env });
  children.set(name, child);
  child.on('exit', (code, signal) => {
    if (shuttingDown) return;
    if (name === 'api') {
      console.error(`[launcher] api exited (code=${code}, signal=${signal}) — stopping container`);
      shutdown('SIGTERM', code ?? 1);
      return;
    }
    console.error(`[launcher] worker exited (code=${code}, signal=${signal}) — restarting in 3s`);
    setTimeout(() => {
      if (!shuttingDown) start('worker', args);
    }, 3000);
  });
  return child;
}

function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children.values()) {
    try {
      child.kill(signal);
    } catch {
      /* ignore */
    }
  }
  const timer = setTimeout(() => process.exit(exitCode), 8000);
  timer.unref();
  const check = setInterval(() => {
    const alive = [...children.values()].some((c) => c.exitCode === null && c.signalCode === null);
    if (!alive) {
      clearInterval(check);
      process.exit(exitCode);
    }
  }, 100);
}

process.on('SIGTERM', () => shutdown('SIGTERM', 0));
process.on('SIGINT', () => shutdown('SIGINT', 0));

start('worker', ['apps/worker/dist/main.js']);
start('api', ['apps/api/dist/main.js']);
