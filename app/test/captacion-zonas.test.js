// Captación por zona (29/12/2026, pedido de Juan): de las ciudades escritas a mano salen provincia y localidad o barrio.
// Sin base ni red: las filas de "ubicaciones" son de prueba (las reales vienen de Georef).   node --test test/captacion-zonas.test.js
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { PROVINCIAS_ZONA, ZONAS_VERSION, cargarNormalizadorZonas, crearNormalizadorZonas } from '../lib/captacion-zonas.js';

const U = (id, nombre, tipo, padre, fuente = 'georef') => ({ id, nombre, tipo, padre, fuente });
const provincia = (slug, nombre) => U(slug, nombre, 'provincia', 'argentina', 'manual');
const UBICACIONES = [
  U('argentina', 'Argentina', 'pais', null, 'manual'),
  provincia('provincia-de-buenos-aires', 'Provincia de Buenos Aires'),
  provincia('provincia-de-cordoba', 'Provincia de Córdoba'),
  provincia('provincia-de-san-luis', 'Provincia de San Luis'),
  provincia('provincia-de-santa-fe', 'Provincia de Santa Fe'),
  U('zona-oeste-gba', 'Zona Oeste (GBA)', 'zona', 'provincia-de-buenos-aires', 'manual'),
  U('moron', 'Morón', 'ciudad', 'zona-oeste-gba', 'manual'),
  U('la-plata', 'La Plata', 'ciudad', 'provincia-de-buenos-aires', 'manual'),
  U('mar-del-plata', 'Mar del Plata', 'ciudad', 'provincia-de-buenos-aires', 'manual'),
  U('rosario', 'Rosario', 'ciudad', 'provincia-de-santa-fe', 'manual'),
  U('canning-x', 'Canning', 'ciudad', 'provincia-de-buenos-aires'),
  U('rio-cuarto-x', 'Río Cuarto', 'ciudad', 'provincia-de-cordoba'),
  U('merlo-x', 'Merlo', 'ciudad', 'provincia-de-san-luis'),
  U('el-trebol-a', 'El Trébol', 'ciudad', 'provincia-de-santa-fe'),
  U('el-trebol-b', 'El Trébol', 'ciudad', 'provincia-de-cordoba'),
];

const zonaDe = crearNormalizadorZonas(UBICACIONES);
const zona = (...ciudades) => { const z = zonaDe(ciudades); return [z.provincia, z.localidad]; };
const casos = (lista) => { for (const [ciudades, esperado] of lista) assert.deepEqual(zona(...[].concat(ciudades)), esperado, [].concat(ciudades).join(' | ')); };

describe('captación por zona: normalizar las ciudades', () => {
  test('la Ciudad de Buenos Aires por barrio: sub-barrios, centro y "Capital Federal"', () => {
    casos([
      ['Palermo Capital Federal', ['CABA', 'Palermo']],
      ['Palermo Hollywood Capital Federal', ['CABA', 'Palermo']],
      ['Palermo Soho Capital Federal', ['CABA', 'Palermo']],
      ['palermo', ['CABA', 'Palermo']],
      ['Las Cañitas Capital Federal', ['CABA', 'Palermo']],
      ['Microcentro', ['CABA', 'San Nicolás']],
      ['Tribunales Capital Federal', ['CABA', 'San Nicolás']],
      ['Once', ['CABA', 'Balvanera']],
      ['Barrio Norte Capital Federal', ['CABA', 'Recoleta']],
      ['Capital Federal', ['CABA', null]],
      [['Capital Federal', 'Caballito Capital Federal'], ['CABA', 'Caballito']],
    ]);
  });

  test('Provincia de Buenos Aires: con y sin acento y con o sin la provincia escrita caen juntas', () => {
    casos([
      ['Morón', ['Buenos Aires', 'Morón']],
      ['Moron Buenos Aires', ['Buenos Aires', 'Morón']],
      ['MORON BS AS', ['Buenos Aires', 'Morón']],
      ['Quilmes', ['Buenos Aires', 'Quilmes']],
      ['La Plata Centro Buenos Aires', ['Buenos Aires', 'La Plata']],
      ['Centro Mar del Plata Buenos Aires', ['Buenos Aires', 'Mar del Plata']],
      ['La Perla Buenos Aires', ['Buenos Aires', 'Mar del Plata']],
      ['Canning', ['Buenos Aires', 'Canning']],
      ['Zona Norte Buenos Aires', ['Buenos Aires', null]],
    ]);
  });

  test('el interior: "Centro X", "X Capital X", la provincia sola y los barrios de Rosario y Córdoba', () => {
    casos([
      ['Centro Mendoza Mendoza', ['Mendoza', 'Mendoza']],
      ['Cordoba Capital Cordoba', ['Córdoba', 'Córdoba']],
      ['Centro Cordoba Cordoba', ['Córdoba', 'Córdoba']],
      ['Barrio Alberdi Cordoba', ['Córdoba', 'Córdoba']],
      ['Rio Cuarto Cordoba', ['Córdoba', 'Río Cuarto']],
      ['Centro Neuquen', ['Neuquén', 'Neuquén']],
      ['Neuquen Neuquen', ['Neuquén', 'Neuquén']],
      ['Jujuy Jujuy', ['Jujuy', 'San Salvador de Jujuy']],
      ['Tucumán', ['Tucumán', null]],
      ['Terminal Santa Fe', ['Santa Fe', null]],
      ['Rosario Santa Fe', ['Santa Fe', 'Rosario']],
      ['Barrio Pichincha Santa Fe', ['Santa Fe', 'Rosario']],
      ['Cipolletti Neuquen', ['Río Negro', 'Cipolletti']],
    ]);
  });

  test('nombres repetidos, varias ciudades y lo que no se reconoce ("Sin zona")', () => {
    casos([
      ['Merlo', ['Buenos Aires', 'Merlo']], // el uso de la planilla: el del GBA
      ['Merlo San Luis', ['San Luis', 'Merlo']],
      ['El Trébol', [null, null]], // está en dos provincias: no se adivina
      ['El Trébol Santa Fe', ['Santa Fe', 'El Trébol']],
      ['Buenos Aires', ['Buenos Aires', null]],
      [['Buenos Aires', 'Rosario Santa Fe'], ['Santa Fe', 'Rosario']], // "Buenos Aires" solo no le gana a una ciudad
      [['Virtual', 'Moron Buenos Aires'], ['Buenos Aires', 'Morón']],
      ['Virtual', [null, null]],
      ['Centro', [null, null]],
      ['Dubai', [null, null]],
    ]);
    assert.deepEqual(zonaDe([]), { provincia: null, localidad: null });
    assert.deepEqual(zonaDe(null), { provincia: null, localidad: null });
  });

  test('sin lugares en la base igual salen provincias, barrios y partidos; la versión avisa cuando llega Georef', async () => {
    const sola = crearNormalizadorZonas();
    assert.deepEqual(sola(['Palermo Capital Federal']), { provincia: 'CABA', localidad: 'Palermo' });
    assert.deepEqual(sola(['Morón']), { provincia: 'Buenos Aires', localidad: 'Morón' });
    assert.equal(PROVINCIAS_ZONA.length, 24);
    const base = (filas) => ({ query: async () => ({ rows: filas }) });
    assert.equal((await cargarNormalizadorZonas(base(UBICACIONES))).version, ZONAS_VERSION * 10 + 1);
    assert.equal((await cargarNormalizadorZonas(base(UBICACIONES.filter((u) => u.fuente !== 'georef')))).version, ZONAS_VERSION * 10);
  });
});
