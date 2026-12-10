// The app uses the agent-model-connection skill's module verbatim; keep the copies identical.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ref = path.resolve(here, '../../.claude/skills/agent-model-connection/reference');
const core = ['connection.js', 'gateway.js', 'index.js', 'keys.js', 'transport.cjs'];
const pairs = [
  ...core.map((f) => [`server/agent-model/${f}`, `electron/agent-model/${f}`]),
  ['server/agent-model/LICENSE-deepseek-harness.txt', 'LICENSE-deepseek-harness.txt'],
  ['server/agent-model-host/aes-box.cjs', 'node-host/aes-box.cjs'],
  ['server/agent-model-host/service.cjs', 'node-host/service.cjs'],
  ['web/src/agent-model/ModelSettings.jsx', 'react/ModelSettings.jsx'],
  ['web/src/agent-model/model-settings.css', 'react/model-settings.css'],
];
test('app copy of agent-model matches the skill', { skip: !fs.existsSync(ref) && 'skill folder not present' }, () => {
  for (const [app, sk] of pairs) assert.equal(fs.readFileSync(path.resolve(here, '..', app), 'utf8'), fs.readFileSync(path.join(ref, sk), 'utf8'), `${app} differs from the skill copy — change the skill and copy it back`);
});

// panorama-kit comes from the desktop-app-ui-conventions skill (reference/panorama), also used verbatim.
const pano = path.resolve(here, '../../.claude/skills/desktop-app-ui-conventions/reference/panorama');
const panoPairs = [
  ['server/panorama-kit/panorama-core.js', 'server/panorama-core.js'],
  ['web/src/panorama-kit/PanelGrid.tsx', 'react/PanelGrid.tsx'],
  ['web/src/panorama-kit/PanoramaView.tsx', 'react/PanoramaView.tsx'],
  ['web/src/panorama-kit/panorama.css', 'react/panorama.css'],
];
test('app copy of panorama-kit matches the skill', { skip: !fs.existsSync(pano) && 'skill folder not present' }, () => {
  for (const [app, sk] of panoPairs) assert.equal(fs.readFileSync(path.resolve(here, '..', app), 'utf8'), fs.readFileSync(path.join(pano, sk), 'utf8'), `${app} differs from the skill copy — change the skill and copy it back`);
});
