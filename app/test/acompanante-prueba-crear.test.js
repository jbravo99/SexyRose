// Crear acompañante de prueba y "Entrar a su panel" (14/12/2026, pedido de Juan: "es una estupidez que tenga que registrarme, no
// tiene sentido, solo un usuario de prueba sin email ni nada").
//   - Admin → Acompañantes → "Crear acompañante de prueba": un clic, sin registro ni email. Queda una cuenta con una identidad
//     interna (prueba-<id>@prueba.invalid, dominio reservado que nunca recibe nada; contraseña que no sirve), el email confirmado,
//     la verificación aprobada, el perfil publicado, el plan Star sin vencimiento y la marca "prueba". No pasa por el registro:
//     no manda emails ni avisa a Telegram, no suma a los registros ni ocupa un lugar Star de verdad.
//   - En su ficha, "Entrar a su panel" abre en el navegador del admin una sesión normal de acompañante (cookie sr_sesion), sin
//     contraseña, solo para cuentas de prueba (409 para las demás). Reemplaza la sesión de acompañante que ese navegador tuviera.
// Estas pruebas usan las sesiones REALES de las acompañantes (no se reemplaza requireCuenta). Mercado Pago está simulado.
//   DATABASE_URL=postgres://postgres@localhost:55432/<db> node --test test/acompanante-prueba-crear.test.js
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
import { createPlanes } from '../lib/planes.js';
import { esEmailInvalido, mailsEnviados, sendMail } from '../lib/mail.js';
import { edadDe } from '../lib/perfiles.js';
import { invalidarCatalogos } from '../lib/catalogos.js';
import { invalidarSitio } from '../routes/sitio.js';

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) { console.error('Falta DATABASE_URL.'); process.exit(1); }
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MVP = path.join(HERE, '..', '..', 'mvp', 'src');
const db = new pg.Pool({ connectionString: DATABASE_URL, max: 4 });
const A = '/panel-pruebas-acompanante-prueba-crear-01';
const USER = 'admin-pc'; const PASS = 'clave-de-prueba-larga-pc-1';
const AUTH = 'Basic ' + Buffer.from(`${USER}:${PASS}`).toString('base64');
const SITE = 'https://sexyrose.test';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const CUENTA_A = { id: '1111111111111111', nombre: 'Juan', clientId: '1111111111111111', clientSecret: 'secreto-app-a', webhookSecret: 'webhook-a' };
const UUID_NO_EXISTE = '00000000-0000-4000-8000-000000000000';
const EMAIL_PRUEBA = /^prueba-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}@prueba\.invalid$/;
let instance; let BASE; let tmpData; let tmpSpa;
let planes; let normal;
const MAILS = []; // los emails que salen por el sendMail del servidor (planes, créditos, avisos): config.sendMail
const LOGS = [];
const creadas = []; // cuentas de prueba creadas por estas pruebas (se borran al final)

// ---------- Mercado Pago simulado (solo la conexión de la cuenta: nunca se sale a la red) ----------
const MP = { codigos: new Map() };
const resp = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
async function mpFetch(url, opts = {}) {
  const u = new URL(url);
  if (u.pathname === '/oauth/token') {
    const f = Object.fromEntries(new URLSearchParams(opts.body));
    const c = MP.codigos.get(f.code);
    if (f.client_id !== CUENTA_A.clientId || f.client_secret !== CUENTA_A.clientSecret || f.grant_type !== 'authorization_code' || !c) return resp(400, { error: 'invalid_grant' });
    MP.codigos.delete(f.code);
    return resp(200, { access_token: c.access, refresh_token: c.refresh, expires_in: 15552000, user_id: c.user, token_type: 'bearer' });
  }
  return resp(404, { message: 'ruta simulada desconocida ' + u.pathname });
}

// ---------- Ayudas ----------
const ipAzar = () => '2001:db8::' + crypto.randomBytes(2).toString('hex');
const get = (p, { headers = {}, cookie = '' } = {}) => fetch(BASE + p, { redirect: 'manual', headers: { 'user-agent': UA, 'cf-connecting-ip': ipAzar(), ...(cookie ? { cookie } : {}), ...headers } });
// El admin: usuario y contraseña + (en los POST) JSON, la cabecera del panel y mismo origen
const admin = (method, p, body, { auth = AUTH, csrf = true, cookie = '' } = {}) => fetch(BASE + A + '/api' + p, {
  method, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual',
  headers: { ...(auth ? { authorization: auth } : {}), ...(cookie ? { cookie } : {}), ...(method !== 'GET' ? { 'content-type': 'application/json', ...(csrf ? { 'x-sr-admin': '1', origin: BASE } : {}) } : {}) },
});
// La acompañante con su sesión real (la cookie que dejó "Entrar a su panel"): pedidos de la API de la cuenta
const cuenta = (cookie, p, opts = {}) => fetch(BASE + '/api/cuenta' + p, { redirect: 'manual', ...opts, headers: { 'user-agent': UA, 'cf-connecting-ip': ipAzar(), cookie, ...(opts.headers || {}) } });
const cuentaPost = (cookie, p, body) => cuenta(cookie, p, { method: 'POST', body: JSON.stringify(body ?? {}), headers: { 'content-type': 'application/json', 'x-sr': '1', origin: BASE } });
// "name=value" de una cabecera Set-Cookie
const galleta = (sc) => sc.split(';')[0];
const setCookies = (r, nombre) => r.headers.getSetCookie().filter((c) => c.startsWith(nombre + '='));
const crear = () => admin('POST', '/acompanantes/crear-prueba', {});
async function crearOk() {
  const r = await crear();
  assert.equal(r.status, 201, await r.clone().text());
  const j = await r.json();
  creadas.push(j.cuentaId);
  return j;
}
const entrar = (id, opts) => admin('POST', `/acompanantes/${id}/entrar-panel`, {}, opts);
// Entra al panel y devuelve la cookie de sesión tal como la guarda el navegador ("sr_sesion=<valor>")
async function sesionDe(id, { cookie = '' } = {}) {
  const r = await entrar(id, { cookie });
  assert.equal(r.status, 200, await r.clone().text());
  const sc = setCookies(r, 'sr_sesion');
  assert.equal(sc.length, 1, 'una sola cookie de sesión');
  return { respuesta: r, setCookie: sc[0], cookie: galleta(sc[0]) };
}
const fila = async (sql, args) => (await db.query(sql, args)).rows[0];
const cuentaDb = (id) => fila('SELECT * FROM cuentas WHERE id = $1', [id]);
const perfilDb = (id) => fila('SELECT * FROM perfiles WHERE cuenta_id = $1', [id]);
const siguienteNumero = async () => Number((await fila("SELECT COALESCE(max(substring(datos->>'displayName' from '^Prueba ([0-9]{1,6})$')::int), 0) + 1 AS n FROM perfiles")).n);
// Cuenta común: con email real, plan Star y publicada (como cualquier acompañante)
let nCuentas = 0;
async function acompanante(nombre, { provincia = 'ciudad-de-buenos-aires', plan = 'S' } = {}) {
  const email = `zzpc-${nombre.toLowerCase()}-${nCuentas++}-${crypto.randomBytes(3).toString('hex')}@example.com`;
  const { rows } = await db.query("INSERT INTO cuentas (email, pass_hash, email_verificado) VALUES ($1, 'x', now()) RETURNING id", [email]);
  const id = rows[0].id; const slug = `zzpc-${nombre.toLowerCase()}-${id.slice(0, 6)}`;
  const datos = { displayName: 'Zz ' + nombre, genero: 'mujer', fechaNacimiento: '1996-05-01', pais: 'argentina', provincia, ciudad: provincia, whatsapp: '+5491122223333' };
  await db.query("INSERT INTO perfiles (cuenta_id, slug, datos, estado, verificacion, publicado_en) VALUES ($1, $2, $3, 'publicado', 'verificada', now())", [id, slug, JSON.stringify(datos)]);
  if (plan !== 'E') await db.query("INSERT INTO suscripciones (cuenta_id, plan, periodo, desde, hasta) VALUES ($1, $2, 'manual', now() - interval '1 hour', now() + interval '30 days')", [id, plan]);
  return { id, slug, email };
}
// Los números del admin que no tienen que moverse con una cuenta de prueba
async function numeros() {
  const res = await (await admin('GET', '/resumen')).json();
  const m = await (await admin('GET', '/metricas?periodo=30d')).json();
  const stars = await (await admin('GET', '/stars')).json();
  return {
    total: res.acompanantes.total, publicadas: res.acompanantes.publicadas,
    registros: m.acompanantes.registros.total, verificadas: m.acompanantes.verificadas.total,
    activas: m.acompanantes.ahora.activas, verificadasAhora: m.acompanantes.ahora.verificadas,
    planesS: m.acompanantes.planesPagos.S.at(-1),
    starsListados: stars.provincias.reduce((a, p) => a + p.stars.length, 0),
  };
}
const limpiar = async () => {
  await db.query("DELETE FROM cuentas WHERE email LIKE 'zzpc-%' OR email LIKE 'prueba-%@prueba.invalid'");
  invalidarCatalogos(); invalidarSitio();
};

before(async () => {
  tmpData = await fs.mkdtemp(path.join(os.tmpdir(), 'srpc-data-'));
  tmpSpa = await fs.mkdtemp(path.join(os.tmpdir(), 'srpc-spa-'));
  await fs.mkdir(path.join(tmpSpa, 'assets'));
  // Cáscara como la de build-sitio.py: con el pedido de datos adelantado (preload) del estado
  await fs.writeFile(path.join(tmpSpa, 'index.html'), '<!doctype html><html lang="es-AR"><head><title>SR</title><meta name="description" content="x"><!--SR:SEO--><!--SR:PRECONNECT-->\n<link rel="preload" href="/api/sitio/estado" as="fetch" crossorigin="anonymous">\n</head><body><main id="app"></main></body></html>');
  const tpl = Object.fromEntries(['es', 'en', 'pt'].map((l) => [l, Object.fromEntries(['country', 'place', 'countryMen', 'placeMen', 'profile'].map((k) => [k, { title: k + ' {lugar}', description: k }]))]));
  await fs.writeFile(path.join(tmpSpa, 'seo-datos.json'), JSON.stringify({ defaults: { siteUrl: SITE, minProfiles: 1, home: Object.fromEntries(['es', 'en', 'pt'].map((l) => [l, { title: 'Inicio', description: 'd' }])), tpl }, lugares: {}, dict: {} }));
  process.env.SITIO_SPA_PATH = path.join(tmpSpa, 'index.html');
  // Sin requireCuenta de prueba: las sesiones de las acompañantes son las reales (cookie sr_sesion)
  instance = await start({
    prelanzamientoPorDefecto: false, secretsKey: '',
    port: 0, host: '127.0.0.1', databaseUrl: DATABASE_URL, adminPath: A, adminUser: USER, adminPassword: PASS,
    ipHashSalt: 'sal', siteUrl: SITE, dataDir: tmpData, log: (...a) => LOGS.push(a.join(' ')), tareaPlanes: false, tareaContenido: false, tareaCotizacion: false,
    sendMail: async (m) => { MAILS.push(m); return { ok: true }; }, mpCuentas: [CUENTA_A], mpFetch,
  });
  BASE = `http://127.0.0.1:${instance.port}`;
  await instance.ready;
  planes = createPlanes({ pool: db });
  await limpiar();
  await db.query("DELETE FROM ajustes WHERE clave IN ('venta_contenido', 'comision')");
  assert.equal((await admin('PUT', '/ajustes/prelanzamiento', { valor: { activo: false } })).status, 200);
  normal = await acompanante('Normal');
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

describe('Crear acompañante de prueba', () => {
  test('pide sesión de admin, JSON, la cabecera del panel y mismo origen; si falla no crea nada', async () => {
    const antes = Number((await fila('SELECT count(*)::int AS n FROM cuentas')).n);
    const url = BASE + A + '/api/acompanantes/crear-prueba';
    const intentos = [
      [await admin('POST', '/acompanantes/crear-prueba', {}, { auth: null }), 401],
      [await admin('POST', '/acompanantes/crear-prueba', {}, { auth: 'Basic ' + Buffer.from(`${USER}:otra-clave-larga-mala`).toString('base64') }), 401],
      [await admin('POST', '/acompanantes/crear-prueba', {}, { csrf: false }), 403],
      // desde otro origen (un sitio ajeno que le pega al admin con su sesión)
      [await fetch(url, { method: 'POST', body: '{}', headers: { authorization: AUTH, 'content-type': 'application/json', 'x-sr-admin': '1', origin: 'https://sitio-ajeno.example' } }), 403],
      [await fetch(url, { method: 'POST', body: '{}', headers: { authorization: AUTH, 'content-type': 'text/plain', 'x-sr-admin': '1', origin: BASE } }), 403],
      // el sitio no tiene ninguna forma de crearla (ni sin la dirección secreta del admin)
      [await fetch(BASE + '/api/acompanantes/crear-prueba', { method: 'POST', body: '{}', headers: { authorization: AUTH, 'content-type': 'application/json', 'x-sr-admin': '1', 'x-sr': '1', origin: BASE } }), 404],
    ];
    for (const [r, status] of intentos) assert.equal(r.status, status);
    assert.equal(Number((await fila('SELECT count(*)::int AS n FROM cuentas')).n), antes, 'ningún intento crea una cuenta');
    assert.equal((await admin('GET', '/acompanantes/crear-prueba')).status, 404, 'GET no es una forma de crearla');
  });

  test('un clic crea la cuenta: sin email real, publicada, verificada, con plan Star sin vencimiento y marcada de prueba', async () => {
    const n = await siguienteNumero();
    const antes = Date.now();
    const r = await crear();
    assert.equal(r.status, 201);
    const j = await r.json(); creadas.push(j.cuentaId);
    assert.equal(j.ok, true); assert.equal(j.displayName, `Prueba ${n}`); assert.equal(j.slug, `prueba-${n}`);
    assert.match(j.cuentaId, /^[0-9a-f-]{36}$/);

    // La cuenta: identidad interna que nunca recibe nada, contraseña que no sirve, email confirmado
    const c = await cuentaDb(j.cuentaId);
    assert.match(c.email, EMAIL_PRUEBA); assert.equal(c.email, `prueba-${j.cuentaId}@prueba.invalid`);
    assert.ok(c.email_verificado, 'email confirmado'); assert.equal(c.estado, 'activa');
    assert.ok(c.acepto_terminos); assert.equal(c.mayor_edad_declarada, true); assert.ok(c.guia_vista, 'sin guía de primeros pasos');
    assert.ok(!c.pass_hash.startsWith('scrypt$'), 'la contraseña no tiene el formato de una real');
    assert.ok(c.pass_hash.length >= 40);

    // El perfil: publicado, verificado, de prueba, con datos mínimos válidos
    const p = await perfilDb(j.cuentaId);
    assert.equal(p.estado, 'publicado'); assert.equal(p.verificacion, 'verificada'); assert.equal(p.prueba, true); assert.equal(p.oculto, false);
    assert.ok(p.publicado_en && new Date(p.publicado_en).getTime() >= antes - 5000);
    assert.equal(p.verificacion_limite, null); assert.equal(p.pausado_por, null); assert.equal(p.motivo_rechazo, null);
    assert.equal(p.slug, j.slug);
    const d = p.datos;
    assert.equal(d.displayName, `Prueba ${n}`); assert.equal(d.genero, 'mujer'); assert.equal(d.tipo, 'acompanante');
    assert.ok(edadDe(d.fechaNacimiento) >= 18, 'mayor de edad');
    assert.equal(d.pais, 'argentina');
    const ciudad = await fila('SELECT * FROM ubicaciones WHERE id = $1', [d.ciudad]);
    const provincia = await fila('SELECT * FROM ubicaciones WHERE id = $1', [d.provincia]);
    assert.ok(ciudad && ciudad.activa, 'la ciudad existe en el catálogo y está activa'); assert.ok(provincia && provincia.activa && provincia.tipo === 'provincia');
    assert.ok(!d.whatsapp && !d.telegram, 'sin WhatsApp ni Telegram: no se confunde con el teléfono de nadie');

    // Plan Star vigente que no vence
    const subs = (await db.query('SELECT * FROM suscripciones WHERE cuenta_id = $1', [j.cuentaId])).rows;
    assert.equal(subs.length, 1);
    assert.equal(subs[0].plan, 'S'); assert.equal(subs[0].estado, 'activa'); assert.equal(subs[0].periodo, 'manual'); assert.equal(subs[0].origen, 'manual');
    assert.equal(subs[0].renovacion_auto, false);
    assert.ok(new Date(subs[0].desde).getTime() <= Date.now(), 'ya está vigente');
    assert.ok(new Date(subs[0].hasta).getTime() > Date.now() + 50 * 365 * 24 * 3600 * 1000, 'más de 50 años: no vence');
    assert.match(subs[0].nota, /prueba/i); assert.match(subs[0].nota, new RegExp(USER));
    assert.equal(await planes.planEfectivo(j.cuentaId), 'S');
    assert.equal(await planes.resumenPlan(j.cuentaId).then((x) => x.efectivo), 'S');

    // Verificación aprobada a mano, sin archivos
    const vs = (await db.query('SELECT * FROM verificaciones WHERE cuenta_id = $1', [j.cuentaId])).rows;
    assert.equal(vs.length, 1); assert.equal(vs[0].estado, 'aprobada'); assert.equal(vs[0].manual, true); assert.equal(vs[0].revisado_por, USER);
    assert.equal(vs[0].selfie_ruta, null); assert.equal(vs[0].documento_ruta, null); assert.equal(vs[0].dorso_ruta, null);

    // Sin ruido: ni notificaciones ni avisos de plan
    assert.equal(Number((await fila('SELECT count(*)::int AS n FROM notificaciones WHERE cuenta_id = $1', [j.cuentaId])).n), 0);
    assert.ok(LOGS.some((l) => l.includes('acompañante de prueba creada') && l.includes(j.cuentaId) && l.includes(USER)), 'queda en el log');
  });

  test('el admin la ve en la lista y en la ficha, sin email', async () => {
    const j = await crearOk();
    const lista = await (await admin('GET', '/acompanantes?q=' + encodeURIComponent(j.displayName))).json();
    const it = lista.items.find((x) => x.cuentaId === j.cuentaId);
    assert.ok(it); assert.equal(it.prueba, true); assert.equal(it.sinEmail, true); assert.equal(it.estado, 'publicado'); assert.equal(it.verificacion, 'verificada'); assert.equal(it.plan, 'S');
    assert.equal(it.displayName, j.displayName); assert.equal(it.whatsapp, null); assert.equal(it.cuentaEstado, 'activa');
    const ficha = await (await admin('GET', '/acompanantes/' + j.cuentaId)).json();
    assert.equal(ficha.perfil.prueba, true); assert.equal(ficha.cuenta.sinEmail, true); assert.equal(ficha.cuenta.emailVerificado !== null, true);
    assert.equal(ficha.plan, 'S'); assert.equal(ficha.verificaciones.length, 1); assert.equal(ficha.verificaciones[0].manual, true);
    assert.equal(ficha.perfil.estado, 'publicado'); assert.equal(ficha.perfil.verificacion, 'verificada');
    // Una cuenta con email real no es "sin email"
    const comun = (await (await admin('GET', '/acompanantes?q=zzpc-')).json()).items.find((x) => x.cuentaId === normal.id);
    assert.equal(comun.sinEmail, false); assert.equal(comun.prueba, false);
    assert.equal((await (await admin('GET', '/acompanantes/' + normal.id)).json()).cuenta.sinEmail, false);
  });

  test('se numeran Prueba 1, Prueba 2…: la que sigue; varias a la vez no se pisan (nombre, slug y email distintos)', async () => {
    const n = await siguienteNumero();
    const a = await crearOk(); const b = await crearOk();
    assert.deepEqual([a.displayName, b.displayName], [`Prueba ${n}`, `Prueba ${n + 1}`]);
    assert.notEqual(a.slug, b.slug);
    const tres = await Promise.all([crear(), crear(), crear()]);
    const js = [];
    for (const r of tres) { assert.equal(r.status, 201, await r.clone().text()); const j = await r.json(); creadas.push(j.cuentaId); js.push(j); }
    assert.equal(new Set(js.map((x) => x.displayName)).size, 3, 'nombres distintos');
    assert.equal(new Set(js.map((x) => x.slug)).size, 3, 'slugs distintos');
    assert.deepEqual(js.map((x) => Number(x.displayName.split(' ')[1])).sort((x, y) => x - y), [n + 2, n + 3, n + 4]);
    // Si el slug ya está tomado por otra, sigue con otro: no falla
    await db.query('UPDATE perfiles SET slug = $2 WHERE cuenta_id = $1', [normal.id, `prueba-${n + 5}`]);
    try {
      const c = await crearOk();
      assert.equal(c.displayName, `Prueba ${n + 5}`); assert.equal(c.slug, `prueba-${n + 5}-2`);
    } finally { await db.query('UPDATE perfiles SET slug = $2 WHERE cuenta_id = $1', [normal.id, normal.slug]); }
  });

  test('sin Capital Federal activa usa la primera ciudad activa del catálogo', async () => {
    await db.query("UPDATE ubicaciones SET activa = false WHERE id = 'ciudad-de-buenos-aires'"); invalidarCatalogos();
    try {
      const j = await crearOk();
      const d = (await perfilDb(j.cuentaId)).datos;
      assert.notEqual(d.ciudad, 'ciudad-de-buenos-aires');
      const ciudad = await fila('SELECT * FROM ubicaciones WHERE id = $1', [d.ciudad]);
      assert.equal(ciudad.tipo, 'ciudad'); assert.equal(ciudad.activa, true);
      assert.ok(d.provincia && d.pais);
    } finally { await db.query("UPDATE ubicaciones SET activa = true WHERE id = 'ciudad-de-buenos-aires'"); invalidarCatalogos(); }
  });

  test('no es un registro: no suma a los registros, a los contadores del admin, a las verificaciones ni al cupo Star', async () => {
    const antes = await numeros();
    const cupoAntes = await planes.cupoStar('ciudad-de-buenos-aires');
    const j = await crearOk();
    const despues = await numeros();
    assert.deepEqual(despues, antes, 'los números del admin no se mueven');
    const cupo = await planes.cupoStar('ciudad-de-buenos-aires');
    assert.equal(cupo.ocupadas, cupoAntes.ocupadas, 'no ocupa un lugar Star de verdad');
    const stars = await (await admin('GET', '/stars')).json();
    assert.ok(!JSON.stringify(stars).includes(j.slug), 'no sale en Admin → Stars');
    // El contraste: una acompañante común con el mismo plan sí suma a todo
    const real = await acompanante('Contraste');
    const conReal = await numeros();
    assert.equal(conReal.registros, antes.registros + 1); assert.equal(conReal.total, antes.total + 1); assert.equal(conReal.publicadas, antes.publicadas + 1);
    assert.equal(conReal.activas, antes.activas + 1); assert.equal(conReal.starsListados, antes.starsListados + 1); assert.equal(conReal.planesS, antes.planesS + 1);
    assert.equal((await planes.cupoStar('ciudad-de-buenos-aires')).ocupadas, cupoAntes.ocupadas + 1);
    await db.query('DELETE FROM cuentas WHERE id = $1', [real.id]);
    // Y si se le saca la marca, pasa a contar como cualquier otra
    await db.query('UPDATE perfiles SET prueba = false WHERE cuenta_id = $1', [j.cuentaId]);
    try { assert.equal((await numeros()).total, antes.total + 1); assert.equal((await planes.cupoStar('ciudad-de-buenos-aires')).ocupadas, cupoAntes.ocupadas + 1); }
    finally { await db.query('UPDATE perfiles SET prueba = true WHERE cuenta_id = $1', [j.cuentaId]); }
  });

  test('para el público no existe; con el modo prueba prendido (cookie del admin) se ve como cualquier perfil', async () => {
    const j = await crearOk();
    invalidarSitio();
    // Sin el modo prueba: ni en el estado del sitio, ni por API, ni por link directo, ni en el mapa del sitio
    const e = await (await get('/api/sitio/estado')).json();
    assert.ok(e.perfiles.some((x) => x.slug === normal.slug), 'la común sí');
    assert.ok(!JSON.stringify(e).includes(j.slug) && !JSON.stringify(e).includes(j.cuentaId));
    assert.equal((await get('/api/sitio/perfil/' + j.slug)).status, 404);
    for (const pre of ['/perfil/', '/en/profile/', '/pt/perfil/']) assert.equal((await get(pre + j.slug)).status, 404, pre);
    assert.ok(!(await (await get('/sitemap.xml')).text()).includes(j.slug));
    // El botón "Ver el sitio en modo prueba" de la ficha: la cookie firmada de 12 horas
    const m = await admin('POST', `/acompanantes/${j.cuentaId}/modo-prueba`, {});
    assert.equal(m.status, 200, await m.clone().text());
    const modo = galleta(setCookies(m, 'sr_modo_prueba')[0]);
    // Con el modo prueba: sí, como un perfil público más (publicado, verificado, Star), sin fotos ni contacto
    const ep = await get('/api/sitio/estado-prueba', { cookie: modo });
    assert.equal(ep.status, 200);
    const p = (await ep.json()).perfiles.find((x) => x.slug === j.slug);
    assert.ok(p, 'viaja en el estado del modo prueba');
    assert.equal(p.cuentaId, j.cuentaId); assert.equal(p.displayName, j.displayName); assert.equal(p.verificada, true);
    assert.equal(p.plan, 'S'); assert.ok(Array.isArray(p.fotos) && p.fotos.length === 0);
    assert.ok(Number(p.edad) >= 18); assert.equal(p.ubicacionIds.provincia, (await perfilDb(j.cuentaId)).datos.provincia);
    const pr = await get('/api/sitio/perfil/' + j.slug, { cookie: modo });
    assert.equal(pr.status, 200); assert.equal((await pr.json()).slug, j.slug);
    for (const pre of ['/perfil/', '/en/profile/', '/pt/perfil/']) {
      const pg = await get(pre + j.slug, { cookie: modo });
      assert.equal(pg.status, 200, pre); assert.match(await pg.text(), /data-modo-prueba/, pre);
    }
    // Una cuenta normal no tiene modo prueba, y el modo prueba de otra cookie tampoco sirve
    assert.equal((await admin('POST', `/acompanantes/${normal.id}/modo-prueba`, {})).status, 409);
  });
});

describe('Entrar a su panel', () => {
  test('pide sesión de admin, JSON, la cabecera del panel y mismo origen; si falla no deja ninguna cookie', async () => {
    const j = await crearOk();
    const url = BASE + A + `/api/acompanantes/${j.cuentaId}/entrar-panel`;
    const intentos = [
      [await entrar(j.cuentaId, { auth: null }), 401],
      [await entrar(j.cuentaId, { auth: 'Basic ' + Buffer.from(`${USER}:otra-clave-larga-mala`).toString('base64') }), 401],
      [await entrar(j.cuentaId, { csrf: false }), 403],
      [await fetch(url, { method: 'POST', body: '{}', headers: { authorization: AUTH, 'content-type': 'application/json', 'x-sr-admin': '1', origin: 'https://sitio-ajeno.example' } }), 403],
      [await fetch(url, { method: 'POST', body: '{}', headers: { authorization: AUTH, 'content-type': 'text/plain', 'x-sr-admin': '1', origin: BASE } }), 403],
      // la cabecera del sitio (X-SR) no vale: es la del panel de admin
      [await fetch(url, { method: 'POST', body: '{}', headers: { authorization: AUTH, 'content-type': 'application/json', 'x-sr': '1', origin: BASE } }), 403],
    ];
    for (const [r, status] of intentos) { assert.equal(r.status, status); assert.deepEqual(r.headers.getSetCookie(), []); }
    // El sitio no tiene ninguna forma de abrir esa sesión (ni el admin sin su dirección secreta)
    for (const p of [`/api/acompanantes/${j.cuentaId}/entrar-panel`, `/api/cuenta/entrar-panel/${j.cuentaId}`, `/api/cuenta/entrar-panel`, `/api/sitio/entrar-panel`]) {
      for (const m of ['GET', 'POST']) {
        const r = await fetch(BASE + p, { method: m, body: m === 'POST' ? '{}' : undefined, headers: { authorization: AUTH, 'content-type': 'application/json', 'x-sr': '1', 'x-sr-admin': '1', origin: BASE, 'user-agent': UA, 'cf-connecting-ip': ipAzar() } });
        assert.ok(r.status >= 400, m + ' ' + p); assert.deepEqual(r.headers.getSetCookie(), [], m + ' ' + p);
      }
    }
    assert.equal(Number((await fila('SELECT count(*)::int AS n FROM sesiones WHERE cuenta_id = $1', [j.cuentaId])).n), 0, 'ningún intento abrió una sesión');
  });

  test('solo para cuentas de prueba: 404 si no existe, 409 si no es de prueba (y no abre ninguna sesión)', async () => {
    for (const id of [UUID_NO_EXISTE, 'no-es-un-id']) {
      const r = await entrar(id);
      assert.equal(r.status, 404, id); assert.deepEqual(r.headers.getSetCookie(), []);
    }
    const r = await entrar(normal.id);
    assert.equal(r.status, 409); assert.match((await r.json()).error, /de prueba/); assert.deepEqual(r.headers.getSetCookie(), []);
    assert.equal(Number((await fila('SELECT count(*)::int AS n FROM sesiones WHERE cuenta_id = $1', [normal.id])).n), 0);
    // Si se le saca la marca a una cuenta de prueba, deja de servir; con la marca puesta, vuelve a servir
    const j = await crearOk();
    assert.equal((await entrar(j.cuentaId)).status, 200);
    await db.query('UPDATE perfiles SET prueba = false WHERE cuenta_id = $1', [j.cuentaId]);
    try { const x = await entrar(j.cuentaId); assert.equal(x.status, 409); assert.deepEqual(x.headers.getSetCookie(), []); }
    finally { await db.query('UPDATE perfiles SET prueba = true WHERE cuenta_id = $1', [j.cuentaId]); }
    // Una cuenta dada de baja no se puede abrir
    await db.query("UPDATE cuentas SET estado = 'baja' WHERE id = $1", [j.cuentaId]);
    try { const x = await entrar(j.cuentaId); assert.equal(x.status, 409); assert.deepEqual(x.headers.getSetCookie(), []); }
    finally { await db.query("UPDATE cuentas SET estado = 'activa' WHERE id = $1", [j.cuentaId]); }
  });

  test('abre una sesión normal de acompañante: cookie sr_sesion (HttpOnly, SameSite=Lax, de todo el sitio, 30 días) y su panel responde', async () => {
    const j = await crearOk();
    const antes = Date.now();
    const s = await sesionDe(j.cuentaId);
    assert.deepEqual(await s.respuesta.clone().json(), { ok: true, url: '/panel' });
    assert.match(s.setCookie, /^sr_sesion=[A-Za-z0-9_-]{20,100}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/, 'el sitio es https: Secure');
    // En la base solo queda el hash del token, para esa cuenta, con vencimiento a 30 días
    const token = s.cookie.split('=')[1];
    const ses = (await db.query('SELECT * FROM sesiones WHERE cuenta_id = $1', [j.cuentaId])).rows;
    assert.equal(ses.length, 1);
    assert.ok(ses[0].token_hash.equals(crypto.createHash('sha256').update(token).digest()));
    assert.ok(Math.abs(new Date(ses[0].expira).getTime() - (antes + 30 * 24 * 3600 * 1000)) < 60000);
    assert.ok((await cuentaDb(j.cuentaId)).ultimo_login, 'queda como último ingreso');
    assert.ok(LOGS.some((l) => l.includes('sesión del panel abierta como cuenta de prueba') && l.includes(j.cuentaId) && l.includes(USER)), 'queda en el log');
    assert.ok(!LOGS.some((l) => l.includes(token)), 'el token nunca va al log');

    // El panel: /api/cuenta/yo con la cookie
    const yo = await cuenta(s.cookie, '/yo');
    assert.equal(yo.status, 200);
    const c = (await yo.json()).cuenta;
    assert.equal(c.id, j.cuentaId); assert.equal(c.estado, 'activa'); assert.equal(c.perfil.slug, j.slug); assert.equal(c.perfil.estado, 'publicado');
    assert.equal(c.perfil.verificacion, 'verificada'); assert.equal(c.perfil.datos.displayName, j.displayName); assert.equal(c.guia.abrir, false);
    assert.equal(c.plan.efectivo, 'S'); assert.ok(c.perfil.edad >= 18);
    assert.equal(c.perfil.ubicacion.ciudad.id, (await perfilDb(j.cuentaId)).datos.ciudad);
    // Sin la cookie, el panel no la conoce
    assert.equal((await cuenta('', '/yo')).status, 401);
    // Las pantallas del panel que dependen de la cuenta
    assert.equal((await cuenta(s.cookie, '/planes')).status, 200);
    const pn = await (await cuenta(s.cookie, '/planes')).json();
    assert.equal(pn.efectivo, 'S'); assert.equal(pn.base.plan, 'S');
    assert.equal((await cuenta(s.cookie, '/contenido')).status, 200);
    assert.equal((await cuenta(s.cookie, '/numeros')).status, 200);
    // El panel (la página del sitio) abre con cualquier navegador: es el mismo SPA
    assert.equal((await get('/panel', { cookie: s.cookie })).status, 200);
    // Salir cierra esa sesión
    const so = await cuentaPost(s.cookie, '/logout');
    assert.equal(so.status, 200);
    assert.equal((await cuenta(s.cookie, '/yo')).status, 401);
  });

  test('reemplaza la sesión de acompañante que ese navegador tenía: la anterior se cierra y queda la nueva', async () => {
    const a = await crearOk(); const b = await crearOk();
    const sa = await sesionDe(a.cuentaId);
    assert.equal((await cuenta(sa.cookie, '/yo')).status, 200);
    // El mismo navegador (con la cookie de A) entra al panel de B
    const sb = await sesionDe(b.cuentaId, { cookie: sa.cookie });
    assert.notEqual(sb.cookie, sa.cookie);
    assert.equal((await cuenta(sa.cookie, '/yo')).status, 401, 'la sesión de A ya no sirve');
    assert.equal(Number((await fila('SELECT count(*)::int AS n FROM sesiones WHERE cuenta_id = $1', [a.cuentaId])).n), 0);
    const yo = await (await cuenta(sb.cookie, '/yo')).json();
    assert.equal(yo.cuenta.id, b.cuentaId);
    // También reemplaza la de una acompañante real que ese navegador tuviera abierta
    const token = crypto.randomBytes(32).toString('base64url');
    await db.query("INSERT INTO sesiones (token_hash, cuenta_id, expira) VALUES ($1, $2, now() + interval '1 day')", [crypto.createHash('sha256').update(token).digest(), normal.id]);
    assert.equal((await cuenta('sr_sesion=' + token, '/yo')).status, 200);
    const sc = await sesionDe(a.cuentaId, { cookie: 'sr_sesion=' + token });
    assert.equal((await cuenta('sr_sesion=' + token, '/yo')).status, 401, 'la sesión de la real se cerró en ese navegador');
    assert.equal((await cuenta(sc.cookie, '/yo')).status, 200);
    // Entrar dos veces a la misma cuenta (sin cookie) deja dos sesiones válidas, como dos navegadores
    const s1 = await sesionDe(b.cuentaId); const s2 = await sesionDe(b.cuentaId);
    assert.equal((await cuenta(s1.cookie, '/yo')).status, 200); assert.equal((await cuenta(s2.cookie, '/yo')).status, 200);
  });

  test('es la única forma de entrar: no se puede por contraseña ni por el reseteo de contraseña', async () => {
    const j = await crearOk();
    const email = (await cuentaDb(j.cuentaId)).email;
    const hash = (await cuentaDb(j.cuentaId)).pass_hash;
    const login = (password) => fetch(BASE + '/api/cuenta/login', { method: 'POST', body: JSON.stringify({ email, password }), headers: { 'content-type': 'application/json', 'x-sr': '1', origin: BASE, 'user-agent': UA, 'cf-connecting-ip': ipAzar() } });
    for (const pw of ['', 'prueba', 'Prueba1234567', email, hash, hash.slice(1), 'scrypt$32768$8$1$AAAA$AAAA']) {
      const r = await login(pw);
      assert.equal(r.status, 401, JSON.stringify(pw).slice(0, 40)); assert.deepEqual(r.headers.getSetCookie(), []);
    }
    // "Olvidé mi contraseña" responde igual que con cualquier email y no manda nada (la dirección .invalid no recibe)
    const antesMails = mailsEnviados.length; const antesStub = MAILS.length;
    const ol = await fetch(BASE + '/api/cuenta/olvide', { method: 'POST', body: JSON.stringify({ email }), headers: { 'content-type': 'application/json', 'x-sr': '1', origin: BASE, 'user-agent': UA, 'cf-connecting-ip': ipAzar() } });
    assert.equal(ol.status, 200);
    assert.equal(mailsEnviados.length, antesMails); assert.equal(MAILS.length, antesStub);
    assert.ok(!mailsEnviados.some((m) => m.to === email));
    // Y nadie se puede registrar con esa dirección para quedarse con la cuenta
    const reg = await fetch(BASE + '/api/cuenta/registro', { method: 'POST', body: JSON.stringify({ email, password: 'Una-clave-larga-123', aceptaTerminos: true, mayorEdad: true, displayName: 'Otra', fechaNacimiento: '1995-01-01', genero: 'mujer', tipo: 'acompanante' }), headers: { 'content-type': 'application/json', 'x-sr': '1', origin: BASE, 'user-agent': UA, 'cf-connecting-ip': ipAzar() } });
    assert.ok(reg.status === 201 || reg.status === 200, 'misma respuesta que con cualquier email: ' + reg.status);
    assert.equal((await fila('SELECT count(*)::int AS n FROM cuentas WHERE email = $1', [email])).n, 1, 'no se crea otra cuenta con ese email');
    assert.equal((await perfilDb(j.cuentaId)).datos.displayName, j.displayName);
  });

  test('desde su panel se pueden crear packs: conecta Mercado Pago, crea el pack y lo ve en su lista', async () => {
    const j = await crearOk();
    const s = await sesionDe(j.cuentaId);
    const panel0 = await (await cuenta(s.cookie, '/contenido')).json();
    assert.equal(panel0.disponible, true); assert.deepEqual(panel0.items, []);
    // Conectar Mercado Pago (simulado): ida y vuelta con el state, con la sesión real
    const c1 = await cuentaPost(s.cookie, '/contenido/mp/conectar');
    assert.equal(c1.status, 200, await c1.clone().text());
    const st = new URL((await c1.json()).url).searchParams.get('state');
    const code = 'code-' + crypto.randomBytes(4).toString('hex');
    MP.codigos.set(code, { access: 'AT-' + crypto.randomBytes(4).toString('hex'), refresh: 'RT-' + crypto.randomBytes(4).toString('hex'), user: 7000 + Math.floor(Math.random() * 1000) });
    const cb = await cuenta(s.cookie, `/contenido/mp/callback?code=${code}&state=${st}`);
    assert.equal(cb.status, 303); assert.equal(cb.headers.get('location'), '/panel/contenido?mp=ok');
    // Crear packs
    const r = await cuentaPost(s.cookie, '/contenido/items', { titulo: 'Pack de fotos', descripcion: 'Diez fotos', precio: 5000, link: 'https://drive.example.com/carpeta/abc' });
    assert.equal(r.status, 201, await r.clone().text());
    const item = (await r.json()).item;
    assert.equal(item.titulo, 'Pack de fotos');
    const r2 = await cuentaPost(s.cookie, '/contenido/items', { titulo: 'Segundo pack', descripcion: 'Videos', precio: 8000, link: 'https://drive.example.com/carpeta/def' });
    assert.equal(r2.status, 201, await r2.clone().text());
    const panel = await (await cuenta(s.cookie, '/contenido')).json();
    assert.deepEqual(panel.items.map((x) => x.titulo).sort(), ['Pack de fotos', 'Segundo pack']);
    assert.ok(panel.max == null || panel.max >= 2, 'el plan Star admite packs');
    // Sin sesión (o con la de otra) no se puede
    assert.equal((await cuentaPost('', '/contenido/items', { titulo: 'x', descripcion: 'y', precio: 5000, link: 'https://drive.example.com/z' })).status, 401);
    // Y el pack de una cuenta de prueba viaja al sitio solo con el modo prueba
    invalidarSitio();
    const m = await admin('POST', `/acompanantes/${j.cuentaId}/modo-prueba`, {});
    const modo = galleta(setCookies(m, 'sr_modo_prueba')[0]);
    assert.equal((await get('/api/sitio/perfil/' + j.slug)).status, 404);
    assert.equal((await get('/api/sitio/perfil/' + j.slug, { cookie: modo })).status, 200);
  });
});

describe('no sale ningún email ni aviso hacia una cuenta de prueba', () => {
  test('esEmailInvalido: solo las direcciones del dominio reservado .invalid', () => {
    for (const x of ['prueba-1@prueba.invalid', 'A@B.INVALID', ' x@y.invalid ', 'Nombre <a@b.invalid>', 'prueba-x@prueba.invalid\n']) assert.equal(esEmailInvalido(x), true, x);
    for (const x of ['a@b.com', 'a@invalid', 'a@invalid.com', 'a@b.invalid.com', 'invalid@b.com', 'a@b.com.ar', '', '   ', null, undefined, 0, {}]) assert.equal(esEmailInvalido(x), false, String(x));
  });

  test('sendMail descarta la dirección sin intentar enviarla ni guardarla; una real sigue igual', async () => {
    const n = mailsEnviados.length;
    const r = await sendMail({ to: 'prueba-x@prueba.invalid', subject: 'Hola', text: 'texto https://sexyrose.test/x' });
    assert.deepEqual(r, { ok: false, omitido: true });
    assert.equal(mailsEnviados.length, n);
    const real = await sendMail({ to: 'real@example.com', subject: 'Hola', text: 'texto' });
    assert.equal(real.ok, false); assert.equal(real.simulado, true);
    assert.equal(mailsEnviados.length, n + 1); assert.equal(mailsEnviados.at(-1).to, 'real@example.com');
  });

  test('los avisos del sistema (planes, créditos, cuenta, admin) no salen hacia ella; hacia una cuenta común, sí', async () => {
    const j = await crearOk();
    const email = (await cuentaDb(j.cuentaId)).email;
    // El sendMail del servidor (config.sendMail): asignar un plan y avisar al vencer
    const antes = MAILS.length;
    let r = await admin('POST', `/acompanantes/${j.cuentaId}/plan`, { plan: 'C', dias: 3, nota: 'prueba' });
    assert.equal(r.status, 200, await r.clone().text());
    r = await admin('POST', `/acompanantes/${normal.id}/plan`, { plan: 'D', dias: 3, nota: 'contraste' });
    assert.equal(r.status, 200, await r.clone().text());
    const nuevos = MAILS.slice(antes);
    assert.ok(nuevos.some((m) => m.to === (normal.email)), 'el contraste: a la común sí le sale el aviso');
    assert.ok(!nuevos.some((m) => m.to === email), 'a la cuenta de prueba no le sale nada');
    // La tarea periódica de planes (la del servidor): a las dos les quedan 3 días de plan y se les avisa, pero a ella no le sale el email
    const antesV = MAILS.length;
    const venc = await instance.ctx.planes.ejecutarVencimientos();
    assert.ok(venc.avisosVence3 >= 2, 'el aviso "vence en 3 días" corrió para las dos');
    const deVence = MAILS.slice(antesV);
    assert.ok(deVence.some((m) => m.to === normal.email && /vence/.test(m.subject)), 'el contraste: a la común sí le sale');
    assert.ok(!deVence.some((m) => m.to === email), 'a la cuenta de prueba no');
    // Mensaje del admin por email (ficha y Difusión): a ella no sale; a la común sí (simulado, sin clave de Mailgun)
    const antesMails = mailsEnviados.length;
    const me = await admin('POST', '/acompanantes/mensaje-email', { ids: [j.cuentaId, normal.id], texto: 'Hola, probando.' });
    assert.equal(me.status, 200);
    const cuerpo = await me.json();
    assert.equal(cuerpo.enviados, 1); assert.deepEqual(cuerpo.fallidos, [j.cuentaId]);
    assert.ok(!mailsEnviados.slice(antesMails).some((m) => m.to === email));
    assert.ok(mailsEnviados.slice(antesMails).some((m) => m.to === normal.email));
    // Confirmar el email desde el admin no aplica: no hay un email para confirmar
    const ce = await admin('POST', `/acompanantes/${j.cuentaId}/email`, { email });
    assert.equal(ce.status, 409, 'ya está confirmado');
    // Ningún aviso quedó guardado para ella (las notificaciones del panel de sus cambios de plan sí: es la cuenta)
    assert.ok(!MAILS.some((m) => m.to === email) && !mailsEnviados.some((m) => m.to === email));
  });

  test('eliminar la cuenta de prueba desde el admin funciona y avisa que el email no salió', async () => {
    const j = await crearOk();
    const email = (await cuentaDb(j.cuentaId)).email;
    const r = await admin('POST', `/acompanantes/${j.cuentaId}/eliminar`, { motivo: 'Cuenta de prueba que ya no hace falta' });
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal((await r.json()).mail, false, 'sin email: el aviso no sale');
    assert.equal(await cuentaDb(j.cuentaId), undefined);
    assert.ok(!mailsEnviados.some((m) => m.to === email) && !MAILS.some((m) => m.to === email));
    await db.query('DELETE FROM cuentas_eliminadas WHERE email = $1', [email]);
  });
});

describe('el panel de admin', () => {
  test('Admin → Acompañantes: botón "Crear acompañante de prueba" con confirmación; ficha: "Entrar a su panel" solo para las de prueba, con la sesión reemplazada en el texto', async () => {
    const src = await fs.readFile(path.join(MVP, 'prod-admin.js'), 'utf8');
    // La lista: el botón va en el encabezado, junto a Difusión y Actualizar
    assert.match(src, /data-action="prodAcCrearPrueba">\$\{icon\('plus'\)\} Crear acompañante de prueba<\/button>/);
    assert.match(src, /\$\{crearPrueba\}\$\{difusion\}\$\{actualizar\('ac'\)\}/);
    const crearAcc = src.slice(src.indexOf('prodAcCrearPrueba(el) {'), src.indexOf('prodSusCancelar(el) {'));
    assert.match(crearAcc, /HH\.confirm\(/); assert.match(crearAcc, /HH\.api\('POST', '\/acompanantes\/crear-prueba', \{\}\)/);
    assert.match(crearAcc, /after\(\['ac'\]\);\s*HH\.go\('#admin\.acompanantes\.' \+ r\.cuentaId\)/, 'después de crearla, abre su ficha');
    assert.match(crearAcc, /\.catch\(\(e\) => \{ el\.disabled = false; fail\(e\); \}\)/);
    assert.match(crearAcc, /sin registro ni email/);
    // La ficha: solo con la marca, y llama al endpoint que abre la sesión
    assert.match(src, /\$\{p\.prueba \? `<div class="stack"[^`]*data-action="prodAcEntrarPanel" data-id="\$\{esc\(c\.id\)\}"[^`]*Entrar a su panel<\/button>/);
    const entrar = src.slice(src.indexOf('prodAcEntrarPanel(el) {'), src.indexOf('prodAcCrearPrueba(el) {'));
    assert.match(entrar, /HH\.confirm\(/); assert.match(entrar, /HH\.api\('POST', '\/acompanantes\/' \+ encodeURIComponent\(id\) \+ '\/entrar-panel', \{\}\)/);
    assert.match(entrar, /window\.open\(\(r && r\.url\) \|\| '\/panel', '_blank', 'noreferrer'\)/);
    assert.match(entrar, /se cierra y queda esta/, 'el texto de la confirmación avisa que reemplaza la sesión de acompañante de este navegador');
    assert.match(entrar, /\.catch\(\(e\) => \{ el\.disabled = false; fail\(e\); \}\)/);
    assert.match(entrar, /esc\(n\)/, 'el nombre va escapado en el texto de la confirmación');
    // Sin email: lista, tarjetas, ficha, encabezado, mensajes y Difusión
    assert.match(src, /r\.sinEmail \? '<span class="muted" title="Cuenta de prueba: no tiene email">Sin email<\/span>'/);
    assert.match(src, /r\.sinEmail \? 'Sin email \(cuenta de prueba\)'/);
    assert.match(src, /c\.sinEmail \? '<div><dt>Email<\/dt><dd><span class="muted">Sin email<\/span>/);
    assert.match(src, /\(d\.cuenta \|\| \{\}\)\.sinEmail \? 'cuenta de prueba, sin email'/);
    assert.match(src, /canal === 'telegram' \? ' · sin Telegram' : ' · sin email'/);
    // Lo que ya estaba sigue: el interruptor y el botón del modo prueba
    assert.match(src, /data-action="prodAcPrueba"/); assert.match(src, /data-action="prodAcModoPrueba" data-id="\$\{esc\(c\.id\)\}">/);
    // El texto no usa nada que el build del admin no puede llevar
    assert.ok(!/prod-metricas\.js|sr_origen|\/api\/sitio\/evento|modo-prueba\/salir/.test(src.slice(src.indexOf('prodAcEntrarPanel(el) {'), src.indexOf('prodSusCancelar(el) {'))));
  });

  test('builds: el admin lleva los dos botones y sigue sin los textos prohibidos; el sitio y la demo no los llevan', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'srpc-build-'));
    try {
      const MVPDIR = path.join(HERE, '..', '..', 'mvp');
      await fs.cp(path.join(MVPDIR, 'src'), path.join(tmp, 'src'), { recursive: true });
      await fs.copyFile(path.join(MVPDIR, 'build.py'), path.join(tmp, 'build.py'));
      const build = (env) => { execFileSync('python3', [path.join(tmp, 'build.py')], { cwd: tmp, env: { ...process.env, ...env }, stdio: 'ignore' }); };
      build({ HH_TARGET: 'admin' });
      const adm = await fs.readFile(path.join(tmp, 'build', 'admin.html'), 'utf8');
      assert.doesNotMatch(adm, /===== prod-modo-prueba\.js|modo-prueba\/salir|\/api\/sitio\/evento|prod-metricas\.js|sr_origen/);
      assert.match(adm, /prodAcCrearPrueba/); assert.match(adm, /Crear acompañante de prueba/); assert.match(adm, /\/acompanantes\/crear-prueba/);
      assert.match(adm, /prodAcEntrarPanel/); assert.match(adm, /Entrar a su panel/); assert.match(adm, /\/entrar-panel/);
      build({ HH_TARGET: 'sitio' });
      const sitio = await fs.readFile(path.join(tmp, 'build', 'sitio.html'), 'utf8');
      assert.doesNotMatch(sitio, /prodAcCrearPrueba|prodAcEntrarPanel|crear-prueba|entrar-panel/);
      build({ HH_TARGET: 'sitio', HH_SITIO_DEMO: '1' });
      const demo = await fs.readFile(path.join(tmp, 'build', 'sitio.html'), 'utf8');
      assert.doesNotMatch(demo, /prodAcCrearPrueba|prodAcEntrarPanel|crear-prueba|entrar-panel|===== prod-modo-prueba\.js|modo-prueba\/salir|\/api\/sitio\/evento|prod-metricas\.js/);
    } finally { await fs.rm(tmp, { recursive: true, force: true }); }
  });

  test('el servidor: las dos rutas son del admin (apiPost) y ningún archivo del sitio las menciona', async () => {
    const APP = path.join(HERE, '..');
    const f1 = await fs.readFile(path.join(APP, 'routes', 'admin-fase1.js'), 'utf8');
    assert.match(f1, /r\.post\('\/acompanantes\/crear-prueba', apiPost, ah\(/);
    assert.match(f1, /r\.post\('\/acompanantes\/:id\/entrar-panel', apiPost, ah\(/);
    assert.match(f1, /if \(!rows\[0\]\.prueba\) throw he\(409,/);
    for (const f of [['routes', 'cuenta.js'], ['routes', 'sitio.js'], ['routes', 'spa-sitio.js'], ['routes', 'cliente.js'], ['lib', 'auth.js']]) {
      const txt = await fs.readFile(path.join(APP, ...f), 'utf8');
      assert.ok(!/crear-prueba|entrar-panel/.test(txt), f.join('/'));
    }
  });
});
