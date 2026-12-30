import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inline, parts, replyPreview } from '../ui/reply-text.ts';

test('agent summaries leave remote markup inert and retain literal code', () => {
  const html = '<img src="https://example.invalid/hidden">';
  const line = '**8 passed** and `duplicate` means one ticket. ' + html;
  assert.equal(replyPreview(line), '8 passed and duplicate means one ticket. ' + html);
  assert.deepEqual(
    inline(line).map((p) => p.kind),
    ['text', 'bold', 'text', 'code', 'text'],
  );
  assert.equal(parts('```unclosed\n' + line)[0].text, '```unclosed\n' + line);
});

test('a long fenced payload can fold without hiding the result or modifying any bytes', () => {
  const json = JSON.stringify({ output: 'a'.repeat(512) });
  const block = '```json\n' + json + '\n```';
  const text = block + '\n\n**No double count.**';
  assert.equal(parts(text)[0].fold, 'JSON data');
  assert.equal(parts(text)[0].text, json);
  assert.equal(replyPreview(text), 'No double count.');
  assert.equal(parts(block)[0].fold, undefined);
  assert.equal(parts(block.replace(json, '{}') + '\nResult')[0].fold, undefined);
});
