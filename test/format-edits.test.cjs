const test = require('node:test');
const assert = require('node:assert/strict');
const {formatEdits} = require('../out/formatEdits');

function verify(before, after) {
  let result = '';
  let start = 0;
  const edits = formatEdits(before, after);
  for (const edit of edits) {
    assert.ok(start <= edit.start && edit.start <= edit.end);
    for (const offset of [edit.start, edit.end]) {
      assert.notEqual(before.slice(offset - 1, offset + 1), '\r\n');
      assert.doesNotMatch(before.slice(offset - 1, offset + 1), /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/);
    }
    result += before.slice(start, edit.start) + edit.text;
    start = edit.end;
  }
  assert.equal(result + before.slice(start), after);
  return edits;
}

test('large unchanged paragraphs survive as document anchors', () => {
  const middle = '\r\n正文😀 '.repeat(22000);
  const edits = verify(`a   x${middle}y   z`, `a x${middle}y z`);
  assert.deepEqual(edits.map(edit => edit.end - edit.start), [2, 2]);
});

test('UTF-16 boundaries, line changes, moves and empty buffers round trip', () => {
  const samples = ['', '\r\n', '\n', '正文😀', '中文😎', '\\begin{x}\r\n   α\r\n\\end{x}', 'a b a', 'b a b'];
  for (const before of samples) for (const after of samples) verify(before, after);
});
