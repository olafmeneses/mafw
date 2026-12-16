import fs from 'node:fs';
import path from 'node:path';

// Never pass a model name, prompt or working directory through cmd.exe.
// npm shims name their JS entry point relative to the shim itself.
export function resolveCommand(command, args, platform = process.platform) {
  if (platform !== 'win32') return { command, args };
  const dirs = path.isAbsolute(command) ? [''] : process.env.PATH.split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const base = path.resolve(dir, command);
    const files = /\.(exe|cmd|js|mjs|cjs)$/i.test(base) ? [base] : [base + '.exe', base + '.cmd'];
    for (const file of files) {
      if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      if (/\.exe$/i.test(file)) return { command: file, args };
      let entry = file;
      if (/\.cmd$/i.test(file)) {
        const match = fs.readFileSync(file, 'utf8').match(/"%(?:dp0%|~dp0)[\\/]?(node_modules[\\/][^"%\r\n]+?\.(?:[cm]?js|exe))"/i);
        if (!match) continue;
        entry = path.resolve(path.dirname(file), match[1]);
        if (!fs.existsSync(entry)) continue;
      }
      if (/\.exe$/i.test(entry)) return { command: entry, args };
      return { command: process.execPath, args: [entry, ...args] };
    }
  }
  return { command, args };
}
