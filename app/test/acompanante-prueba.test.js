// Acompañante de prueba y modo prueba (14/12/2026, pedido de Juan): "Con ese acompañante podré ir probando todas las funciones
// de la web, no hará falta que se vea en la web que visita la gente pero sí podré ver y probar todo. SOLO SE PODRÁ ACCEDER A
// ESE PERFIL DESDE EL ADMIN, NO CON LINK DIRECTO."
//   - El admin marca una cuenta como "de prueba" (Admin → Acompañantes → su ficha). Para el público no existe: ni listada, ni en el
//     mapa del sitio ni en los contadores, y su /perfil/<slug> responde igual que el de un perfil que no existe (404). Tampoco
//     por link directo.
//   - Desde la ficha, "Ver el sitio en modo prueba" pone en el navegador del admin una cookie firmada (HttpOnly, 12 horas). Con
//     ella ese navegador ve el sitio con las cuentas de prueba como si fueran públicas (todo noindex, sin caché compartida, sin
//     sumar visitas ni toques) y puede comprarles y pedirles, también con la home provisoria prendida.
//   - Sus ventas de contenido quedan marcadas "prueba" al crearse y fuera de los totales de Ventas y de Métricas.
// Mercado Pago está simulado (nunca se sale a la red).
//   DATABASE_URL=postgres://postgres@localhost:55432/<db> node --test test/acompanante-prueba.test.js
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { start } from '../server.js';
import { firmar } from '../lib/mercadopago.js';
import { createPlanes } from '../lib/planes.js';
import { invalidarCatalogos } from '../lib/catalogos.js';
import { invalidarSitio } from '../routes/sitio.js';
import { createModoPrueba, COOKIE_MODO_PRUEBA, MODO_PRUEBA_HORAS } from '../lib/modo-prueba.js';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.error('Falta DATABASE_URL.'); process.exit(1); }
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MVP = path.join(HERE, '..', '..', 'mvp', 'src');
const db = new pg.Pool({ connectionString: DATABASE_URL, max: 4 });
const A = '/panel-pruebas-acompanante-prueba-01';
const USER = 'admin-pr'; const PASS = 'clave-de-prueba-larga-pr-1';
const AUTH = 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64');
// La clave de la cookie sale de la contraseña del admin (y SECRETS_KEY, que el test deja vacía): lib/modo-prueba.js
const SECRETO = PASS + '\n';
const SITE = 'https://sexyrose.test';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const CUENTA_A = { id: '1111111111111111', nombre: 'Juan', clientId: '1111111111111111', clientSecret: 'secreto-app-a', webhookSecret: 'webhook-a' };
const UUID_NO_EXISTE = '00000000-0000-4000-8000-000000000000';
const NO_EXISTE = 'zzpr-no-existe';
const HORA = 3600 * 1000;
let instance; let BASE; let tmpData; let tmpSpa;
let normal; let prueba; // normal: publicada de siempre; prueba: la que se marca como de prueba
let planes;
let MODO = ''; // cookie del modo prueba tal como la pone el botón del admin ("sr_modo_prueba=<valor>")

// ---------- Mercado Pago simulado ----------
const MP = { codigos: new Map(), pagos: new Map(), prefs: [] };
const resp = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
async function mpFetch(url, opts = {}) {
  const u = new URL(url);
  const auth = (opts.headers && opts.headers.Authorization) || '';
  if (u.pathname === '/oauth/token') {
    const f = Object.fromEntries(new URLSearchParams(opts.body));
    const c = MP.codigos.get(f.code);
    if (f.client_id !== CUENTA_A.clientId || f.client_secret !== CUENTA_A.clientSecret || f.grant_type !== 'authorization_code' || !c) return resp(400, { error: 'invalid_grant' });
    MP.codigos.delete(f.code);
    return resp(200, { access_token: c.access, refresh_token: c.refresh, expires_in: 15552000, user_id: c.user, token_type: 'bearer' });
  }
  if (u.pathname === '/checkout/preferences') {
    MP.prefs.push({ auth, body: JSON.parse(opts.body) });
    return resp(201, { id: 'pref-' + MP.prefs.length, init_point: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=pref-' + MP.prefs.length });
  }
  const mPago = /^\/v1\/payments\/(\d+)$/.exec(u.pathname);
  if (mPago) {
    const p = MP.pagos.get(mPago[1]);
    if (!p) return resp(404, { message: 'not_found' });
    if (auth !== 'Bearer ' + p.token) return resp(401, { message: 'unauthorized' });
    return resp(200, p.pago);
  }
  return resp(404, { message: 'ruta simulada desconocida ' + u.pathname });
}

// ---------- Ayudas ----------
const ipAzar = () => '2001:db8::' + crypto.randomBytes(2).toString('hex');
// cookie: lo que manda el navegador en la cabecera Cookie ("a=1; b=2"); vacío = navegador sin cookies
const get = (p, { headers = {}, cookie = '' } = {}) => fetch(BASE + p, { redirect: 'manual', headers: { 'user-agent': UA, 'cf-connecting-ip': ipAzar(), ...(cookie ? { cookie } : {}), ...headers } });
const admin = (method, p, body, { auth = AUTH, csrf = true } = {}) => fetch(BASE + A + '/api' + p, {
  method, body: body === undefined ? undefined : JSON.stringify(body),
  headers: { ...(auth ? { authorization: auth } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', ...(csrf ? { 'x-sr-admin': '1', origin: BASE } : {}) } : {}) },
});
const marcar = (id, valor) => admin('POST', `/acompanantes/${id}/prueba`, { prueba: valor });
const estado = async (cookie = '', url = '/api/sitio/estado') => { const r = await get(url, { cookie }); assert.equal(r.status, 200, url); return r.json(); };
const pagina = async (p, cookie = '') => {
  const r = await get(p, { cookie });
  return { status: r.status, html: await r.text(), xrobots: r.headers.get('x-robots-tag'), cache: r.headers.get('cache-control'), location: r.headers.get('location') };
};
const robotsDe = (html) => (/<meta name="robots" content="([^"]*)">/.exec(html) || [])[1];
const htmlTag = (html) => (/<html[^>]*>/.exec(html) || [''])[0];
const preloadDe = (html) => (/<link rel="preload" href="([^"]*)" as="fetch"/.exec(html) || [])[1];
const cta = (id, p, opts = {}) => fetch(BASE + '/api/cuenta' + p, { redirect: 'manual', ...opts, headers: { 'x-test-cuenta': id, ...(opts.headers || {}) } });
const ctaPost = (id, p, body) => cta(id, p, { method: 'POST', body: JSON.stringify(body ?? {}), headers: { 'content-type': 'application/json', 'x-sr': '1', origin: BASE } });
let CLI = null;
async function crearCliente() {
  const u = 'zzprcli' + crypto.randomBytes(4).toString('hex');
  const { rows } = await db.query(
    `INSERT INTO clientes (usuario, usuario_norm, email, pass_hash, acepto_terminos, mayor_edad_declarada, email_verificado)
     VALUES ($1, $1, $2, 'x', now(), true, now()) RETURNING id`, [u, u + '@example.com']);
  const token = crypto.randomBytes(32).toString('base64url');
  await db.query("INSERT INTO sesiones_clientes (token_hash, cliente_id, expira) VALUES ($1, $2, now() + interval '1 day')",
    [crypto.createHash('sha256').update(token).digest(), rows[0].id]);
  return { id: rows[0].id, cookie: 'sr_cliente=' + token };
}
// Pedidos del cliente a la API pública; modo = cookie del modo prueba ("sr_modo_prueba=...") o ''
const pub = (p, opts = {}, modo = '') => fetch(BASE + '/api' + p, { ...opts, headers: { ...(opts.headers || {}), cookie: CLI.cookie + (modo ? '; ' + modo : '') } });
const pubPost = (p, body, modo = '') => pub(p, { method: 'POST', body: JSON.stringify(body ?? {}), headers: { 'content-type': 'application/json', 'x-sr': '1', origin: BASE, 'cf-connecting-ip': ipAzar() } }, modo);
const ventaDe = async (token) => (await db.query('SELECT * FROM ventas_contenido WHERE token = $1', [token])).rows[0];
// Lo que se compara entre "una cuenta de prueba" y "una que no existe": estado, cuerpo y las cabeceras que importan
const snap = async (r) => ({ status: r.status, body: await r.text(), tipo: r.headers.get('content-type'), cache: r.headers.get('cache-control'), robots: r.headers.get('x-robots-tag'), etag: r.headers.get('etag') });
async function iguales(a, b, msg) {
  const [x, y] = [await snap(a), await snap(b)];
  assert.deepEqual(x, y, msg);
  return x;
}
// Cookie que pone el botón del admin: la respuesta real de POST /acompanantes/:id/modo-prueba
async function prenderModoPrueba(id) {
  const r = await admin('POST', `/acompanantes/${id}/modo-prueba`, {});
  assert.equal(r.status, 200, await r.clone().text());
  const sc = r.headers.getSetCookie();
  assert.equal(sc.length, 1);
  return { respuesta: r, setCookie: sc[0], cookie: sc[0].split(';')[0] };
}
// Cookie con el valor que se quiera, firmado o no por este servidor
const conValor = (v) => `${COOKIE_MODO_PRUEBA}=${v}`;
const fabrica = (opts = {}) => createModoPrueba({ secreto: SECRETO, secure: true, ...opts });
// Contadores de tráfico
const evento = (perfil, tipo, cookie = '') => fetch(BASE + '/api/sitio/evento', {
  method: 'POST', body: JSON.stringify({ tipo, perfil }),
  headers: { 'content-type': 'application/json', 'x-sr': '1', origin: BASE, 'user-agent': UA, 'cf-connecting-ip': ipAzar(), ...(cookie ? { cookie } : {}) },
});
const vistasPerfil = async (id) => Number((await db.query('SELECT COALESCE(sum(vistas + whatsapp + telegram), 0)::int AS n FROM metricas_perfil_dia WHERE cuenta_id = $1', [id])).rows[0].n);
const vistasSitio = async () => Number((await db.query('SELECT COALESCE(sum(vistas), 0)::int AS n FROM metricas_sitio_dia')).rows[0].n);
// res falso de Express (solo append) para probar el módulo suelto
const resFalso = () => { const h = []; return { h, append: (k, v) => h.push([k, v]) }; };

let nCuentas = 0;
async function acompanante(nombre, { ubic = { pais: 'argentina', provincia: 'provincia-de-cordoba', ciudad: 'cordoba' }, plan = 'S' } = {}) {
  const email = `zzpr-${nombre.toLowerCase()}-${nCuentas++}-${crypto.randomBytes(3).toString('hex')}@example.com`;
  const { rows } = await db.query("INSERT INTO cuentas (email, pass_hash, email_verificado) VALUES ($1, 'x', now()) RETURNING id", [email]);
  const id = rows[0].id; const slug = `zzpr-${nombre.toLowerCase()}-${id.slice(0, 6)}`;
  const datos = { displayName: 'Zz ' + nombre, genero: 'mujer', fechaNacimiento: '1996-05-01', ...ubic, whatsapp: '+5491122223333' };
  await db.query("INSERT INTO perfiles (cuenta_id, slug, datos, estado, verificacion, publicado_en) VALUES ($1, $2, $3, 'publicado', 'verificada', now())", [id, slug, JSON.stringify(datos)]);
  await db.query('INSERT INTO fotos (cuenta_id, orden, clave, url, url_mini, ancho, alto) VALUES ($1, 0, $2, $3, $3, 800, 1000)', [id, `zzpr/${id}/0.jpg`, `https://cdn.example/zzpr/${id}/0.jpg`]);
  if (plan !== 'E') await db.query("INSERT INTO suscripciones (cuenta_id, plan, periodo, desde, hasta) VALUES ($1, $2, 'manual', now() - interval '1 hour', now() + interval '30 days')", [id, plan]);
  return { id, slug, email };
}
async function conectar(v, user) {
  const r = await ctaPost(v.id, '/contenido/mp/conectar');
  assert.equal(r.status, 200, await r.clone().text());
  const st = new URL((await r.json()).url).searchParams.get('state');
  const access = `AT-${v.id.slice(0, 6)}-${crypto.randomBytes(3).toString('hex')}`; const code = 'code-' + crypto.randomBytes(4).toString('hex');
  MP.codigos.set(code, { access, refresh: 'RT-' + crypto.randomBytes(4).toString('hex'), user });
  const cb = await cta(v.id, `/contenido/mp/callback?code=${code}&state=${st}`);
  assert.equal(cb.status, 303); assert.equal(cb.headers.get('location'), '/panel/contenido?mp=ok');
  return access;
}
async function crearPack(v, precio) {
  const r = await ctaPost(v.id, '/contenido/items', { titulo: 'Pack de fotos', descripcion: 'Diez fotos', precio, link: 'https://drive.example.com/carpeta/abc' });
  assert.equal(r.status, 201, await r.clone().text());
  return (await r.json()).item;
}
let nPagos = 9000;
// Compra el pack con la sesión del cliente (con el modo prueba si se pasa) y aprueba el pago con la notificación firmada de
// Mercado Pago, que llega sin ninguna cookie: es de servidor a servidor
async function comprarYAprobar(access, it, precio, modo = '') {
  const r = await pubPost(`/sitio/contenido/${it.id}/comprar`, {}, modo);
  assert.equal(r.status, 200, await r.clone().text());
  const { token } = await r.json();
  const venta = await ventaDe(token);
  const pagoId = String(++nPagos);
  MP.pagos.set(pagoId, { token: access, pago: { id: Number(pagoId), status: 'approved', external_reference: venta.id, transaction_amount: precio, currency_id: 'ARS' } });
  const ts = String(Math.floor(Date.now() / 1000)); const requestId = crypto.randomUUID();
  const w = await fetch(`${BASE}/api/mp/webhook?venta=${venta.id}&data.id=${pagoId}&type=payment&source_news=webhooks`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-request-id': requestId, 'x-signature': `ts=${ts},v1=${firmar(CUENTA_A.webhookSecret, { dataId: pagoId, requestId, ts })}` },
    body: JSON.stringify({ action: 'payment.created', type: 'payment', data: { id: pagoId } }),
  });
  assert.equal(w.status, 200); assert.equal((await w.json()).resultado, 'aprobada');
  return ventaDe(token);
}
// Totales de Admin → Ventas de contenido y de Admin → Métricas (últimos 30 días)
async function totales() {
  const v = await (await admin('GET', '/contenido/ventas')).json();
  const m = await (await admin('GET', '/metricas?periodo=30d')).json();
  return {
    admin: { ventas: v.totales.ventas, monto: Number(v.totales.monto.centavos), comision: Number(v.totales.comision.centavos), items: v.items },
    metricas: { ventas: m.ingresos.contenido.ventas.total, monto: m.ingresos.contenido.monto.total, packs: m.interesados.packs.total },
  };
}
const publicasSql = async (conPrueba) => (await db.query(
  `SELECT count(*)::int AS n FROM perfiles p JOIN cuentas c ON c.id = p.cuenta_id
    WHERE p.estado = 'publicado' AND NOT p.oculto AND c.estado = 'activa' ${conPrueba ? '' : 'AND NOT p.prueba'}`)).rows[0].n;
const limpiar = async () => {
  await db.query("DELETE FROM cuentas WHERE email LIKE 'zzpr-%'");
  await db.query("DELETE FROM clientes WHERE email LIKE 'zzprcli%'");
  await db.query("DELETE FROM ubicaciones WHERE id IN ('zzpr-ciudad', 'zzpr-prov', 'zzpr-pais')");
  invalidarCatalogos(); invalidarSitio();
};
const sinPrueba = (e) => !JSON.stringify(e).includes(prueba.slug) && !JSON.stringify(e).includes(prueba.id);

before(async () => {
  tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'srpr-data-'));
  tmpSpa = await fs.mkdtemp(path.join(os.tmpdir(), 'srpr-spa-'));
  await fs.mkdir(path.join(tmpSpa, 'assets'));
  // Cáscara como la de build-sitio.py: con el pedido de datos adelantado (preload) del estado
  await fs.writeFile(path.join(tmpSpa, 'index.html'), '<!doctype html><html lang="es-AR"><head><title>SR</title><meta name="description" content="x"><!--SR:SEO--><!--SR:PRECONNECT-->\n<link rel="preload" href="/api/sitio/estado" as="fetch" crossorigin="anonymous">\n</head><body><main id="app"></main></body></html>');
  const tpl = Object.fromEntries(['es', 'en', 'pt'].map((l) => [l, Object.fromEntries(['country', 'place', 'countryMen', 'placeMen', 'profile'].map((k) => [k, { title: k + ' {lugar}', description: k }]))]));
  await fs.writeFile(path.join(tmpSpa, 'seo-datos.json'), JSON.stringify({ defaults: { siteUrl: SITE, minProfiles: 1, home: Object.fromEntries(['es', 'en', 'pt'].map((l) => [l, { title: 'Inicio', description: 'd' }])), tpl }, lugares: {}, dict: {} }));
  process.env.SITIO_SPA_PATH = path.join(tmpSpa, 'index.html');
  instance = await start({
    prelanzamientoPorDefecto: false, secretsKey: '',
    port: 0, host: '127.0.0.1', databaseUrl: DATABASE_URL, adminPath: A, adminUser: USER, adminPassword: PASS,
    ipHashSalt: 'sal', siteUrl: SITE, dataDir: tmpData, log: () => {}, tareaPlanes: false, tareaContenido: false, tareaCotizacion: false,
    sendMail: async () => {}, mpCuentas: [CUENTA_A], mpFetch,
    requireCuenta: (req, res, next) => { const id = req.get('x-test-cuenta'); if (!id) return res.status(401).json({ error: 'Iniciá sesión.' }); req.cuenta = { id }; next(); },
  });
  BASE = `http://127.0.0.1:${instance.port}`;
  await instance.ready;
  planes = createPlanes({ pool: db });
  await limpiar();
  await db.query("DELETE FROM ajustes WHERE clave IN ('venta_contenido', 'comision')");
  // Lugares que solo usa la acompañante de prueba: no tienen que viajar al sitio mientras esté marcada
  await db.query("INSERT INTO ubicaciones (id, nombre, tipo, padre) VALUES ('zzpr-pais', 'Zzpr País', 'pais', NULL)");
  await db.query("INSERT INTO ubicaciones (id, nombre, tipo, padre) VALUES ('zzpr-prov', 'Zzpr Provincia', 'provincia', 'zzpr-pais')");
  await db.query("INSERT INTO ubicaciones (id, nombre, tipo, padre) VALUES ('zzpr-ciudad', 'Zzpr Ciudad', 'ciudad', 'zzpr-prov')");
  invalidarCatalogos();
  assert.equal((await admin('PUT', '/ajustes/prelanzamiento', { valor: { activo: false } })).status, 200);
  normal = await acompanante('Normal');
  prueba = await acompanante('Vendedora', { ubic: { pais: 'zzpr-pais', provincia: 'zzpr-prov', ciudad: 'zzpr-ciudad' } });
  // La de prueba tiene historia y destacada: tampoco tienen que salir en el sitio
  await db.query("INSERT INTO historias (cuenta_id, url, estado, expira) VALUES ($1, 'https://cdn.example/zzpr/h.jpg', 'listo', now() + interval '10 hours')", [prueba.id]);
  const { rows: d } = await db.query("INSERT INTO destacadas (cuenta_id, titulo) VALUES ($1, 'Viajes') RETURNING id", [prueba.id]);
  await db.query("INSERT INTO destacada_items (destacada_id, cuenta_id, tipo, estado, url) VALUES ($1, $2, 'foto', 'listo', 'https://cdn.example/zzpr/d.jpg')", [d[0].id, prueba.id]);
  await db.query("INSERT INTO historias (cuenta_id, url, estado, expira) VALUES ($1, 'https://cdn.example/zzpr/hn.jpg', 'listo', now() + interval '10 hours')", [normal.id]);
  CLI = await crearCliente();
  invalidarSitio();
});
after(async () => {
  await instance?.close();
  delete process.env.SITIO_SPA_PATH;
  await db.query("DELETE FROM ajustes WHERE clave IN ('prelanzamiento', 'venta_contenido')");
  await limpiar();
  await db.end();
  if (tmpData) await fs.rm(tmpData, { recursive: true, force: true });
  if (tmpSpa) await fs.rm(tmpSpa, { recursive: true, force: true });
});

describe('la marca', () => {
  test('la migración agrega perfiles.prueba y ventas_contenido.prueba (boolean, no nulo, falso por defecto) y se puede volver a aplicar', async () => {
    const { rows } = await db.query(
      `SELECT table_name, data_type, is_nullable, column_default FROM information_schema.columns
        WHERE column_name = 'prueba' AND table_name IN ('perfiles', 'ventas_contenido') ORDER BY table_name`);
    assert.deepEqual(rows.map((r) => [r.table_name, r.data_type, r.is_nullable, r.column_default]), [['perfiles', 'boolean', 'NO', 'false'], ['ventas_contenido', 'boolean', 'NO', 'false']]);
    const sql = await fs.readFile(path.join(HERE, '..', 'db', '390-acompanante-prueba.sql'), 'utf8');
    await db.query(sql); await db.query(sql); // idempotente: se aplica en cada arranque
    assert.equal((await db.query('SELECT prueba FROM perfiles WHERE cuenta_id = $1', [normal.id])).rows[0].prueba, false);
  });

  test('antes de marcarla, su perfil se ve como el de cualquiera (estado, API, página y buscadores)', async () => {
    const e = await estado();
    const p = e.perfiles.find((x) => x.slug === prueba.slug);
    assert.ok(p, 'sin marcar, está en el estado del sitio');
    assert.ok(e.historias.some((h) => h.cuentaId === prueba.id));
    assert.ok(e.ubicaciones.some((u) => u.id === 'zzpr-ciudad'));
    assert.ok(p.destacadas && p.destacadas.length === 1);
    assert.equal((await get('/api/sitio/perfil/' + prueba.slug)).status, 200);
    const pg = await pagina('/perfil/' + prueba.slug);
    assert.equal(pg.status, 200); assert.equal(robotsDe(pg.html), 'index,follow'); assert.equal(pg.xrobots, null); assert.equal(pg.cache, 'no-cache');
  });

  test('el admin la marca con POST /acompanantes/:id/prueba: pide sesión de admin, mismo origen y un booleano', async () => {
    assert.equal((await admin('POST', `/acompanantes/${prueba.id}/prueba`, { prueba: true }, { auth: null })).status, 401);
    assert.equal((await admin('POST', `/acompanantes/${prueba.id}/prueba`, { prueba: true }, { csrf: false })).status, 403);
    for (const malo of [{}, { prueba: 'si' }, { prueba: 1 }, { prueba: null }, { prueba: 'true' }]) {
      const r = await marcar(prueba.id, malo.prueba);
      assert.equal(r.status, 400, JSON.stringify(malo)); assert.match((await r.json()).error, /prueba/);
    }
    assert.equal((await admin('POST', `/acompanantes/${prueba.id}/prueba`, {})).status, 400);
    assert.equal((await marcar(UUID_NO_EXISTE, true)).status, 404);
    assert.equal((await marcar('no-es-un-id', true)).status, 404);
    assert.equal((await db.query('SELECT prueba FROM perfiles WHERE cuenta_id = $1', [prueba.id])).rows[0].prueba, false, 'los pedidos inválidos no cambian nada');
    const r = await marcar(prueba.id, true);
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true, prueba: true });
    assert.equal((await db.query('SELECT prueba FROM perfiles WHERE cuenta_id = $1', [prueba.id])).rows[0].prueba, true);
    assert.equal((await marcar(prueba.id, true)).status, 200, 'marcarla dos veces es lo mismo');
  });

  test('la lista y la ficha del admin muestran la marca', async () => {
    const lista = await (await admin('GET', '/acompanantes?q=zzpr-')).json();
    const dePrueba = lista.items.find((x) => x.cuentaId === prueba.id); const dePie = lista.items.find((x) => x.cuentaId === normal.id);
    assert.equal(dePrueba.prueba, true); assert.equal(dePie.prueba, false);
    const ficha = await (await admin('GET', '/acompanantes/' + prueba.id)).json();
    assert.equal(ficha.perfil.prueba, true);
    assert.equal((await (await admin('GET', '/acompanantes/' + normal.id)).json()).perfil.prueba, false);
  });
});

describe('sin el modo prueba, una cuenta de prueba no existe para nadie', () => {
  test('el estado del sitio no la trae: ni perfil, ni historias, ni destacadas, ni los lugares que solo ella usa', async () => {
    const e = await estado();
    assert.ok(e.perfiles.some((x) => x.slug === normal.slug), 'la normal sigue');
    assert.ok(!e.perfiles.some((x) => x.slug === prueba.slug));
    assert.ok(!e.historias.some((h) => h.cuentaId === prueba.id));
    assert.ok(e.historias.some((h) => h.cuentaId === normal.id));
    assert.ok(!e.ubicaciones.some((u) => /^zzpr-/.test(u.id)));
    const txt = JSON.stringify(e);
    assert.ok(!txt.includes(prueba.slug) && !txt.includes(prueba.id) && !txt.includes('cdn.example/zzpr/h.jpg') && !txt.includes('cdn.example/zzpr/d.jpg'), 'nada de ella viaja al navegador');
    assert.ok(txt.includes(normal.slug));
  });

  test('GET /api/sitio/perfil/<slug> da 404 igual que un perfil que no existe (no hay link directo)', async () => {
    const s = await iguales(await get('/api/sitio/perfil/' + prueba.slug), await get('/api/sitio/perfil/' + NO_EXISTE), 'mismo 404');
    assert.equal(s.status, 404); assert.deepEqual(JSON.parse(s.body), { ok: false, error: 'Perfil no encontrado.' });
    assert.equal((await get('/api/sitio/perfil/' + normal.slug)).status, 200, 'la normal sí');
  });

  test('/perfil/<slug>, /en/profile/<slug> y /pt/perfil/<slug> responden igual que un perfil que no existe: 404, mismo cuerpo, noindex', async () => {
    for (const pre of ['/perfil/', '/en/profile/', '/pt/perfil/']) {
      const s = await iguales(await get(pre + prueba.slug), await get(pre + NO_EXISTE), pre);
      assert.equal(s.status, 404, pre); assert.equal(s.robots, 'noindex', pre); assert.equal(robotsDe(s.body), 'noindex,follow', pre);
      assert.ok(!s.body.includes(prueba.slug) && !s.body.includes('Zz Vendedora'), 'la página no trae nada de ella: ' + pre);
      assert.ok(!/data-modo-prueba/.test(s.body), pre);
    }
    assert.equal((await pagina('/perfil/' + normal.slug)).status, 200, 'la normal sí');
  });

  test('/links/<slug> no la reconoce (el servidor no sabe de ese nombre: la misma página que para cualquier otro) y una página de lugar que solo usa ella no existe', async () => {
    const a = await snap(await get('/links/' + prueba.slug)); const b = await snap(await get('/links/' + NO_EXISTE));
    const sinNombre = (s, nombre) => ({ ...s, body: s.body.split(nombre).join('X'), etag: null });
    assert.deepEqual(sinNombre(a, prueba.slug), sinNombre(b, NO_EXISTE));
    assert.ok(!a.body.includes('Zz Vendedora'));
    const e = await estado();
    assert.ok(!JSON.stringify(e).includes(prueba.slug), 'y los datos que la página pide a /api/sitio/estado no la traen');
    const pg = await pagina('/zzpr-pais');
    assert.equal(pg.status, 404); assert.match(pg.xrobots || '', /noindex/);
  });

  test('el mapa del sitio no la lista (y sí a la normal, en los tres idiomas)', async () => {
    const r = await get('/sitemap.xml');
    assert.equal(r.status, 200);
    const xml = await r.text();
    assert.ok(!xml.includes(prueba.slug));
    for (const u of [`/perfil/${normal.slug}`, `/en/profile/${normal.slug}`, `/pt/perfil/${normal.slug}`]) assert.ok(xml.includes(SITE + u), u);
  });

  test('los contadores públicos y de admin no la cuentan: perfiles publicados de Ajustes, Métricas, por plan y cupo del Destacado', async () => {
    const sin = await publicasSql(false); const con = await publicasSql(true);
    assert.equal(con, sin + 1, 'el contraste: sin la marca contaría una más');
    const aj = await (await admin('GET', '/ajustes')).json();
    assert.equal(aj.prelanzamiento.publicados, sin);
    const m = await (await admin('GET', '/metricas?periodo=30d')).json();
    assert.equal(m.acompanantes.ahora.publicadas, sin);
    assert.equal(Object.values(m.acompanantes.porPlan).reduce((a, b) => a + b, 0), sin);
    // Cupo del Destacado de una provincia: cuenta los perfiles que se ven, no los de prueba
    const a1 = await acompanante('Cupo1', { ubic: { provincia: 'zzpr-cupo' }, plan: 'C' });
    const a2 = await acompanante('Cupo2', { ubic: { provincia: 'zzpr-cupo' }, plan: 'C' });
    try {
      assert.equal((await planes.cupoDestacado('C', 'zzpr-cupo')).activos, 2);
      await db.query('UPDATE perfiles SET prueba = true WHERE cuenta_id = $1', [a2.id]);
      assert.equal((await planes.cupoDestacado('C', 'zzpr-cupo')).activos, 1);
    } finally {
      await db.query('DELETE FROM cuentas WHERE id = ANY($1)', [[a1.id, a2.id]]);
      invalidarSitio();
    }
  });

  test('las visitas y los toques sobre su perfil dan 404 como a uno que no existe y no suman; los de la normal sí', async () => {
    const antes = { p: await vistasPerfil(prueba.id), n: await vistasPerfil(normal.id), s: await vistasSitio() };
    for (const tipo of ['vista', 'whatsapp', 'telegram']) {
      const s = await iguales(await evento(prueba.slug, tipo), await evento(NO_EXISTE, tipo), tipo);
      assert.equal(s.status, 404, tipo);
    }
    assert.equal(await vistasPerfil(prueba.id), antes.p); assert.equal(await vistasSitio(), antes.s);
    assert.equal((await evento(normal.slug, 'vista')).status, 204);
    assert.equal(await vistasPerfil(normal.id), antes.n + 1); assert.equal(await vistasSitio(), antes.s + 1);
  });

  test('el estado del modo prueba no existe sin la cookie: 404 como cualquier otra dirección que no existe', async () => {
    const s = await iguales(await get('/api/sitio/estado-prueba'), await get('/api/sitio/zzpr-no-existe'), '/api/sitio/estado-prueba');
    assert.equal(s.status, 404);
    assert.ok(!s.body.includes(prueba.slug));
  });
});

describe('la cookie del modo prueba: solo la pone el admin y no se puede falsificar', () => {
  test('POST /acompanantes/:id/modo-prueba pide sesión de admin, la cabecera del panel y mismo origen; si falla, no pone ninguna cookie', async () => {
    const url = BASE + A + `/api/acompanantes/${prueba.id}/modo-prueba`;
    const base = { method: 'POST', body: '{}' };
    const intentos = [
      [await admin('POST', `/acompanantes/${prueba.id}/modo-prueba`, {}, { auth: null }), 401],
      [await admin('POST', `/acompanantes/${prueba.id}/modo-prueba`, {}, { auth: 'Basic ' + Buffer.from(`${USER}:otra-clave-larga-mala`).toString('base64') }), 401],
      [await admin('POST', `/acompanantes/${prueba.id}/modo-prueba`, {}, { csrf: false }), 403],
      // desde otro origen (un sitio ajeno que le pega al admin con su sesión)
      [await fetch(url, { ...base, headers: { authorization: AUTH, 'content-type': 'application/json', 'x-sr-admin': '1', origin: 'https://sitio-ajeno.example' } }), 403],
      [await fetch(url, { ...base, headers: { authorization: AUTH, 'content-type': 'text/plain', 'x-sr-admin': '1', origin: BASE } }), 403],
    ];
    for (const [r, status] of intentos) { assert.equal(r.status, status); assert.deepEqual(r.headers.getSetCookie(), []); }
    // El sitio no tiene ninguna forma de prenderlo (ni el admin sin su dirección secreta)
    for (const p of [`/api/acompanantes/${prueba.id}/modo-prueba`, '/api/sitio/modo-prueba', '/api/sitio/modo-prueba/entrar', `/api/sitio/modo-prueba/${prueba.slug}`]) {
      for (const m of ['GET', 'POST']) {
        const r = await fetch(BASE + p, { method: m, body: m === 'POST' ? '{}' : undefined, headers: { authorization: AUTH, 'content-type': 'application/json', 'x-sr': '1', 'x-sr-admin': '1', origin: BASE, 'user-agent': UA, 'cf-connecting-ip': ipAzar() } });
        assert.ok(r.status >= 400, m + ' ' + p); assert.deepEqual(r.headers.getSetCookie(), [], m + ' ' + p);
      }
    }
  });

  test('solo para una cuenta marcada como de prueba: 404 si no existe, 409 si no es de prueba', async () => {
    for (const id of [UUID_NO_EXISTE, 'no-es-un-id']) {
      const r = await admin('POST', `/acompanantes/${id}/modo-prueba`, {});
      assert.equal(r.status, 404, id); assert.deepEqual(r.headers.getSetCookie(), []);
    }
    const r = await admin('POST', `/acompanantes/${normal.id}/modo-prueba`, {});
    assert.equal(r.status, 409); assert.match((await r.json()).error, /de prueba/); assert.deepEqual(r.headers.getSetCookie(), []);
  });

  test('la cookie es firmada, HttpOnly, SameSite=Lax, Secure (el sitio es https), de todo el sitio y dura 12 horas', async () => {
    const antes = Date.now();
    const { respuesta, setCookie, cookie } = await prenderModoPrueba(prueba.id);
    MODO = cookie;
    const j = await respuesta.json();
    assert.equal(j.ok, true); assert.equal(j.url, '/');
    assert.ok(Math.abs(new Date(j.vence).getTime() - (antes + 12 * HORA)) < 60 * 1000, 'vence en 12 horas');
    const [par, ...attrs] = setCookie.split('; ');
    assert.match(par, new RegExp(`^${COOKIE_MODO_PRUEBA}=1\\.\\d{10}\\.[A-Za-z0-9_-]{43}$`));
    assert.deepEqual(attrs.sort(), ['HttpOnly', 'Max-Age=43200', 'Path=/', 'SameSite=Lax', 'Secure']);
    assert.equal(respuesta.headers.get('cache-control'), 'no-store');
    assert.equal(MODO_PRUEBA_HORAS, 12);
    // La firma la hace el servidor con su clave: este módulo, con la misma clave, la reconoce; con otra, no
    const valor = par.split('=')[1];
    assert.equal(fabrica().valido(valor), true);
    assert.equal(createModoPrueba({ secreto: SECRETO + 'x' }).valido(valor), false);
    assert.equal(createModoPrueba({ secreto: 'otra-clave-cualquiera' }).valido(valor), false);
    // Y el servidor la acepta
    assert.equal((await get('/api/sitio/estado-prueba', { cookie: MODO })).status, 200);
  });

  test('una cookie falsificada, alterada, vencida, de otra clave o por más de 12 horas no sirve: todo sigue siendo 404', async () => {
    const buena = MODO.split('=')[1];
    const [v, exp, firma] = buena.split('.');
    const otraFirma = firma.slice(0, -1) + (firma.endsWith('A') ? 'B' : 'A');
    const malas = {
      'vacía': '', 'un número': '1', 'texto cualquiera': 'si', 'sin firma': `1.${exp}`, 'firma de otro largo': `${v}.${exp}.${firma.slice(1)}`,
      'firma alterada': `${v}.${exp}.${otraFirma}`, 'vencimiento alterado (más tarde)': `${v}.${Number(exp) + 3600}.${firma}`,
      'vencimiento alterado (otro valor)': `${v}.1999999999.${firma}`, 'versión que no existe': `2.${exp}.${firma}`,
      'firmada con otra clave': createModoPrueba({ secreto: 'otra-clave-del-que-quiere-entrar' }).token(),
      'firmada con la contraseña del admin sola': createModoPrueba({ secreto: PASS }).token(),
      'vencida': fabrica({ ahora: () => Date.now() - 13 * HORA }).token(),
      'recién vencida': fabrica({ ahora: () => Date.now() - 12 * HORA - 5000 }).token(),
      'por más de 12 horas': fabrica({ ahora: () => Date.now() + 6 * HORA }).token(),
      'la cookie repetida': buena + buena, 'muy larga': 'a'.repeat(4000), 'con el nombre adelante': `${COOKIE_MODO_PRUEBA}=${buena}`,
    };
    for (const [nombre, valor] of Object.entries(malas)) {
      const c = conValor(valor);
      assert.equal((await get('/api/sitio/estado-prueba', { cookie: c })).status, 404, nombre);
      assert.equal((await get('/api/sitio/perfil/' + prueba.slug, { cookie: c })).status, 404, nombre);
      const pg = await pagina('/perfil/' + prueba.slug, c);
      assert.equal(pg.status, 404, nombre); assert.ok(!/data-modo-prueba/.test(pg.html), nombre); assert.equal(pg.cache, 'no-cache', nombre);
      assert.equal((await evento(prueba.slug, 'vista', c)).status, 404, nombre);
    }
    // El contraste: la buena sí, y también con otras cookies al lado; si el nombre está repetido, vale el primero
    assert.equal((await get('/api/sitio/estado-prueba', { cookie: `x=1; ${MODO}; sr_cliente=abc` })).status, 200);
    assert.equal((await get('/api/sitio/estado-prueba', { cookie: `${conValor('basura')}; ${MODO}` })).status, 404);
  });

  test('módulo: la clave sale del servidor, el vencimiento es exacto y sin clave no hay modo prueba', () => {
    // Sin secreto (admin sin habilitar): no hay modo prueba
    const sin = createModoPrueba({ secreto: '' });
    assert.equal(sin.habilitado, false);
    assert.throws(() => sin.token(), /deshabilitado/);
    assert.equal(sin.valido('1.9999999999.' + 'A'.repeat(43)), false);
    assert.equal(sin.activo({ headers: { cookie: conValor('1.9999999999.' + 'A'.repeat(43)) } }), false);
    assert.equal(sin.activo({ headers: {} }), false); assert.equal(sin.activo(null), false);
    // Vencimiento al segundo, con un reloj propio
    let t = 1_800_000_000_000;
    const m = createModoPrueba({ secreto: 'clave-secreta-del-servidor', ahora: () => t });
    const tk = m.token();
    assert.equal(m.valido(tk), true);
    t += 12 * HORA - 2000; assert.equal(m.valido(tk), true, 'quedan 2 segundos');
    t += 3000; assert.equal(m.valido(tk), false, 'ya venció');
    // activo(req) lee la cookie del pedido
    t = 1_800_000_000_000;
    assert.equal(m.activo({ headers: { cookie: `a=1; ${conValor(m.token())}` } }), true);
    assert.equal(m.activo({ headers: { cookie: conValor(m.token().replace(/.$/, 'x')) } }), false);
    // Cookies de entrada y de salida: Secure solo en https
    const http = createModoPrueba({ secreto: 'x'.repeat(20), secure: false }); const https = createModoPrueba({ secreto: 'x'.repeat(20), secure: true });
    const r1 = resFalso(); const r2 = resFalso();
    http.emitir(r1); https.emitir(r2); https.salir(r2);
    assert.ok(!/Secure/.test(r1.h[0][1]) && /HttpOnly/.test(r1.h[0][1]) && /SameSite=Lax/.test(r1.h[0][1]));
    assert.match(r2.h[0][1], /; Secure$/);
    assert.equal(r2.h[1][1], `${COOKIE_MODO_PRUEBA}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`);
  });
});

describe('con el modo prueba prendido, ese navegador ve las cuentas de prueba como si fueran públicas', () => {
  test('GET /api/sitio/estado-prueba trae el sitio con ella (perfil, historias, destacadas y sus lugares), sin caché y noindex', async () => {
    const r = await get('/api/sitio/estado-prueba', { cookie: MODO });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'private, no-store'); assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.match(r.headers.get('content-type'), /application\/json/);
    const e = await r.json();
    const p = e.perfiles.find((x) => x.slug === prueba.slug);
    assert.ok(p && p.cuentaId === prueba.id && p.displayName === 'Zz Vendedora');
    assert.ok(e.perfiles.some((x) => x.slug === normal.slug), 'y las normales');
    assert.ok(e.historias.some((h) => h.cuentaId === prueba.id));
    assert.ok(p.destacadas && p.destacadas.length === 1 && p.fotos.length === 1);
    assert.ok(['zzpr-pais', 'zzpr-prov', 'zzpr-ciudad'].every((id) => e.ubicaciones.some((u) => u.id === id)), 'sus lugares viajan');
    assert.equal(e.ajustes.prelanzamiento, false);
    assert.ok(!/prueba/i.test(JSON.stringify(e).replace(/"[^"]*zzpr[^"]*"/gi, '""')), 'lo que viaja no habla de pruebas');
  });

  test('GET /api/sitio/perfil/<slug> la devuelve, sin caché y noindex; uno que no existe sigue dando 404', async () => {
    const r = await get('/api/sitio/perfil/' + prueba.slug, { cookie: MODO });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'private, no-store'); assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
    const p = await r.json();
    assert.equal(p.slug, prueba.slug); assert.equal(p.cuentaId, prueba.id);
    const n = await get('/api/sitio/perfil/' + normal.slug, { cookie: MODO });
    assert.equal(n.status, 200); assert.equal((await n.json()).slug, normal.slug);
    assert.equal((await get('/api/sitio/perfil/' + NO_EXISTE, { cookie: MODO })).status, 404);
  });

  test('/perfil/<slug> (y en inglés y portugués) abre con noindex,nofollow en la etiqueta y en X-Robots-Tag, sin caché compartida, sin canonical ni hreflang', async () => {
    for (const [u, lang] of [[`/perfil/${prueba.slug}`, 'es-AR'], [`/en/profile/${prueba.slug}`, 'en'], [`/pt/perfil/${prueba.slug}`, 'pt-BR']]) {
      const pg = await pagina(u, MODO);
      assert.equal(pg.status, 200, u);
      assert.equal(robotsDe(pg.html), 'noindex,nofollow', u);
      assert.equal(pg.xrobots, 'noindex, nofollow', u);
      assert.equal(pg.cache, 'private, no-store', u);
      assert.ok(!/rel="canonical"/.test(pg.html) && !/hreflang=/.test(pg.html) && !/application\/ld\+json/.test(pg.html) && !/og:url/.test(pg.html), u);
      assert.ok(pg.html.includes('<title>profile Zzpr Ciudad</title>'), 'título con los datos del perfil: ' + pg.html.match(/<title>[^<]*/));
      assert.match(htmlTag(pg.html), /^<html data-modo-prueba lang="/, u); assert.ok(htmlTag(pg.html).includes(`lang="${lang}"`), u);
      assert.equal(preloadDe(pg.html), '/api/sitio/estado-prueba', 'la cáscara pide el estado del modo prueba: ' + u);
      assert.ok(!/prueba/i.test(pg.html.replace(/data-modo-prueba|estado-prueba/g, '')), 'la página no dice nada de pruebas: ' + u);
    }
  });

  test('todo el sitio sale en modo prueba (noindex, sin caché compartida); sin la cookie, la misma página no cambia', async () => {
    for (const u of ['/', '/en/', `/perfil/${normal.slug}`, '/swipe', '/shorts', '/zzpr-pais', '/registro', '/ingresar', '/panel']) {
      const pg = await pagina(u, MODO);
      assert.equal(pg.status, 200, u);
      assert.equal(robotsDe(pg.html), 'noindex,nofollow', u); assert.equal(pg.xrobots, 'noindex, nofollow', u); assert.equal(pg.cache, 'private, no-store', u);
      assert.ok(/<html data-modo-prueba/.test(pg.html), u);
    }
    // Una dirección que no existe: 404, también noindex,nofollow y sin caché
    const no = await pagina('/perfil/' + NO_EXISTE, MODO);
    assert.equal(no.status, 404); assert.equal(no.xrobots, 'noindex, nofollow'); assert.equal(no.cache, 'private, no-store'); assert.equal(robotsDe(no.html), 'noindex,nofollow');
    // Sin la cookie, la misma página es la de siempre
    const n = await pagina(`/perfil/${normal.slug}`);
    assert.equal(n.status, 200); assert.equal(robotsDe(n.html), 'index,follow'); assert.equal(n.xrobots, null); assert.equal(n.cache, 'no-cache');
    assert.ok(n.html.includes(`<link rel="canonical" href="${SITE}/perfil/${normal.slug}">`));
    assert.ok(!/data-modo-prueba/.test(n.html)); assert.equal(preloadDe(n.html), '/api/sitio/estado');
    const h = await pagina('/');
    assert.equal(robotsDe(h.html), 'index,follow'); assert.equal(h.cache, 'no-cache'); assert.ok(!/data-modo-prueba/.test(h.html));
    // Y con las cookies de un visitante cualquiera (las de una sesión), tampoco
    const otro = await pagina('/', 'sr_cliente=abc; sr_sesion=def');
    assert.equal(robotsDe(otro.html), 'index,follow'); assert.ok(!/data-modo-prueba/.test(otro.html));
  });

  test('la página de un lugar que solo usa ella existe en modo prueba (y no sin él); el mapa del sitio sigue sin ella', async () => {
    assert.equal((await pagina('/zzpr-pais', MODO)).status, 200);
    assert.equal((await pagina('/zzpr-pais')).status, 404);
    const r = await get('/sitemap.xml', { cookie: MODO });
    assert.equal(r.status, 200);
    const xml = await r.text();
    assert.ok(!xml.includes(prueba.slug) && !xml.includes('zzpr-pais') && !xml.includes('data-modo-prueba'), 'el mapa del sitio es público siempre');
    assert.ok(xml.includes(`${SITE}/perfil/${normal.slug}`));
    assert.equal(r.headers.get('cache-control'), (await get('/sitemap.xml')).headers.get('cache-control'));
  });

  test('lo que se hace en modo prueba no suma visitas ni toques (ni a su perfil ni a los demás); sin él, el de la normal sí', async () => {
    const antes = { p: await vistasPerfil(prueba.id), n: await vistasPerfil(normal.id), s: await vistasSitio() };
    for (const tipo of ['vista', 'whatsapp', 'telegram']) {
      assert.equal((await evento(prueba.slug, tipo, MODO)).status, 204, tipo);
      assert.equal((await evento(normal.slug, tipo, MODO)).status, 204, tipo);
    }
    assert.equal((await evento(null, 'pagina', MODO)).status, 204);
    assert.equal(await vistasPerfil(prueba.id), antes.p); assert.equal(await vistasPerfil(normal.id), antes.n); assert.equal(await vistasSitio(), antes.s, 'nada se contó');
    // Un evento mal formado sigue dando error aunque tenga la cookie (la validación va antes)
    assert.equal((await evento(normal.slug, 'tipo-raro', MODO)).status, 400);
    assert.equal((await evento(normal.slug, 'vista')).status, 204);
    assert.equal(await vistasPerfil(normal.id), antes.n + 1); assert.equal(await vistasSitio(), antes.s + 1);
  });

  test('POST /api/sitio/modo-prueba/salir borra la cookie (pide mismo origen y X-SR) y no cambia nada si no la había', async () => {
    const salir = (headers, cookie = MODO) => fetch(BASE + '/api/sitio/modo-prueba/salir', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', 'user-agent': UA, 'cf-connecting-ip': ipAzar(), ...(cookie ? { cookie } : {}), ...headers } });
    for (const h of [{}, { 'x-sr': '1' }, { origin: BASE }, { 'x-sr': '1', origin: 'https://sitio-ajeno.example' }]) {
      const r = await salir(h); assert.equal(r.status, 403, JSON.stringify(h)); assert.deepEqual(r.headers.getSetCookie(), []);
    }
    const r = await salir({ 'x-sr': '1', origin: BASE });
    assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true });
    const sc = r.headers.getSetCookie();
    assert.equal(sc.length, 1); assert.equal(sc[0], `${COOKIE_MODO_PRUEBA}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`);
    assert.equal((await salir({ 'x-sr': '1', origin: BASE }, '')).status, 200);
    // Salir solo borra la cookie en el navegador: el servidor no lleva ninguna cuenta (una cookie guardada sigue valiendo hasta que vence)
    assert.equal((await get('/api/sitio/estado-prueba', { cookie: MODO })).status, 200);
  });

  test('si se saca la marca, la cuenta es pública como cualquiera y el admin ya no puede prender el modo desde su ficha; al volver a marcarla, vuelve a ser solo de prueba', async () => {
    assert.equal((await marcar(prueba.id, false)).status, 200);
    assert.equal((await get('/api/sitio/perfil/' + prueba.slug)).status, 200, 'sin la marca la ve cualquiera');
    assert.ok((await estado()).perfiles.some((x) => x.slug === prueba.slug));
    const pg = await pagina('/perfil/' + prueba.slug);
    assert.equal(robotsDe(pg.html), 'index,follow'); assert.equal(pg.xrobots, null); assert.equal(pg.cache, 'no-cache');
    assert.equal(await publicasSql(false), await publicasSql(true));
    assert.equal((await admin('POST', `/acompanantes/${prueba.id}/modo-prueba`, {})).status, 409);
    assert.equal((await marcar(prueba.id, true)).status, 200);
    assert.equal((await get('/api/sitio/perfil/' + prueba.slug)).status, 404);
    assert.equal((await get('/api/sitio/perfil/' + prueba.slug, { cookie: MODO })).status, 200);
  });

  test('solo se ve mientras está publicada, sin ocultar y con la cuenta activa (igual que cualquier perfil)', async () => {
    const casos = [
      ['pausada', "UPDATE perfiles SET estado = 'pausado' WHERE cuenta_id = $1", "UPDATE perfiles SET estado = 'publicado' WHERE cuenta_id = $1"],
      ['oculta', 'UPDATE perfiles SET oculto = true WHERE cuenta_id = $1', 'UPDATE perfiles SET oculto = false WHERE cuenta_id = $1'],
      ['cuenta suspendida', "UPDATE cuentas SET estado = 'suspendida' WHERE id = $1", "UPDATE cuentas SET estado = 'activa' WHERE id = $1"],
    ];
    for (const [nombre, romper, arreglar] of casos) {
      try {
        await db.query(romper, [prueba.id]); invalidarSitio();
        assert.equal((await get('/api/sitio/perfil/' + prueba.slug, { cookie: MODO })).status, 404, nombre);
        const pg = await pagina('/perfil/' + prueba.slug, MODO);
        assert.equal(pg.status, 404, nombre); assert.equal(pg.xrobots, 'noindex, nofollow'); assert.equal(pg.cache, 'private, no-store');
      } finally { await db.query(arreglar, [prueba.id]); invalidarSitio(); }
    }
    assert.equal((await get('/api/sitio/perfil/' + prueba.slug, { cookie: MODO })).status, 200);
  });
});

describe('el estado público nunca incluye cuentas de prueba, se pida en el orden que se pida', () => {
  test('con el estado de prueba recién armado, el público sigue sin ella (con y sin la cookie, en la API, en las páginas y en el mapa)', async () => {
    invalidarSitio();
    assert.ok((await estado(MODO, '/api/sitio/estado-prueba')).perfiles.some((x) => x.slug === prueba.slug));
    for (const cookie of ['', MODO]) assert.ok(sinPrueba(await estado(cookie)), 'estado público (con la cookie: ' + (cookie ? 'sí' : 'no') + ')');
    assert.equal((await get('/api/sitio/perfil/' + prueba.slug)).status, 404);
    await iguales(await get('/perfil/' + prueba.slug), await get('/perfil/' + NO_EXISTE), 'la página pública, después de armar el modelo de SEO del modo prueba');
    assert.ok(!(await (await get('/sitemap.xml')).text()).includes(prueba.slug));
    // y a la inversa: la de modo prueba sigue teniéndola
    assert.equal((await pagina('/perfil/' + prueba.slug, MODO)).status, 200);
  });

  test('con el estado público recién armado, el de prueba sigue trayéndola; los dos tienen su propia versión (ETag) y su propia caché', async () => {
    invalidarSitio();
    const pub1 = await get('/api/sitio/estado'); const e1 = await pub1.json();
    assert.ok(sinPrueba(e1));
    const pr = await get('/api/sitio/estado-prueba', { cookie: MODO }); const e2 = await pr.json();
    assert.ok(e2.perfiles.some((x) => x.slug === prueba.slug));
    assert.notEqual(pub1.headers.get('etag'), pr.headers.get('etag'));
    // Un navegador con la versión pública en su caché no recibe "304" con la del modo prueba, ni al revés
    assert.equal((await get('/api/sitio/estado-prueba', { cookie: MODO, headers: { 'if-none-match': pub1.headers.get('etag') } })).status, 200);
    assert.equal((await get('/api/sitio/estado', { headers: { 'if-none-match': pr.headers.get('etag') } })).status, 200);
    assert.equal((await get('/api/sitio/estado', { headers: { 'if-none-match': pub1.headers.get('etag') } })).status, 304, 'el público sigue con su 304');
    // La caché compartida (navegador y Cloudflare) es solo del estado público
    assert.match(pub1.headers.get('cache-control'), /public/); assert.equal(pr.headers.get('cache-control'), 'private, no-store');
  });

  test('marcar o desmarcar la cuenta se refleja de inmediato en los dos estados', async () => {
    assert.ok(sinPrueba(await estado()));
    assert.equal((await marcar(prueba.id, false)).status, 200);
    assert.ok(!sinPrueba(await estado()), 'sin la marca sale en el público');
    assert.equal((await marcar(prueba.id, true)).status, 200);
    assert.ok(sinPrueba(await estado()), 'con la marca deja de salir (la caché del público se rearma al marcar)');
    assert.ok((await estado(MODO, '/api/sitio/estado-prueba')).perfiles.some((x) => x.slug === prueba.slug));
  });
});

describe('home provisoria prendida: el modo prueba deja el sitio abierto para ese navegador', () => {
  test('sin la cookie todo vuelve a la portada; con ella, el sitio funciona normal (perfiles, packs y registro de interesados)', async () => {
    assert.equal((await admin('PUT', '/ajustes/prelanzamiento', { valor: { activo: true } })).status, 200);
    try {
      invalidarSitio();
      // Sin la cookie
      const r = await pagina('/perfil/' + normal.slug);
      assert.equal(r.status, 302); assert.equal(r.location, '/');
      assert.equal((await pagina('/perfil/' + prueba.slug)).status, 302, 'la de prueba, igual que cualquiera');
      assert.equal((await pagina('/en/swipe')).location, '/en/');
      const pubE = await estado();
      assert.deepEqual(pubE.perfiles, []); assert.equal(pubE.ajustes.prelanzamiento, true);
      assert.equal((await get('/api/sitio/contenido/perfil/' + normal.slug)).status, 404);
      const reg = await pubPost('/cliente/registro', {});
      assert.equal(reg.status, 403); assert.equal((await reg.json()).registroCerrado, true);
      // Con una cookie falsa, igual
      const falsa = conValor(fabrica({ ahora: () => Date.now() - 20 * HORA }).token());
      assert.equal((await pagina('/perfil/' + normal.slug, falsa)).status, 302);
      assert.equal((await get('/api/sitio/estado-prueba', { cookie: falsa })).status, 404);
      // Con la cookie del modo prueba
      const ok = await pagina('/perfil/' + prueba.slug, MODO);
      assert.equal(ok.status, 200); assert.ok(/<html data-modo-prueba/.test(ok.html) && !/data-prelanzamiento/.test(ok.html));
      assert.equal(ok.xrobots, 'noindex, nofollow'); assert.equal(ok.cache, 'private, no-store');
      assert.equal((await pagina('/perfil/' + normal.slug, MODO)).status, 200);
      assert.equal((await pagina('/swipe', MODO)).status, 200);
      const inicio = await pagina('/', MODO);
      assert.ok(!/data-prelanzamiento/.test(inicio.html) && !/Escorts y acompañantes en Argentina/.test(inicio.html), 'ni la portada provisoria ni su título');
      const e = await estado(MODO, '/api/sitio/estado-prueba');
      assert.equal(e.ajustes.prelanzamiento, false);
      assert.ok(e.perfiles.some((x) => x.slug === prueba.slug) && e.perfiles.some((x) => x.slug === normal.slug));
      assert.equal((await get('/api/sitio/contenido/perfil/' + normal.slug, { cookie: MODO })).status, 200);
      // El estado público (con o sin la cookie en el pedido) sigue vacío: la dirección es la que manda
      for (const cookie of ['', MODO]) {
        const p = await estado(cookie);
        assert.deepEqual(p.perfiles, []); assert.equal(p.ajustes.prelanzamiento, true);
      }
      // El registro de interesados no se cierra para ese navegador: llega a validar los datos (400) y no crea nada
      const antes = (await db.query('SELECT count(*)::int AS n FROM clientes')).rows[0].n;
      const reg2 = await pubPost('/cliente/registro', {}, MODO);
      assert.equal(reg2.status, 400); assert.notEqual((await reg2.json()).registroCerrado, true);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM clientes')).rows[0].n, antes);
      // El mapa del sitio sigue como el público
      assert.ok(!(await (await get('/sitemap.xml', { cookie: MODO })).text()).includes(prueba.slug));
    } finally {
      assert.equal((await admin('PUT', '/ajustes/prelanzamiento', { valor: { activo: false } })).status, 200);
      invalidarSitio();
    }
  });
});

describe('el circuito de compra: con el modo prueba funciona y sus ventas quedan aparte; sin él, no hay nada que comprar', () => {
  const PRECIO = 7000; const PRECIO_N = 3000;
  let accesoP; let accesoN; let packP; let packN; let base; let ventaP; let ventaN;

  test('conecta Mercado Pago y carga packs (la cuenta de prueba es una cuenta como cualquiera)', async () => {
    base = await totales();
    accesoP = await conectar(prueba, 8101); accesoN = await conectar(normal, 8102);
    packP = await crearPack(prueba, PRECIO); packN = await crearPack(normal, PRECIO_N);
    assert.ok(packP.id && packN.id);
  });

  test('sin el modo prueba sus packs, su compra y sus pedidos responden como los de un perfil que no existe, y no se crea nada', async () => {
    const falsa = conValor(fabrica({ ahora: () => Date.now() - 20 * HORA }).token());
    for (const cookie of ['', falsa]) {
      const donde = cookie ? 'con cookie falsa' : 'sin cookie';
      // packs
      const s = await iguales(await get('/api/sitio/contenido/perfil/' + prueba.slug, { cookie }), await get('/api/sitio/contenido/perfil/' + NO_EXISTE, { cookie }), 'packs ' + donde);
      assert.equal(s.status, 404);
      // compra: igual que un contenido que ya no está a la venta
      const a = await pubPost(`/sitio/contenido/${packP.id}/comprar`, {}, cookie);
      const b = await pubPost(`/sitio/contenido/${UUID_NO_EXISTE}/comprar`, {}, cookie);
      assert.equal(a.status, 404); assert.deepEqual(await a.json(), await b.json()); assert.equal(b.status, 404);
      assert.equal((await db.query('SELECT count(*)::int AS n FROM ventas_contenido WHERE item_id = $1', [packP.id])).rows[0].n, 0, 'no se creó ninguna venta ' + donde);
      // pedido personalizado
      const nPedidos = async () => (await db.query('SELECT count(*)::int AS n FROM solicitudes WHERE cuenta_id = $1', [prueba.id])).rows[0].n;
      const antes = await nPedidos();
      const pa = await pubPost('/cliente/pedidos', { slug: prueba.slug, texto: 'Quiero un video para mí' }, cookie);
      const pb = await pubPost('/cliente/pedidos', { slug: NO_EXISTE, texto: 'Quiero un video para mí' }, cookie);
      assert.equal(pa.status, 404); assert.deepEqual(await pa.json(), await pb.json()); assert.equal(pb.status, 404);
      assert.equal(await nPedidos(), antes, 'no se creó ningún pedido ' + donde);
    }
    // La normal, en cambio, se compra y se pide como siempre
    const lista = await (await get('/api/sitio/contenido/perfil/' + normal.slug)).json();
    assert.equal(lista.disponible, true); assert.equal(lista.items.length, 1);
  });

  test('con el modo prueba se listan sus packs, se compra con el token de la vendedora y la venta nace marcada como de prueba', async () => {
    const lista = await (await get('/api/sitio/contenido/perfil/' + prueba.slug, { cookie: MODO })).json();
    assert.equal(lista.disponible, true); assert.equal(lista.items.length, 1); assert.equal(lista.items[0].id, packP.id); assert.equal(lista.pedidos, true);
    assert.ok(!JSON.stringify(lista).includes('drive.example.com'), 'el link nunca sale en público');
    const r = await pubPost(`/sitio/contenido/${packP.id}/comprar`, {}, MODO);
    assert.equal(r.status, 200, await r.clone().text());
    const { url, token } = await r.json();
    assert.match(url, /^https:\/\/www\.mercadopago\.com\.ar\//);
    const pref = MP.prefs.at(-1);
    assert.equal(pref.auth, 'Bearer ' + accesoP, 'la preferencia se crea con el token de la vendedora');
    assert.equal(pref.body.items[0].unit_price, PRECIO);
    const v = await ventaDe(token);
    assert.equal(v.cuenta_id, prueba.id); assert.equal(v.estado, 'pendiente');
    assert.equal(v.prueba, true, 'la venta nace marcada como de prueba');
    await db.query('DELETE FROM ventas_contenido WHERE id = $1', [v.id]);
  });

  test('el pago aprobado llega por la notificación firmada de Mercado Pago, que no lleva la cookie; la venta no suma a Ventas ni a Métricas; la de una normal, sí', async () => {
    ventaP = await comprarYAprobar(accesoP, packP, PRECIO, MODO);
    assert.equal(ventaP.estado, 'aprobada'); assert.equal(ventaP.prueba, true);
    let t = await totales();
    const it = t.admin.items.find((x) => x.id === ventaP.id);
    assert.ok(it && it.prueba === true && it.estado === 'aprobada', 'figura en la lista, marcada');
    assert.deepEqual([t.admin.ventas, t.admin.monto, t.admin.comision], [base.admin.ventas, base.admin.monto, base.admin.comision], 'no suma a los totales de Ventas');
    assert.deepEqual(t.metricas, base.metricas, 'no suma a Métricas');
    ventaN = await comprarYAprobar(accesoN, packN, PRECIO_N);
    assert.equal(ventaN.prueba, false);
    t = await totales();
    assert.equal(t.admin.items.find((x) => x.id === ventaN.id).prueba, false);
    assert.equal(t.admin.ventas, base.admin.ventas + 1); assert.equal(t.admin.monto, base.admin.monto + PRECIO_N * 100);
    assert.equal(t.metricas.ventas, base.metricas.ventas + 1); assert.equal(t.metricas.monto, base.metricas.monto + PRECIO_N); assert.equal(t.metricas.packs, base.metricas.packs + 1);
    // Los totales son exactamente las aprobadas que no son de prueba
    const { rows: [s] } = await db.query("SELECT count(*)::int AS n, COALESCE(sum(monto_centavos), 0)::bigint AS m FROM ventas_contenido WHERE estado = 'aprobada' AND NOT prueba");
    assert.equal(t.admin.ventas, s.n); assert.equal(t.admin.monto, Number(s.m));
  });

  test('el comprador ve su compra con o sin el modo prueba (la vuelta de Mercado Pago no depende de la cookie)', async () => {
    const c = await (await pub('/sitio/compra/' + ventaP.token)).json();
    assert.equal(c.estado, 'aprobada'); assert.equal(c.link, 'https://drive.example.com/carpeta/abc'); assert.equal(c.vendedora.slug, prueba.slug);
    const c2 = await (await pub('/sitio/compra/' + ventaP.token, {}, MODO)).json();
    assert.equal(c2.estado, 'aprobada'); assert.equal(c2.link, c.link);
    const mis = await (await pub('/cliente/compras')).json();
    assert.ok(mis.items.some((x) => x.token === ventaP.token && x.estado === 'aprobada'), 'figura en Mis compras');
  });

  test('para la acompañante la venta es una más (su panel no cambia)', async () => {
    const panel = await (await cta(prueba.id, '/contenido')).json();
    assert.ok(panel.ventas.some((x) => x.id === ventaP.id && x.estado === 'aprobada'));
    assert.ok(!('prueba' in panel.ventas[0]), 'su panel no muestra la marca');
  });

  test('pedido personalizado: con el modo prueba se crea, le llega a la acompañante y se ve en Mis pedidos; sin él, 404', async () => {
    const r = await pubPost('/cliente/pedidos', { slug: prueba.slug, texto: 'Quiero un video para mí' }, MODO);
    assert.equal(r.status, 201, await r.clone().text());
    const { id } = await r.json();
    assert.ok(id);
    assert.ok(JSON.stringify(await (await pub('/cliente/pedidos')).json()).includes(id), 'figura en Mis pedidos');
    assert.equal((await pub('/cliente/pedidos/' + id)).status, 200);
    assert.ok(JSON.stringify(await (await cta(prueba.id, '/solicitudes')).json()).includes(id), 'le llega a la acompañante');
    // Un segundo pedido mientras el primero espera: 409 (la regla de siempre) con la cookie; sin ella ni siquiera existe
    assert.equal((await pubPost('/cliente/pedidos', { slug: prueba.slug, texto: 'Otro pedido más' }, MODO)).status, 409);
    assert.equal((await pubPost('/cliente/pedidos', { slug: prueba.slug, texto: 'Otro pedido más' })).status, 404);
  });

  test('la venta guarda la marca al crearse: si se saca la marca la vieja sigue aparte y la nueva suma; si se vuelve a marcar, la nueva queda aparte', async () => {
    const antes = await totales();
    assert.equal((await marcar(prueba.id, false)).status, 200);
    assert.equal((await ventaDe(ventaP.token)).prueba, true, 'la venta anterior conserva la marca');
    let t = await totales();
    assert.deepEqual([t.admin.ventas, t.admin.monto], [antes.admin.ventas, antes.admin.monto], 'sacar la marca no reclasifica ventas viejas');
    const ventaSuma = await comprarYAprobar(accesoP, packP, PRECIO, MODO);
    assert.equal(ventaSuma.prueba, false, 'sin la marca, la venta nueva es normal');
    t = await totales();
    assert.equal(t.admin.ventas, antes.admin.ventas + 1); assert.equal(t.admin.monto, antes.admin.monto + PRECIO * 100);
    assert.equal(t.metricas.monto, antes.metricas.monto + PRECIO);
    assert.equal(t.admin.items.find((x) => x.id === ventaP.id).prueba, true);
    assert.equal(t.admin.items.find((x) => x.id === ventaSuma.id).prueba, false);
    // Sin la marca es un perfil público: se compra también sin el modo prueba
    const ventaPublica = await comprarYAprobar(accesoP, packP, PRECIO);
    assert.equal(ventaPublica.prueba, false);
    assert.equal((await marcar(prueba.id, true)).status, 200);
    const ventaOtra = await comprarYAprobar(accesoP, packP, PRECIO, MODO);
    assert.equal(ventaOtra.prueba, true);
    const t2 = await totales();
    assert.deepEqual([t2.admin.ventas, t2.admin.monto, t2.metricas.monto], [t.admin.ventas + 1, t.admin.monto + PRECIO * 100, t.metricas.monto + PRECIO]);
    assert.equal((await pubPost(`/sitio/contenido/${packP.id}/comprar`)).status, 404, 'marcada de nuevo, sin el modo prueba no se puede comprar');
  });
});

describe('el panel de admin y el sitio', () => {
  test('Admin → ficha: interruptor "Acompañante de prueba" con confirmación y botón "Ver el sitio en modo prueba" (solo si está marcada); etiquetas en la lista y en Ventas', async () => {
    const src = await fs.readFile(path.join(MVP, 'prod-admin.js'), 'utf8');
    assert.match(src, /Acompañante de prueba<\/div>[\s\S]{0,700}class="switch" role="switch" aria-checked="\$\{!!p\.prueba\}" aria-label="Acompañante de prueba" data-action="prodAcPrueba" data-id="\$\{esc\(c\.id\)\}"/);
    const accion = src.slice(src.indexOf('prodAcPrueba(el) {'), src.indexOf('prodAcModoPrueba(el) {'));
    assert.match(accion, /HH\.confirm\(/); assert.match(accion, /'POST', '\/acompanantes\/' \+ encodeURIComponent\(id\) \+ '\/prueba', \{ prueba: next \}/); assert.match(accion, /after\(\[k, 'ac'\]\)/);
    assert.ok(!/link directo, sin indexar|solo abre por el link directo/.test(src), 'los textos ya no dicen que abre por el link directo');
    // El botón: solo con la marca, y llama al endpoint que pone la cookie
    assert.match(src, /\$\{p\.prueba \? `<div class="stack"[^`]*data-action="prodAcModoPrueba" data-id="\$\{esc\(c\.id\)\}">[^`]*Ver el sitio en modo prueba<\/button>/);
    const modo = src.slice(src.indexOf('prodAcModoPrueba(el) {'), src.indexOf('prodPlanManual(el) {'));
    assert.match(modo, /HH\.api\('POST', '\/acompanantes\/' \+ encodeURIComponent\(el\.dataset\.id\) \+ '\/modo-prueba', \{\}\)/);
    assert.match(modo, /window\.open\(\(r && r\.url\) \|\| '\/', '_blank', 'noreferrer'\)/);
    assert.match(modo, /\.catch\(\(e\) => \{ el\.disabled = false; fail\(e\); \}\)/);
    // Su perfil no abre por link directo: la ficha no ofrece "Ver perfil público" para una cuenta de prueba
    assert.match(src, /est === 'publicado' && p\.slug && !p\.prueba \? `<a class="btn ghost sm" href="\/perfil\//);
    assert.match(src, /r\.prueba \? ' <span class="badge warn">Prueba<\/span>'/, 'etiqueta en la tabla de acompañantes');
    assert.match(src, /r\.prueba \? '<span class="badge warn">Prueba<\/span>'/, 'etiqueta en las tarjetas');
    const ventas = src.slice(src.indexOf('function vVentasContenido()'), src.indexOf('/* ---------- Secciones que llegan'));
    assert.match(ventas, /v\.prueba \? ' <span class="badge warn">Prueba<\/span>'/);
    assert.match(ventas, /items\.some\(\(v\) => v\.prueba\)/);
  });

  test('el sitio: pide el estado del modo prueba cuando el servidor marca <html data-modo-prueba> (y sigue con el público si venció), y su barra tiene "Salir"', async () => {
    const sitio = await fs.readFile(path.join(MVP, 'prod-sitio.js'), 'utf8');
    const ini = sitio.indexOf('async function loadEstado()'); const bloque = sitio.slice(ini, sitio.indexOf('const prevSession = HH.session;', ini));
    assert.match(bloque, /document\.documentElement\.hasAttribute\('data-modo-prueba'\)/);
    assert.match(bloque, /prueba \? '\/sitio\/estado-prueba' : '\/sitio\/estado'/);
    assert.match(bloque, /e\.status !== 404[\s\S]{0,120}api\('GET', '\/sitio\/estado', undefined, 'no-cache'\)/, 'si la cookie venció (404), sigue con el estado público');
    // Las vistas propias (Shorts, Favoritos, compra...) ponen el robots aparte de applySeoHead: en modo prueba también noindex,nofollow
    assert.match(sitio, /function setRobots\(v\) \{[^\n]*m\.content = document\.documentElement\.hasAttribute\('data-modo-prueba'\) \? 'noindex,nofollow' : v; \}/);
    const mod = await fs.readFile(path.join(MVP, 'prod-modo-prueba.js'), 'utf8');
    assert.match(mod, /if \(!document\.documentElement\.hasAttribute\('data-modo-prueba'\)\) return;/);
    assert.match(mod, /window\.HH_PROD !== 'sitio'[^\n]*window\.HH_DEMO\) return;/);
    assert.match(mod, /fetch\('\/api\/sitio\/modo-prueba\/salir', \{ method: 'POST'[^}]*'X-SR': '1'/);
    assert.match(mod, /Modo prueba<\/strong>[\s\S]{0,200}>Salir<\/button>/);
    assert.match(mod, /robots: 'noindex,nofollow', canonical: null, alternates: null, ld: \[\]/);
    assert.ok(!/prod-metricas\.js|sr_origen|\/api\/sitio\/evento/.test(mod), 'sin los textos que los builds de la demo y del admin no pueden llevar');
    const css = await fs.readFile(path.join(MVP, 'sitio.css'), 'utf8');
    assert.match(css, /html\[data-modo-prueba\]\{--sr-demo-h:32px\}/); assert.match(css, /\.sr-mp\{[^}]*height:32px/);
    // Los contadores del sitio no cambian: el servidor descarta lo que llega con la cookie
    const metricas = await fs.readFile(path.join(MVP, 'prod-metricas.js'), 'utf8');
    assert.ok(!/modo-prueba|soloLink|esPerfilSoloLink/.test(metricas));
  });

  test('ya no queda ningún camino por link directo: ni en el servidor ni en el sitio', async () => {
    const APP = path.join(HERE, '..');
    for (const f of [['routes', 'sitio.js'], ['routes', 'spa-sitio.js'], ['lib', 'seo-sitio.js'], ['lib', 'perfiles.js'], ['lib', 'contenido.js'], ['routes', 'admin-fase1.js']]) {
      const txt = await fs.readFile(path.join(APP, ...f), 'utf8');
      assert.ok(!/soloLink|perfilSoloLink|solo-link/i.test(txt), f.join('/'));
    }
    for (const f of ['prod-sitio.js', 'prod-metricas.js', 'prod-admin.js']) assert.ok(!/soloLink|esPerfilSoloLink/.test(await fs.readFile(path.join(MVP, f), 'utf8')), f);
  });

  test('builds: el modo prueba solo viaja al sitio real (ni la demo ni el admin lo llevan) y sin los textos prohibidos', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'srpr-build-'));
    try {
      const MVPDIR = path.join(HERE, '..', '..', 'mvp');
      await fs.cp(path.join(MVPDIR, 'src'), path.join(tmp, 'src'), { recursive: true });
      await fs.copyFile(path.join(MVPDIR, 'build.py'), path.join(tmp, 'build.py'));
      const build = (env) => { execFileSync('python3', [path.join(tmp, 'build.py')], { cwd: tmp, env: { ...process.env, ...env }, stdio: 'ignore' }); };
      build({ HH_TARGET: 'sitio' });
      const sitio = await fs.readFile(path.join(tmp, 'build', 'sitio.html'), 'utf8');
      assert.match(sitio, /\/\* ===== prod-modo-prueba\.js ===== \*\//); assert.match(sitio, /\/api\/sitio\/modo-prueba\/salir/); assert.match(sitio, /\.sr-mp\{/);
      assert.match(sitio, /\/api\/sitio\/evento/);
      build({ HH_TARGET: 'sitio', HH_SITIO_DEMO: '1' });
      const demo = await fs.readFile(path.join(tmp, 'build', 'sitio.html'), 'utf8');
      assert.doesNotMatch(demo, /===== prod-modo-prueba\.js|modo-prueba\/salir|\/api\/sitio\/evento|prod-metricas\.js/);
      build({ HH_TARGET: 'admin' });
      const adm = await fs.readFile(path.join(tmp, 'build', 'admin.html'), 'utf8');
      assert.doesNotMatch(adm, /===== prod-modo-prueba\.js|modo-prueba\/salir|\/api\/sitio\/evento|prod-metricas\.js|sr_origen/);
      assert.match(adm, /prodAcModoPrueba/); assert.match(adm, /Ver el sitio en modo prueba/);
    } finally { await fs.rm(tmp, { recursive: true, force: true }); }
  });
});
