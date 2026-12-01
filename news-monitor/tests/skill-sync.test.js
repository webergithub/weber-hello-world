// The app uses the agent-model-connection skill's module verbatim; keep the two copies identical.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const skill = path.resolve(here, '../../.claude/skills/agent-model-connection/assets');
const pairs = [
  ...fs.readdirSync(path.join(skill, 'server/model-connection')).map((f) => [`server/model-connection/${f}`, `server/model-connection/${f}`]),
  ['web/src/model-connection/ModelConnectionPanel.tsx', 'web/ModelConnectionPanel.tsx'],
  ['tests/model-connection.test.js', 'tests/model-connection.test.js'],
];
test('app copy of the model-connection module matches the skill', { skip: !fs.existsSync(skill) && 'skill folder not present' }, () => {
  for (const [app, sk] of pairs) assert.equal(fs.readFileSync(path.resolve(here, '..', app), 'utf8'), fs.readFileSync(path.join(skill, sk), 'utf8'), `${app} differs from the skill copy — copy changes back into the skill`);
});
