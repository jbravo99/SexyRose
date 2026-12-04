// API pública del sitio: /api/sitio/...
//   GET  estado         → todo lo que el sitio público necesita (perfiles publicados con sus destacadas, historias activas, catálogos).
//                         Con la home provisoria prendida (ajustes.prelanzamiento: true) no trae perfiles, historias ni lugares.
//   GET  perfil/:slug   → un perfil publicado.
//   POST reporte        → denuncia sobre un perfil (misma tabla que /api/denuncia).
//   POST evento         → contador de tráfico (visitas, clics en WhatsApp/Telegram) sin datos personales.
// El estado se arma una vez cada 30 s como máximo; invalidarSitio() fuerza recalcularlo (lo llaman cuenta y admin).
import { paquete, enviar } from '../lib/compresion.js';
import express from 'express';
import { cargarCatalogos } from '../lib/catalogos.js';
import { perfilPublico } from '../lib/perfiles.js';
import { limitesDe, planesEfectivos, destacadosVigentes, PLANES_PREVIEW } from '../lib/planes-ref.js';
import { sameOrigin } from '../lib/auth.js';
import { mezclarPrecios, mezclarDestacado } from '../lib/planes.js';
import { mapaConfig } from '../lib/mapa.js';
import { prelanzamientoActivo } from '../lib/prelanzamiento.js';
import { ORIGENES, TIPOS_EVENTO, esBot, registrarEvento } from '../lib/metricas.js';

// Límite de eventos de tráfico por conexión (en memoria): alcanza de sobra para alguien que navega el sitio.
const EVENTOS_POR_IP = 120;
const EVENTOS_VENTANA = 10 * 60 * 1000;

const TTL = 30 * 1000;
let cache = null;
let cacheAt = 0;
let pending = null;

export function invalidarSitio() { cache = null; }

// Historias destacadas (lib/destacadas.js): server.js pasa la instancia al arrancar.
let destacadasInst = null;
export function configurarDestacadas(d) { destacadasInst = d; }

// Lugares activos donde hay perfiles publicados, con sus antepasados (país, provincia, zona), en el orden del catálogo
export function ubicacionesUsadas(cat, perfiles) {
  const usados = new Set();
  for (const p of perfiles) {
    const ids = p.ubicacionIds || {};
    for (const id of [ids.ciudad, ids.provincia, ids.pais]) {
      let cur = id ? cat.ubic.get(id) : null; let g = 0;
      while (cur && g++ < 10 && !usados.has(cur.id)) { usados.add(cur.id); cur = cur.padre ? cat.ubic.get(cur.padre) : null; }
    }
  }
  const lista = cat.ubicaciones.filter((u) => u.activa && usados.has(u.id));
  const acl = aclaraciones(lista, cat.ubic);
  return lista.map((u) => ({ id: u.id, nombre: u.nombre, tipo: u.tipo, padre: u.padre, lat: u.lat, lng: u.lng, orden: u.orden, slug: cat.slugs.get(u.id), ...(acl.has(u.id) ? { aclaracion: acl.get(u.id) } : {}) }));
}

/* Nombres repetidos entre los lugares que viajan al sitio (dos "Santa Rosa" en distintas provincias): cada uno lleva
   una aclaración (la provincia; si también se repite, el departamento; si no, el lugar que lo contiene) y el sitio
   muestra "Santa Rosa · Mendoza". Así el selector, los contadores, Cerca y los filtros, que trabajan con el nombre,
   nunca juntan dos lugares distintos. → Map(id → aclaración) */
export function aclaraciones(lista, ubic) {
  const clave = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const grupos = new Map();
  for (const u of lista) { const k = clave(u.nombre); if (!grupos.has(k)) grupos.set(k, []); grupos.get(k).push(u); }
  const out = new Map();
  const corto = (n) => String(n || '').replace(/^\s*provincia\s+de(l)?\s+/i, '');
  const provDe = (u) => { let cur = u.padre ? ubic.get(u.padre) : null; let g = 0; while (cur && g++ < 10) { if (cur.tipo === 'provincia') return corto(cur.nombre); cur = cur.padre ? ubic.get(cur.padre) : null; } return ''; };
  for (const g of grupos.values()) {
    if (g.length < 2) continue;
    const quien = g.filter((u) => u.tipo !== 'pais' && u.tipo !== 'provincia');
    const prov = new Map(quien.map((u) => [u.id, provDe(u)]));
    const veces = new Map(); for (const v of prov.values()) veces.set(v, (veces.get(v) || 0) + 1);
    for (const u of quien) {
      let a = prov.get(u.id);
      if (!a || veces.get(a) > 1) { const padre = u.padre ? ubic.get(u.padre) : null; a = [a, u.departamento || (padre && padre.tipo !== 'provincia' ? padre.nombre : '') || u.id].filter(Boolean).join(', '); }
      out.set(u.id, a);
    }
  }
  return out;
}

// Historia activa con la forma pública (video: url = MP4, urlMini = portada)
export const historiaPublica = (h) => ({
  id: h.id, cuentaId: h.cuenta_id, tipo: h.tipo || 'foto', url: h.url, urlMini: h.url_mini || h.url, texto: h.texto, creado: h.creado, expira: h.expira,
  ...(h.tipo === 'video' ? { segundos: h.segundos == null ? null : Number(h.segundos), ancho: h.ancho, alto: h.alto } : {}),
});

/* Perfiles con la forma pública (fotos y videos dentro del límite del plan, clip de la tarjeta, Destacado, historias
   destacadas) e historias activas, a partir de filas de perfiles (cuenta_id, slug, datos, actualizado, publicado_en).
   Lo usan el estado del sitio (solo los publicados) y la vista previa de la acompañante (GET /api/cuenta/vista-previa,
   solo su propio perfil, en cualquier estado): así la vista previa es exactamente lo que se publica. */
export async function perfilesPublicos(pool, planesInst, perfiles, cat) {
  const ids = perfiles.map((p) => p.cuenta_id);
  const [fotos, historias, planes, videos, previews, destacados] = await Promise.all([
    ids.length ? pool.query('SELECT cuenta_id, url, url_mini, ancho, alto FROM fotos WHERE cuenta_id = ANY($1) ORDER BY cuenta_id, orden, creado', [ids]) : { rows: [] },
    ids.length ? pool.query(
      "SELECT id, cuenta_id, tipo, url, url_mini, texto, segundos, ancho, alto, creado, expira FROM historias WHERE cuenta_id = ANY($1) AND estado = 'listo' AND expira > now() ORDER BY creado",
      [ids],
    ) : { rows: [] },
    planesEfectivos(ids, planesInst),
    ids.length ? pool.query(
      "SELECT id, cuenta_id, url, url_poster, segundos, ancho, alto, creado FROM videos WHERE cuenta_id = ANY($1) AND estado = 'listo' ORDER BY cuenta_id, orden, creado",
      [ids],
    ) : { rows: [] },
    ids.length ? pool.query("SELECT cuenta_id, url FROM previews WHERE cuenta_id = ANY($1) AND estado = 'listo' AND url IS NOT NULL", [ids]) : { rows: [] },
    destacadosVigentes(ids, planesInst),
  ]);
  // Destacadas: solo las que entran en el plan de cada una y con fotos o videos listos.
  const destacadasDe = destacadasInst ? await destacadasInst.publicas(ids, planes) : new Map();
  const previewDe = new Map(previews.rows.map((x) => [x.cuenta_id, x.url]));
  const videosDe = new Map();
  for (const v of videos.rows) { if (!videosDe.has(v.cuenta_id)) videosDe.set(v.cuenta_id, []); videosDe.get(v.cuenta_id).push(v); }
  const fotosDe = new Map();
  for (const f of fotos.rows) { if (!fotosDe.has(f.cuenta_id)) fotosDe.set(f.cuenta_id, []); fotosDe.get(f.cuenta_id).push(f); }
  const lista = perfiles.map((p) => {
    const plan = planes.get(p.cuenta_id) || 'E';
    // Si bajó de plan, se muestran solo las primeras fotos que entran en el límite (el resto queda guardado).
    const fs = (fotosDe.get(p.cuenta_id) || []).slice(0, limitesDe(plan).fotos);
    const vs = (videosDe.get(p.cuenta_id) || []).slice(0, limitesDe(plan).videos);
    // Clip de 5 s de la tarjeta: desde Plata (si baja a Bronce deja de verse; queda guardado).
    const preview = PLANES_PREVIEW.has(plan) && previewDe.get(p.cuenta_id) ? { url: previewDe.get(p.cuenta_id) } : null;
    // Destacado: atado al plan con el que se compró y a la provincia actual del perfil.
    const prov = String((p.datos && p.datos.provincia) || '').trim().toLowerCase();
    const destacado = (destacados.get(p.cuenta_id) || []).some((d) => d.plan === plan && String(d.provincia).trim().toLowerCase() === prov);
    const pub = perfilPublico({ cuentaId: p.cuenta_id, slug: p.slug, datos: p.datos, fotos: fs, videos: vs, preview, plan, destacado, actualizado: p.actualizado, publicadoEn: p.publicado_en }, cat.ubic);
    const hl = destacadasDe.get(p.cuenta_id);
    return hl ? { ...pub, destacadas: hl } : pub;
  });
  return { lista, historias: historias.rows };
}

export async function armarEstado(pool, planesInst) {
  const cat = await cargarCatalogos(pool);
  // Home provisoria (lib/prelanzamiento.js): sin perfiles, historias ni lugares; el sitio muestra solo la portada
  const pre = prelanzamientoActivo(cat.ajustes);
  const { rows: perfiles } = pre ? { rows: [] } : await pool.query(
    `SELECT p.cuenta_id, p.slug, p.datos, p.actualizado, p.publicado_en
       FROM perfiles p JOIN cuentas c ON c.id = p.cuenta_id
      WHERE p.estado = 'publicado' AND NOT p.oculto AND c.estado = 'activa'
      ORDER BY p.publicado_en DESC NULLS LAST, p.cuenta_id`,
  );
  const { lista, historias } = await perfilesPublicos(pool, planesInst, perfiles, cat);
  const aj = cat.ajustes;
  const mapa = mapaConfig();
  return {
    ahora: new Date().toISOString(),
    // Vista Mapa de Cerca (MAP_TILES_URL; sin ella no viene y el sitio muestra solo el radar)
    ...(mapa ? { mapa } : {}),
    ajustes: { portada: aj.portada ?? null, promo: aj.promo ?? '', precios: mezclarPrecios(aj.precios ?? null), destacado: mezclarDestacado(aj.destacado ?? null), textos_sitio: aj.textos_sitio ?? null, seo: aj.seo ?? null, prelanzamiento: pre },
    // Solo los lugares con al menos un perfil visible y los lugares que los contienen (con Georef hay más de 4000:
    // el selector, los contadores, el sitemap y el SEO solo necesitan estos). slug: dirección pública (/argentina/<slug>).
    ubicaciones: ubicacionesUsadas(cat, lista),
    // Las actividades (tabla categorias) no se publican: el sitio es de anuncios y no menciona qué se ofrece
    intereses: cat.interesesLista.map((i) => ({ id: i.id, nombre: i.nombre, nombreEn: i.nombre_en, nombrePt: i.nombre_pt, orden: i.orden })),
    perfiles: lista,
    historias: historias.map(historiaPublica),
  };
}

export async function estadoSitio(pool, planesInst) {
  if (cache && Date.now() - cacheAt < TTL) return cache;
  if (!pending) {
    pending = armarEstado(pool, planesInst).then((e) => { cache = e; cacheAt = Date.now(); return e; }).finally(() => { pending = null; });
  }
  return pending;
}

export function createSitioRouter(ctx) {
  const { pool, rl, ipHash, validateDenuncia, notify, config, state } = ctx;
  const rlEv = ctx.rlEventos || rl; // límite de los contadores de tráfico (aparte del general, ver server.js)
  const r = express.Router();
  const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  r.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (state && !state.dbReady) return res.status(503).json({ ok: false, error: 'El servicio no está disponible en este momento.' });
    next();
  });

  // El estado es lo único que el sitio pide al entrar: va comprimido (brotli/gzip), con ETag (304 si no cambió)
  // y caché corta en el navegador y en Cloudflare (se rearma cada 30 s o al cambiar algo).
  const paquetes = new WeakMap();
  r.get('/estado', ah(async (req, res) => {
    const e = await estadoSitio(pool, ctx.planes);
    let p = paquetes.get(e);
    if (!p) { p = paquete(JSON.stringify(e), { calidadBr: 5 }); paquetes.set(e, p); }
    return enviar(req, res, p, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=30, stale-while-revalidate=60' });
  }));

  r.get('/perfil/:slug', ah(async (req, res) => {
    // Mismo tope que el buscador de ubicaciones: 300 por minuto por conexión (un visitante real no se acerca).
    const key = 'pf:' + ipHash(req);
    if (!rlEv.allowed(key, 300, 60 * 1000)) return res.status(429).json({ ok: false, error: 'Demasiados pedidos seguidos. Probá de nuevo en un minuto.' });
    rlEv.hit(key);
    if (!/^[a-z0-9-]{1,60}$/.test(req.params.slug)) return res.status(404).json({ ok: false, error: 'Perfil no encontrado.' });
    const e = await estadoSitio(pool, ctx.planes);
    const p = e.perfiles.find((x) => x.slug === req.params.slug);
    if (!p) return res.status(404).json({ ok: false, error: 'Perfil no encontrado.' });
    res.json(p);
  }));

  r.post('/reporte', express.json({ limit: '10kb' }), ah(async (req, res) => {
    if (!sameOrigin(req) || req.headers['x-sr'] !== '1') return res.status(403).json({ ok: false, error: 'Origen no permitido.' });
    if (!req.is('application/json') || !req.body || typeof req.body !== 'object') return res.status(415).json({ ok: false, error: 'Enviá los datos en formato JSON.' });
    const key = 'rep:' + ipHash(req);
    if (!rl.allowed(key, 10, 60 * 60 * 1000)) return res.status(429).json({ ok: false, error: 'Recibimos demasiados reportes desde tu conexión. Probá más tarde.' });
    const slug = String(req.body.slug || '');
    if (!/^[a-z0-9-]{1,50}$/.test(slug)) return res.status(400).json({ ok: false, error: 'Perfil inválido.' });
    const v = validateDenuncia({
      categoria: req.body.categoria || 'otro',
      url: `${config.siteUrl}/perfil/${slug}`,
      descripcion: req.body.descripcion,
      email: req.body.email || '',
    });
    if (v.error) return res.status(400).json({ ok: false, error: v.error });
    const d = v.value;
    const { rows } = await pool.query(
      'INSERT INTO denuncias (categoria, url, descripcion, email, ip_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [d.categoria, d.url, d.descripcion, d.email, ipHash(req)],
    );
    rl.hit(key);
    res.status(201).json({ ok: true, id: rows[0].id });
    if (d.categoria !== 'otro' && notify) notify(`Reporte urgente sobre un perfil\nID: ${rows[0].id}\nRevisar en el panel de admin.`, 'denuncia');
  }));

  /* Métricas de tráfico sin datos personales (lib/metricas.js): { tipo: 'pagina' | 'vista' | 'whatsapp' | 'telegram',
     perfil: slug, origen?: 'buscadores' | 'redes' | 'mensajeria' | 'otros' | 'directo' } (origen: categoría de llegada
     de la pestaña, solo para Admin → Métricas; nunca la dirección de donde vino; sin origen = "sin dato").
     Solo se suma 1 al contador del día; la IP se usa únicamente en memoria para el límite de envíos y
     nunca se escribe. Navegadores automáticos: 204 sin contar. Home provisoria: no hay perfiles, nada que contar.
     Las visitas repetidas en la misma pestaña las descarta el navegador (sessionStorage). */
  r.post('/evento', express.json({ limit: '1kb' }), ah(async (req, res) => {
    if (!sameOrigin(req) || req.headers['x-sr'] !== '1') return res.status(403).json({ ok: false, error: 'Origen no permitido.' });
    const b = req.body;
    if (!req.is('application/json') || !b || typeof b !== 'object' || Array.isArray(b)) return res.status(415).json({ ok: false, error: 'Enviá los datos en formato JSON.' });
    const tipo = typeof b.tipo === 'string' ? b.tipo : '';
    if (!TIPOS_EVENTO.includes(tipo)) return res.status(400).json({ ok: false, error: 'Evento inválido.' });
    const slug = tipo === 'pagina' ? '' : (typeof b.perfil === 'string' ? b.perfil : '');
    if (tipo !== 'pagina' && !/^[a-z0-9-]{1,60}$/.test(slug)) return res.status(400).json({ ok: false, error: 'Perfil inválido.' });
    const origen = b.origen == null ? null : b.origen;
    if (origen !== null && !ORIGENES.includes(origen)) return res.status(400).json({ ok: false, error: 'Origen inválido.' });
    if (esBot(req.headers['user-agent'])) return res.status(204).end();
    const ip = ipHash(req);
    const key = 'ev:' + ip;
    if (!rlEv.allowed(key, EVENTOS_POR_IP, EVENTOS_VENTANA)) return res.status(429).json({ ok: false, error: 'Demasiados eventos.' });
    rlEv.hit(key);
    const e = await estadoSitio(pool, ctx.planes);
    if (e.ajustes && e.ajustes.prelanzamiento) return res.status(204).end();
    let cuentaId = null;
    if (slug) {
      const p = e.perfiles.find((x) => x.slug === slug);
      if (!p) return res.status(404).json({ ok: false, error: 'Perfil no encontrado.' });
      cuentaId = p.cuentaId;
      // La misma conexión repitiendo el mismo evento sobre el mismo perfil: desde el 4.º en la hora no se cuenta.
      const k2 = `ev:${tipo}:${cuentaId}:${ip}`;
      if (!rlEv.allowed(k2, 3, 60 * 60 * 1000)) return res.status(204).end();
      rlEv.hit(k2);
    }
    await registrarEvento(pool, tipo, cuentaId, origen);
    res.status(204).end();
  }));

  return r;
}
