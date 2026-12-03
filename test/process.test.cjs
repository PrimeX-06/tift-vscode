const test = require('node:test');
const assert = require('node:assert/strict');
const process = require('node:process');
const { runTift } = require('../out/process.js');

test('limits current-document context to explicitly selected invocations', async () => {
  for (const scoped of [true, false]) {
    const result = await runTift(process.execPath, ['-p', 'process.env.TIFT_CHAPTER_CONTEXT'], '', process.cwd(), undefined, scoped);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout.trim(), scoped ? '1' : '0');
  }
});

test('captures stdin, UTF-8 stdout, stderr, exit code, and duration', async () => {
  const result = await runTift(process.execPath, ['-e', 'process.stdin.setEncoding("utf8");let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{process.stdout.write(s);process.stderr.write("diagnostic")})'], 'λ input', process.cwd());
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, 'λ input');
  assert.equal(result.stderr, 'diagnostic');
  assert.ok(result.bytes.equals(Buffer.from('λ input')));
  assert.ok(result.durationMs >= 0);
});

test('preserves nonzero formatter exits and reports executable failures', async () => {
  const rejected = await runTift(process.execPath, ['-e', 'process.stderr.write("bad input");process.exit(2)'], '', process.cwd());
  assert.equal(rejected.exitCode, 2);
  assert.equal(rejected.stderr, 'bad input');
  const missing = await runTift(`${process.execPath}.missing`, [], '', process.cwd());
  assert.equal(missing.exitCode, null);
  assert.match(missing.error.message, /ENOENT/);
});

test('cancels an active subprocess', async () => {
  let listener;
  const token = {
    isCancellationRequested: false,
    onCancellationRequested(callback) { listener = callback; return { dispose() {} }; },
  };
  const pending = runTift(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], '', process.cwd(), token);
  setTimeout(() => { token.isCancellationRequested = true; listener(); }, 25);
  const result = await pending;
  assert.equal(result.cancelled, true);
});
