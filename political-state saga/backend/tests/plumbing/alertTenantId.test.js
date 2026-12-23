const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// Alert.tenant_id is required. An inline alert literal that omits it fails validation
// at save time; in the retry sweep that turned every retried post into `failed`.
const SRC = path.join(__dirname, '../../src');
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
  e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []);

// The object literal that starts at `{` index i, by brace depth.
const literalAt = (src, i) => {
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}' && --depth === 0) return src.slice(i, j + 1);
  }
  return src.slice(i);
};

test('every inline Alert literal sets tenant_id', () => {
  const missing = [];
  let seen = 0;
  for (const f of files(SRC)) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/(?:new Alert|Alert\.create)\(\s*\{/g)) {
      seen++;
      const lit = literalAt(src, m.index + m[0].length - 1);
      if (!/\btenant_id\s*:|withTenant\(/.test(lit)) {
        missing.push(`${path.relative(SRC, f)}:${src.slice(0, m.index).split('\n').length}`);
      }
    }
  }
  assert.ok(seen >= 3, `expected to find the alert literals, found ${seen}`);
  assert.deepStrictEqual(missing, []);
});
