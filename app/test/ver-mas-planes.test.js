// Inicio por plan (01/12/2026, Juan: "No quiero que esté más el botón Ver más, sino que se extienda directamente con
// todas las acompañantes"): cada plan muestra todos sus perfiles; ya no hay "Ver más <plan>" (antes, 26/11/2026,
// mostraba de a 4 o 6 y el botón sumaba más).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'mvp', 'src', 'views-public.js');

test('el inicio muestra todos los perfiles de cada plan, sin "Ver más"', async () => {
  const s = await fs.readFile(SRC, 'utf8');
  const tiers = s.slice(s.indexOf('function tierSections'), s.indexOf('const GRID_PAGE'));
  assert.ok(tiers.length > 100, 'encuentra tierSections');
  assert.match(tiers, /\$\{list\.map\(\(p\) => pcard\(p\)\)\.join\(""\)\}/, 'todas las tarjetas del plan');
  assert.doesNotMatch(tiers, /Ver más|slice\(0,/);
  assert.doesNotMatch(s, /pubGridMore|tierShown/);
});
