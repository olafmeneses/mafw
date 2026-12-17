import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';

const dist = path.resolve('dist');
const templates = path.resolve('scripts/desktop');

async function linux(dir) {
  const archive = path.join(dist, 'payload.tar.gz');
  const output = path.join(dist, 'MAFW-Linux-X64-Setup.run');
  execFileSync('tar', ['-czf', archive, path.basename(dir)], { cwd: dist });
  const header = fs.readFileSync(path.join(templates, 'linux-setup.sh'), 'utf8');
  // Count every header line, including the final newline before the binary payload.
  fs.writeFileSync(output, header.replace('PAYLOAD_LINE', String(header.split('\n').length)), { mode: 0o755 });
  await pipeline(fs.createReadStream(archive), fs.createWriteStream(output, { flags: 'a' }));
}

function windows(dir) {
  const archive = path.join(dist, 'payload.zip');
  execFileSync('tar', ['-acf', archive, path.basename(dir)], { cwd: dist });
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  execFileSync(compiler, [
    '/nologo', '/target:exe', '/platform:x64', '/optimize+',
    '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll',
    '/out:' + path.join(dist, 'MAFW-Windows-X64-Setup.exe'), '/resource:' + archive + ',MAFW.zip',
    path.join(templates, 'Installer.cs'),
  ], { stdio: 'inherit' });
}

function macOS(dir) {
  const stage = path.join(dist, 'mac-image');
  const app = path.join(stage, 'Install MAFW.app/Contents');
  fs.mkdirSync(path.join(app, 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(app, 'Resources'));
  fs.cpSync(dir, path.join(app, 'Resources/MAFW'), { recursive: true });
  fs.copyFileSync(path.join(templates, 'mac-info.plist'), path.join(app, 'Info.plist'));
  const entry = path.join(app, 'MacOS/mafw-setup');
  fs.copyFileSync(path.join(templates, 'mac-setup'), entry);
  fs.chmodSync(entry, 0o755);
  const suffix = process.arch === 'arm64' ? 'ARM64' : 'X64';
  execFileSync('/usr/bin/hdiutil', [
    'create', '-volname', 'MAFW Setup', '-srcfolder', stage,
    '-fs', 'HFS+', '-format', 'UDZO', path.join(dist, 'MAFW-macOS-' + suffix + '-Setup.dmg'),
  ], { stdio: 'inherit' });
}

export async function makeInstaller(dir) {
  const target = process.platform + '-' + process.arch;
  if (target === 'linux-x64') return linux(dir);
  if (target === 'win32-x64') return windows(dir);
  if (target === 'darwin-arm64' || target === 'darwin-x64') return macOS(dir);
  throw new Error('Unsupported desktop installer target: ' + target);
}
