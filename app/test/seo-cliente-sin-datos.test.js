// SEO del navegador sin datos (13/12/2026). mvp/src/seo.js marcaba noindex + 404 a todo lugar o perfil que no estaba en los
// datos del navegador, y cuando /api/sitio/estado fallaba (caída de la base, 5xx, 403 del CDN, una página de error con
// 200) los datos quedaban vacíos: Google veía /perfil/ariana, /perfil/delva y /argentina/monte-grande con noindex. Ahora,
// sin datos del sitio (HH.seoDatosOk() en false, lo define prod-sitio.js) el navegador no toca el <head> que mandó el
// servidor ni da nada por 404; con los datos, un lugar o perfil que de verdad no existe sigue siendo noindex + 404.
// No necesita base de datos:  node --test test/seo-cliente-sin-datos.test.js
import { beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(HERE, '..', '..', 'mvp', 'src');
const leer = (f) => fs.readFileSync(path.join(SRC, f), 'utf8');

// seo.js dentro de un "navegador" mínimo: un <head> que solo anota lo que se le agrega y un document que anota el título
function armar() {
  const oyentes = {}; const agregados = []; const registro = [];
  const doc = {
    head: { querySelector: () => null, querySelectorAll: () => [], appendChild: (el) => { agregados.push(el); } },
    documentElement: { set lang(v) { registro.push('lang=' + v); } },
    set title(v) { registro.push('title=' + v); },
    get title() { return 'título del servidor'; },
    createElement: () => { const el = { attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); }, remove() {} }; return el; },
    getElementById: () => null,
    addEventListener: (tipo, fn) => { (oyentes[tipo] = oyentes[tipo] || []).push(fn); },
  };
  const perfiles = [];
  const HH = {
    esc: (s) => String(s), icon: () => '', lang: 'es', ROUTING: 'hash', ui: {}, route() {}, current: { path: 'inicio' },
    settings: () => ({}), urlOf: (k) => '/' + k.split('.').join('/'),
    GENDER_PAGE: { key: 'hombres', gender: 'hombre' },
    countryBySlug: () => null, locBySlug: () => null, locByName: () => null, locPath: () => [], locSeoName: (l) => (l && l.name) || '', isActiveLoc: () => true,
    profileBySlug: (slug) => perfiles.find((p) => p.slug === slug),
    publishedProfiles: () => perfiles.filter((p) => p.publicado),
  };
  const ctx = vm.createContext({ HH, document: doc, console });
  vm.runInContext(leer('seo.js'), ctx);
  agregados.length = 0; // el <style> que agrega el módulo al cargarse
  const dibujar = (key) => { HH.current = { path: key }; registro.length = 0; agregados.length = 0; oyentes['hh:rendered'].forEach((f) => f()); };
  const robots = () => { const m = agregados.find((e) => e.attrs.name === 'robots'); return m ? m.attrs.content : null; };
  return { HH, perfiles, agregados, registro, dibujar, robots };
}

describe('mvp/src/seo.js: sin datos del sitio no baja a noindex ni a 404', () => {
  let T; let datos;
  beforeEach(() => { T = armar(); datos = true; T.HH.seoDatosOk = () => datos; });

  test('por defecto (MVP, demo y servidor de render) los datos siempre están', () => {
    assert.equal(armar().HH.seoDatosOk(), true);
  });

  test('sin datos: ni 404 ni noindex en perfiles, lugares ni portada, y el <head> del servidor no se toca', () => {
    datos = false;
    for (const key of ['perfil.ariana', 'perfil.delva', 'lugar.argentina.monte-grande', 'pais.argentina', 'lugar.argentina.monte-grande.hombres', 'inicio']) {
      const m = T.HH.seoMeta(key);
      assert.equal(m.sinDatos, true, key);
      assert.equal(m.status, 200, key);
      assert.doesNotMatch(m.robots, /noindex/, key);
      T.dibujar(key);
      assert.equal(T.HH.seoCurrent.sinDatos, true, key);
      assert.equal(T.HH.seoCurrent.status, 200, key);
      assert.deepEqual(T.registro, [], key + ': ni título ni idioma');
      assert.deepEqual(T.agregados, [], key + ': ni robots, ni canonical, ni hreflang, ni og:*, ni datos estructurados');
      assert.equal(T.robots(), null, key);
    }
  });

  test('con datos: un perfil que no existe es 404 con noindex', () => {
    const m = T.HH.seoMeta('perfil.ariana');
    assert.equal(m.sinDatos, undefined);
    assert.equal(m.status, 404);
    assert.equal(m.robots, 'noindex,follow');
    assert.equal(m.title, 'Perfil no encontrado | SexyRose');
    T.dibujar('perfil.ariana');
    assert.equal(T.robots(), 'noindex,follow');
    assert.ok(T.registro.includes('title=Perfil no encontrado | SexyRose'));
  });

  test('con datos: un lugar que no existe es 404 con noindex', () => {
    for (const key of ['lugar.argentina.monte-grande', 'pais.argentina', 'lugar.argentina.monte-grande.hombres']) {
      const m = T.HH.seoMeta(key);
      assert.equal(m.status, 404, key);
      assert.equal(m.robots, 'noindex,follow', key);
      T.dibujar(key);
      assert.equal(T.robots(), 'noindex,follow', key);
    }
  });

  test('con datos: un perfil publicado se indexa y uno sin publicar es 404 con noindex', () => {
    T.perfiles.push({ slug: 'ariana', displayName: 'Ariana', age: 28, city: 'Monte Grande', bio: 'Hola', photos: [], publicado: true });
    T.perfiles.push({ slug: 'delva', displayName: 'Delva', age: 30, city: 'Monte Grande', bio: 'Hola', photos: [], publicado: false });
    let m = T.HH.seoMeta('perfil.ariana');
    assert.equal(m.status, 200);
    assert.equal(m.robots, 'index,follow');
    assert.equal(m.title, 'Ariana, escort en Monte Grande | SexyRose');
    assert.equal(m.canonical, 'https://sexyrose.net/perfil/ariana');
    T.dibujar('perfil.ariana');
    assert.equal(T.robots(), 'index,follow');
    m = T.HH.seoMeta('perfil.delva');
    assert.equal(m.status, 404);
    assert.equal(m.robots, 'noindex,follow');
  });

  test('cuando los datos llegan, la página se vuelve a evaluar y sale como corresponde', () => {
    T.perfiles.push({ slug: 'ariana', displayName: 'Ariana', age: 28, city: 'Monte Grande', bio: 'Hola', photos: [], publicado: true });
    datos = false;
    T.dibujar('perfil.ariana');
    assert.equal(T.robots(), null);
    datos = true;
    T.dibujar('perfil.ariana');
    assert.equal(T.robots(), 'index,follow');
    assert.ok(T.registro.includes('title=Ariana, escort en Monte Grande | SexyRose'));
  });
});

describe('mvp/src/prod-sitio.js: cuándo el estado del sitio llegó bien (HH.seoDatosOk)', () => {
  const sitio = leer('prod-sitio.js');
  const ini = sitio.indexOf('HH.seoDatosOk = () => {');
  const fin = sitio.indexOf('\n  };', ini) + 5;
  const ok = (S) => { const ctx = vm.createContext({ HH: {}, S }); vm.runInContext(sitio.slice(ini, fin), ctx); return ctx.HH.seoDatosOk(); };
  const normal = () => ({ ahora: 'x', ajustes: { prelanzamiento: false }, ubicaciones: [{ id: 'argentina' }], perfiles: [{ slug: 'ariana' }], historias: [] });

  test('está la definición en prod-sitio.js', () => {
    assert.ok(ini > 0 && fin > ini, 'no encuentro HH.seoDatosOk en prod-sitio.js');
  });

  test('estado normal: sí', () => {
    assert.equal(ok({ estado: normal(), estadoErr: null }), true);
    assert.equal(ok({ estado: { ...normal(), perfiles: [] }, estadoErr: null }), true, 'con lugares y sin perfiles también');
  });

  test('no cargó: sin estado (todavía o nunca), con error (sin conexión, 403, 5xx, tiempo agotado) o vacío: no', () => {
    assert.equal(ok({ estado: null, estadoErr: null }), false, 'sin estado');
    assert.equal(ok({ estado: null, estadoErr: 'No hay conexión. Revisá internet y probá de nuevo.' }), false, 'sin conexión');
    assert.equal(ok({ estado: null, estadoErr: 'Error del servidor. Probá de nuevo en unos minutos.' }), false, '5xx');
    assert.equal(ok({ estado: normal(), estadoErr: 'Error del servidor. Probá de nuevo en unos minutos.' }), false, 'falló al refrescar: no se confía en lo viejo');
    assert.equal(ok({ estado: {}, estadoErr: null }), false, 'una página de error con 200 que no es JSON da {}');
    assert.equal(ok({ estado: { ajustes: {}, perfiles: [] }, estadoErr: null }), false, 'sin lugares');
    assert.equal(ok({ estado: { ubicaciones: [{ id: 'argentina' }] }, estadoErr: null }), false, 'sin perfiles');
    assert.equal(ok({ estado: { ubicaciones: [], perfiles: [], ajustes: {} }, estadoErr: null }), false, 'vacío (sin la home provisoria)');
    assert.equal(ok({ estado: [], estadoErr: null }), false);
  });

  test('home provisoria: el servidor manda el estado sin lugares ni perfiles a propósito y eso vale', () => {
    assert.equal(ok({ estado: { ajustes: { prelanzamiento: true }, ubicaciones: [], perfiles: [], historias: [] }, estadoErr: null }), true);
    assert.equal(ok({ estado: { ajustes: { prelanzamiento: false }, ubicaciones: [], perfiles: [], historias: [] }, estadoErr: null }), false);
  });

  test('el sitio carga prod-sitio.js después de seo.js (la definición pisa a la de por defecto)', () => {
    const build = leer('../build.py');
    const base = build.split("elif TARGET == 'sitio':")[0];
    const sitioTarget = build.split("elif TARGET == 'sitio':")[1].split('elif TARGET:')[0];
    assert.match(base, /JS_ORDER = \['core\.js'[^\]]*'seo\.js'/);
    assert.doesNotMatch(base, /prod-sitio\.js/);
    assert.match(sitioTarget, /\+ \['prod-sitio-errores\.js', 'graficos\.js', 'prod-sitio\.js'/);
  });
});
