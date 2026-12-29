import { spawn } from 'node:child_process';

export function startKeepAwake() {
  try {
    const child = spawn('caffeinate', ['-i'], { stdio: 'ignore' });
    child.on('error', () => {});
    return child;
  } catch {
    return null;
  }
}
