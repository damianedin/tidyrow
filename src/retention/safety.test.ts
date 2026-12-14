import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unknownSchema } from './safety.js';

test('a new table or column stops automatic retention', () => {
  const baseline = { a: ['id'] };
  assert.deepEqual(unknownSchema(baseline, { a: ['id'] }), []);
  assert.deepEqual(unknownSchema(baseline, { a: ['id', 'phone'], b: ['email'] }), ['a.phone', 'b.email']);
});
