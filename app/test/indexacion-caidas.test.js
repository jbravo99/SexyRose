// Caídas de la base y indexación (13/12/2026). El 7/12/2026, durante la caída del VPS, Search Console vio /perfil/ariana,
// /perfil/delva y /argentina/monte-grande con noindex, y otras direcciones con 5xx. Con la base caída el servidor no
// puede saber si una página existe ni si es indexable: tiene que decirlo (503 + Retry-After, sin caché) y no servir la
// cáscara sin etiquetas con 200, ni dar 404, ni redirigir a la portada, ni publicar un mapa del sitio parcial.
//   DATABASE_URL=postgres://... node --test test/indexacion-caidas.test.js
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { start } from '../server.js';
import { invalidarCatalogos } from '../lib/catalogos.js';
import { invalidarSitio } from '../routes/sitio.js';
import { createSeoSitio } from '../lib/seo-sitio.js';
import { prelanzamientoEn, prelanzamientoLeer } from '../lib/prelanzamiento.js';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.error('Falta DATABASE_URL.'); process.exit(1); }

// seo-datos.json mínimo (lo que arma build-sitio.py desde mvp/src/seo.js y urls.js)
const DATOS = {
  defaults: {
    siteUrl: 'https://sexyrose.test', minProfiles: 1,
    home: Object.fromEntries(['es', 'en', 'pt'].map((l) => [l, { title: `Inicio ${l}`, description: `Descripción ${l}` }])),
    tpl: Object.fromEntries(['es', 'en', 'pt'].map((l) => [l, {
      country: { title: 'País {pais}', description: '{cantidad} en {pais}' },
      place: { title: 'Lugar {lugar}', description: '{cantidad} en {lugar}' },
      countryMen: { title: 'Hombres {pais}', description: '{cantidad}' },
      placeMen: { title: 'Hombres {lugar}', description: '{cantidad}' },
      profile: { title: '{nombre} en {lugar}', description: '{nombre}, {edad}. {bio}' },
    }])),
  },
  lugares: {},
  dict: {},
};

const ERROR_BASE = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), { code: 'ECONNREFUSED' });

describe('lib/seo-sitio.js: SEO sin configurar no es una caída', () => {
  let dir; let datosPath; let falla = false; let llamadas = 0; let seo;
  const perfil = (slug, extra = {}) => ({ slug, displayName: 'Ana', edad: 30, genero: 'mujer', ubicacionIds: { pais: 'argentina', provincia: 'provincia-de-buenos-aires', ciudad: 'san-isidro' }, ciudad: 'san-isidro', bio: 'Bio', fotos: [], ...extra });
  const estadoOk = {
    ajustes: {},
    ubicaciones: [
      { id: 'argentina', nombre: 'Argentina', tipo: 'pais', padre: null },
      { id: 'provincia-de-buenos-aires', nombre: 'Provincia de Buenos Aires', tipo: 'provincia', padre: 'argentina' },
      { id: 'san-isidro', nombre: 'San Isidro', tipo: 'ciudad', padre: 'provincia-de-buenos-aires' },
    ],
    perfiles: [perfil('ana')],
  };
  let estado = estadoOk;
  before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'sr-caida-'));
    datosPath = path.join(dir, 'seo-datos.json');
    await fs.writeFile(datosPath, JSON.stringify(DATOS));
    seo = createSeoSitio({ datosPath, siteUrl: 'https://sexyrose.test', estado: async () => { llamadas++; if (falla) throw ERROR_BASE(); return estado; } });
  });
  after(() => fs.rm(dir, { recursive: true, force: true }));

  test('con el estado a mano: el perfil publicado sale 200 e indexable, y el que no existe sigue siendo 404 con noindex', async () => {
    let m = await seo.meta('/perfil/ana');
    assert.equal(m.status, 200); assert.equal(m.robots, 'index,follow'); assert.equal(m.title, 'Ana en San Isidro');
    m = await seo.meta('/perfil/no-existe');
    assert.equal(m.status, 404); assert.equal(m.robots, 'noindex,follow'); assert.equal(m.canonical, null);
    m = await seo.meta('/argentina/no-existe');
    assert.equal(m.status, 404); assert.equal(m.robots, 'noindex,follow');
    assert.ok((await seo.sitemap()).includes('<loc>https://sexyrose.test/perfil/ana</loc>'));
  });

  test('si la base falla, meta() y sitemap() rechazan con el error (nunca null ni un mapa vacío), y se recuperan solos', async () => {
    falla = true;
    await assert.rejects(seo.meta('/perfil/ana'), /ECONNREFUSED/);
    await assert.rejects(seo.meta('/'), /ECONNREFUSED/);
    await assert.rejects(seo.sitemap(), /ECONNREFUSED/);
    falla = false;
    assert.equal((await seo.meta('/perfil/ana')).status, 200);
    assert.ok((await seo.sitemap()).includes('/perfil/ana'));
  });

  test('un estado vacío (la base no entregó nada) tampoco es "sin SEO": rechaza', async () => {
    estado = null;
    await assert.rejects(seo.meta('/perfil/ana'), /no está disponible/);
    await assert.rejects(seo.sitemap(), /no está disponible/);
    estado = estadoOk;
    assert.equal((await seo.meta('/perfil/ana')).status, 200);
  });

  test('sin seo-datos.json el SEO está sin configurar: devuelve null (cáscara tal cual) y ni toca la base, ande o no', async () => {
    const sin = createSeoSitio({ datosPath: path.join(dir, 'no-existe.json'), siteUrl: 'https://sexyrose.test', estado: async () => { llamadas++; throw ERROR_BASE(); } });
    const antes = llamadas;
    assert.equal(await sin.meta('/perfil/ana'), null);
    assert.equal(await sin.sitemap(), null);
    assert.equal(llamadas, antes, 'no pidió el estado');
    await fs.writeFile(path.join(dir, 'roto.json'), '{ esto no es json');
    const roto = createSeoSitio({ datosPath: path.join(dir, 'roto.json'), siteUrl: 'https://sexyrose.test', estado: async () => estadoOk });
    assert.equal(await roto.meta('/'), null);
  });
});

describe('lib/prelanzamiento.js: prelanzamientoLeer dice si la base falló', () => {
  const poolCon = (filas) => ({ query: async (sql) => { if (/FROM ajustes/.test(sql)) return { rows: filas }; return { rows: [] }; } });
  const poolCaido = { query: async () => { throw ERROR_BASE(); } };

  test('sin pool: apagada y sin caída; con la base entera lee el ajuste guardado', async () => {
    invalidarCatalogos();
    assert.deepEqual(await prelanzamientoLeer(null), { activo: false, caida: false });
    assert.deepEqual(await prelanzamientoLeer(poolCon([{ clave: 'prelanzamiento', valor: { activo: false } }])), { activo: false, caida: false });
    invalidarCatalogos();
    assert.deepEqual(await prelanzamientoLeer(poolCon([{ clave: 'prelanzamiento', valor: { activo: true } }])), { activo: true, caida: false });
    invalidarCatalogos();
  });

  test('con la base caída: el valor por defecto (prendida) pero avisando la caída; prelanzamientoEn sigue dando solo el valor', async () => {
    invalidarCatalogos();
    const r = await prelanzamientoLeer(poolCaido);
    assert.equal(r.activo, true);
    assert.equal(r.caida, true);
    assert.match(r.error.message, /ECONNREFUSED/);
    assert.equal(await prelanzamientoEn(poolCaido), true);
    assert.equal(await prelanzamientoEn(null), false);
    invalidarCatalogos();
  });
});

describe('servidor real: base caída, base entera y SEO sin configurar', () => {
  const db = new pg.Pool({ connectionString: DATABASE_URL, max: 4 });
  const CASCARA = '<!doctype html><html lang="es-AR"><head><meta charset="utf-8"><title>SR</title><meta name="description" content="x">\n<!--SR:SEO-->\n<!--SR:PRECONNECT-->\n</head><body><main id="app">cascara-del-sitio</main></body></html>';
  const CASCARA_VIEJA = '<!doctype html><html lang="es-AR"><head><title>SR</title></head><body><main id="app">cascara-vieja</main><script>window.HH_PROD = 1;</script></body></html>';
  let instance; let BASE; let tmpData; let tmpSpa; let slug; let nombre;
  const get = (p, init = {}) => fetch(BASE + p, { redirect: 'manual', ...init });
  const titulo = (h) => { const m = h.match(/<title>([^<]*)<\/title>/); return m ? m[1] : null; };
  // Base caída: toda consulta del pool falla (como con Postgres apagado o recién arrancando) y se descartan las cachés
  const caerBase = () => { instance.ctx.pool.query = async () => { throw ERROR_BASE(); }; invalidarCatalogos(); invalidarSitio(); };
  const levantarBase = () => { delete instance.ctx.pool.query; invalidarCatalogos(); invalidarSitio(); };

  before(async () => {
    tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'srcai-data-'));
    tmpSpa = await fs.mkdtemp(path.join(os.tmpdir(), 'srcai-spa-'));
    await fs.writeFile(path.join(tmpSpa, 'index.html'), CASCARA);
    await fs.writeFile(path.join(tmpSpa, 'seo-datos.json'), JSON.stringify(DATOS));
    // Sin prelanzamientoPorDefecto: el valor de producción (prendida si la base no responde)
    instance = await start({
      port: 0, host: '127.0.0.1', databaseUrl: DATABASE_URL, ipHashSalt: 'sal', siteUrl: 'https://sexyrose.test', dataDir: tmpData,
      storage: 'local', sitioSpaPath: path.join(tmpSpa, 'index.html'), log: () => {}, tareaPlanes: false, sendMail: async () => {},
      telegramToken: '', telegramChatId: '', mailgunApiKey: '',
    });
    BASE = `http://127.0.0.1:${instance.port}`;
    await instance.ready;
    // El sitio abierto (home provisoria apagada, guardada en la base) y una acompañante publicada en San Isidro
    await db.query("INSERT INTO ajustes (clave, valor) VALUES ('prelanzamiento', '{\"activo\": false}') ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado = now()");
    await db.query("DELETE FROM cuentas WHERE email LIKE 'zzcai-%'");
    const { rows } = await db.query('INSERT INTO cuentas (email, pass_hash) VALUES ($1, $2) RETURNING id', [`zzcai-${crypto.randomBytes(3).toString('hex')}@example.com`, 'x']);
    const id = rows[0].id; slug = `zzcai-${id.slice(0, 6)}`; nombre = 'Zz Caida';
    await db.query("INSERT INTO perfiles (cuenta_id, slug, datos, estado, verificacion, publicado_en) VALUES ($1, $2, $3, 'publicado', 'verificada', now())",
      [id, slug, JSON.stringify({ displayName: nombre, genero: 'mujer', fechaNacimiento: '1995-01-01', pais: 'argentina', provincia: 'provincia-de-buenos-aires', ciudad: 'san-isidro', bio: 'Hola' })]);
    await db.query('INSERT INTO fotos (cuenta_id, orden, clave, url, url_mini, ancho, alto) VALUES ($1, 0, $2, $3, $3, 800, 1000)', [id, `zzcai/${id}.jpg`, 'https://cdn.example/zzcai.jpg']);
    invalidarCatalogos(); invalidarSitio();
  });
  after(async () => {
    if (instance) { delete instance.ctx.pool.query; await instance.close(); }
    await db.query("DELETE FROM ajustes WHERE clave = 'prelanzamiento'");
    await db.query("DELETE FROM cuentas WHERE email LIKE 'zzcai-%'");
    await db.end();
    invalidarCatalogos(); invalidarSitio();
    await fs.rm(tmpData, { recursive: true, force: true });
    await fs.rm(tmpSpa, { recursive: true, force: true });
  });

  test('con la base entera: el perfil sale 200, indexable y con su título, sin Retry-After; la portada y el mapa también', async () => {
    let r = await get('/perfil/' + slug);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('retry-after'), null);
    assert.equal(r.headers.get('cache-control'), 'no-cache');
    const h = await r.text();
    assert.equal(titulo(h), `${nombre} en San Isidro`);
    assert.match(h, /<meta name="robots" content="index,follow">/);
    assert.match(h, /cascara-del-sitio/);
    for (const p of ['/', '/en/', '/pt/', '/argentina', '/argentina/san-isidro']) {
      r = await get(p);
      assert.equal(r.status, 200, p);
      assert.equal(r.headers.get('retry-after'), null, p);
    }
    r = await get('/sitemap.xml');
    assert.equal(r.status, 200);
    assert.ok((await r.text()).includes(`<loc>https://sexyrose.test/perfil/${slug}</loc>`));
  });

  test('con la base entera: un perfil, un lugar o una dirección que no existen siguen dando 404 con noindex', async () => {
    for (const p of ['/perfil/zzcai-no-existe', '/en/profile/zzcai-no-existe', '/argentina/zzcai-no-existe', '/argentina/zzcai-no-existe/hombres']) {
      const r = await get(p);
      assert.equal(r.status, 404, p);
      assert.equal(r.headers.get('x-robots-tag'), 'noindex', p);
      assert.equal(r.headers.get('retry-after'), null, p);
      assert.match(await r.text(), /<meta name="robots" content="noindex,follow">/, p);
    }
    // Una dirección que no es del sitio: la 404 de siempre del servidor
    assert.equal((await get('/zzcai-no-existe')).status, 404);
  });

  test('base caída: las páginas públicas salen con 503, Retry-After y sin caché, con la cáscara (nada de 404, noindex ni 302 a la portada)', async () => {
    caerBase();
    try {
      const paginas = ['/', '/en/', '/pt/', '/perfil/' + slug, '/perfil/zzcai-no-existe', '/en/profile/' + slug, '/argentina', '/argentina/san-isidro',
        '/pt/argentina/san-isidro', '/argentina/hombres', '/stars', '/swipe', '/cerca', '/shorts', '/links/' + slug];
      for (const p of paginas) {
        const r = await get(p);
        assert.equal(r.status, 503, p);
        assert.equal(r.headers.get('retry-after'), '300', p);
        assert.equal(r.headers.get('cache-control'), 'no-store', p);
        assert.equal(r.headers.get('location'), null, p);
        assert.match(r.headers.get('content-type'), /text\/html/, p);
        const h = await r.text();
        assert.match(h, /cascara-del-sitio/, p + ': la gente ve el sitio');
        assert.doesNotMatch(h, /<meta name="robots"/, p + ': sin etiquetas propias');
      }
      const head = await get('/perfil/' + slug, { method: 'HEAD' });
      assert.equal(head.status, 503);
      assert.equal(head.headers.get('retry-after'), '300');
    } finally { levantarBase(); }
  });

  test('base caída: las secciones privadas siguen con 200 y noindex (no hay nada que indexar)', async () => {
    caerBase();
    try {
      for (const p of ['/panel', '/panel/fotos', '/registro', '/ingresar', '/cuenta/verificar', '/favoritos', '/en/sign-up', '/pt/entrar', '/cliente/ingresar']) {
        const r = await get(p);
        assert.equal(r.status, 200, p);
        assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow', p);
        assert.equal(r.headers.get('retry-after'), null, p);
      }
    } finally { levantarBase(); }
  });

  test('base caída: /sitemap.xml da 503 con Retry-After (no el mapa parcial de la portada) y robots.txt sigue en 200', async () => {
    caerBase();
    try {
      const r = await get('/sitemap.xml');
      assert.equal(r.status, 503);
      assert.equal(r.headers.get('retry-after'), '300');
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.doesNotMatch(await r.text(), /<urlset|<loc>/);
      // robots.txt: siempre 200, con la base caída también
      const rb = await get('/robots.txt');
      assert.equal(rb.status, 200);
      assert.match(await rb.text(), /Sitemap: https:\/\/sexyrose\.test\/sitemap\.xml/);
    } finally { levantarBase(); }
  });

  test('cáscara vieja con JS en línea: también 503 con la base caída, 200 con la base entera', async () => {
    const archivo = path.join(tmpSpa, 'index.html');
    await fs.writeFile(archivo, CASCARA_VIEJA);
    try {
      let r = await get('/perfil/' + slug);
      assert.equal(r.status, 200);
      assert.match(await r.text(), /cascara-vieja/);
      caerBase();
      r = await get('/perfil/' + slug);
      assert.equal(r.status, 503);
      assert.equal(r.headers.get('retry-after'), '300');
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.match(await r.text(), /cascara-vieja/);
      assert.equal((await get('/panel')).status, 200);
      assert.equal((await get('/perfil/' + slug, { method: 'HEAD' })).status, 503);
    } finally { levantarBase(); await fs.writeFile(archivo, CASCARA); }
  });

  test('cuando la base vuelve todo queda normal: 200 sin Retry-After y el mapa completo (no quedó nada trabado de la caída)', async () => {
    caerBase();
    try {
      assert.equal((await get('/perfil/' + slug)).status, 503);
      assert.equal((await get('/sitemap.xml')).status, 503);
    } finally { levantarBase(); }
    let r = await get('/perfil/' + slug);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('retry-after'), null);
    assert.match(await r.text(), /<meta name="robots" content="index,follow">/);
    r = await get('/sitemap.xml');
    assert.equal(r.status, 200);
    assert.ok((await r.text()).includes(`/perfil/${slug}`));
    assert.equal((await get('/perfil/zzcai-no-existe')).status, 404);
  });

  test('SEO sin configurar (sin seo-datos.json) con la base entera: la cáscara tal cual con 200 y el mapa de las páginas legales; no es una caída', async () => {
    const datos = path.join(tmpSpa, 'seo-datos.json');
    await fs.rm(datos);
    try {
      let r = await get('/perfil/' + slug);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('retry-after'), null);
      const h = await r.text();
      assert.equal(titulo(h), 'SR', 'la cáscara sin etiquetas propias');
      assert.doesNotMatch(h, /<meta name="robots"/);
      r = await get('/sitemap.xml');
      assert.equal(r.status, 200);
      const xml = await r.text();
      assert.match(xml, /<urlset/);
      assert.doesNotMatch(xml, /perfil\//);
    } finally { await fs.writeFile(datos, JSON.stringify(DATOS)); invalidarSitio(); }
    assert.equal(titulo(await (await get('/perfil/' + slug)).text()), `${nombre} en San Isidro`);
  });
});
