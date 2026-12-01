import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const targets = {
  'win32-x64': 'x86_64-pc-windows-msvc.exe', 'linux-x64': 'x86_64-unknown-linux-gnu',
  'darwin-arm64': 'aarch64-apple-darwin', 'darwin-x64': 'x86_64-apple-darwin',
};
const host = `${process.platform}-${process.arch}`;
const [flag, target] = process.argv.slice(2);
if (flag !== '--target' || !(Object.hasOwn(targets, target)) || target !== host) throw new Error(`Use --target ${host} on the matching packaging host`);
const { tiftRuntimeVersion: version } = JSON.parse(await readFile('package.json', 'utf8'));
const asset = `tift-v${version}-${targets[target]}`;
const base = `https://github.com/PrimeX-06/tift/releases/download/v${version}/`;
function download(name) {
  return execFileSync('curl', ['--fail', '--silent', '--show-error', '--location', '--proto', '=https', '--proto-redir', '=https', '--retry', '3', base + name], { maxBuffer: 128 * 1024 * 1024 });
}
const sums = download('SHA256SUMS').toString('utf8');
const records = sums.trim().split(/\r?\n/).map(line => line.split(/\s+/)).filter(([, name]) => name === asset);
const binary = download(asset);
const hash = createHash('sha256').update(binary).digest('hex');
if (records.length !== 1 || records[0][0] !== hash) throw new Error(`Checksum mismatch for ${asset}`);
const binDir = path.resolve('resources/bin');
await mkdir(binDir, { recursive: true });
const filename = path.join(binDir, process.platform === 'win32' ? 'tift.exe' : 'tift');
await writeFile(filename, binary);
await chmod(filename, 0o755);
if (execFileSync(filename, ['--version'], { encoding: 'utf8' }).trim() !== `tift ${version}`) throw new Error('Bundled CLI version mismatch');
console.log(`${target}: tift ${version} sha256 ${hash}`);
