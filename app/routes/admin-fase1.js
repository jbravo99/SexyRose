// API del admin para Fase 1+2 (agente B). Se monta dentro del router admin existente, bajo `${A}/api`:
//   const fase1Admin = createAdminFase1Router({ pool, planes, privado, apiPost, adminUser, log });
//   admin.use('/api', fase1Admin.router);           // ANTES del 404 de admin '/api'
//   ...y en GET /api/resumen: Object.assign(respuesta, await fase1Admin.contadores())
// Mismo Basic Auth (lo aplica el router admin). Los POST/PUT/DELETE usan apiPost de Fase 0
// (JSON + X-SR-Admin: 1 + mismo origen). Errores: { error } en castellano.
import { randomUUID } from 'node:crypto';
import express from 'express';
import { normalizar as normalizarCotizacion } from '../lib/cotizacion.js';
import { PLAN_NOMBRE, PLANES_PAGOS, CUPO_STAR, PlanError, validarPrecios, mezclarPrecios, validarDestacado, mezclarDestacado, pedidoJson, suscripcionJson } from '../lib/planes.js';
import {
  validarPacks, validarContacto, validarCotizacion, validarComision, validarMensajes,
  CONTACTO_DEFAULT, COTIZACION_DEFAULT, COMISION_DEFAULT, MENSAJES_DEFAULT, montoJson,
} from '../lib/creditos.js';
import { CLAVE_PRELANZAMIENTO, prelanzamientoActivo, prelanzamientoEn, validarPrelanzamiento } from '../lib/prelanzamiento.js';
import { normalizarWhatsapp, validarDatos, PERFIL_PUBLICO_SQL } from '../lib/perfiles.js';
import { cargarCatalogos } from '../lib/catalogos.js';
import { emailBasico, esEmailInvalido, plantillas, sendMail, urlSitio } from '../lib/mail.js';
import { sha256, tokenAleatorio } from '../lib/auth.js';
// Mismo formato de email que el registro (routes/cuenta.js)
const EMAIL_RE = /^[^\s@<>()[\]",;:\\]+@[^\s@<>()[\]",;:\\]+\.[^\s@<>()[\]",;:\\]{2,}$/;
import { avisos as AVISOS, guardarAviso, createAvisosCuenta, fechaPlazo, DIAS_VERIFICACION } from '../lib/avisos-cuenta.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,59}$/;
const ESTADOS_PERFIL = ['borrador', 'en_revision', 'publicado', 'rechazado', 'pausado', 'suspendido'];
const ESTADOS_ADMIN = ['publicado', 'pausado', 'suspendido', 'rechazado'];
const ESTADOS_PEDIDO = ['pendiente', 'informado', 'confirmado', 'rechazado', 'cancelado', 'vencido'];
const TIPOS_UBIC = ['pais', 'provincia', 'ciudad', 'zona', 'barrio'];
// Planes v2: 'transferencia' (datos bancarios) se quitó: no se muestran datos bancarios en ninguna parte de la web.
// prelanzamiento: home provisoria { activo } (lib/prelanzamiento.js); al leerlo suma cuántos perfiles hay publicados.
const AJUSTES = ['precios', 'portada', 'promo', 'packs', 'destacado', 'contacto', 'cotizacion', 'comision', 'mensajes', CLAVE_PRELANZAMIENTO];

export function slugify(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const ent = (v, def = 0) => { const n = Number(v); return Number.isInteger(n) && Math.abs(n) < 1e6 ? n : def; };
const bool = (v, def) => (typeof v === 'boolean' ? v : def);

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; this.expose = true; } }
const he = (s, m) => new HttpError(s, m);

export function createAdminFase1Router({ pool, planes, privado, apiPost, adminUser = 'admin', log = () => {}, retencionVerif = null, historias = null, georef = null, avisos = null, modoPrueba = null, auth = null }) {
  const av = avisos || createAvisosCuenta({ pool, log });
  const r = express.Router();
  r.use((req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const invalidar = () => planes.invalidar();
  const uuid = (req) => { if (!UUID_RE.test(req.params.id)) throw he(404, 'No encontrado.'); return req.params.id; };
  const body = (req) => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

  // ---------- Acompañantes ----------
  r.get('/acompanantes', ah(async (req, res) => {
    const estado = typeof req.query.estado === 'string' ? req.query.estado : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    const conds = []; const args = [];
    if (estado === 'verificacion_pendiente') conds.push("p.verificacion = 'pendiente'");
    else if (ESTADOS_PERFIL.includes(estado)) { args.push(estado); conds.push(`p.estado = $${args.length}`); }
    if (q) {
      args.push('%' + q.replace(/[\\%_]/g, (c) => '\\' + c) + '%');
      const i = args.length;
      conds.push(`(c.email ILIKE $${i} OR p.slug ILIKE $${i} OR p.datos->>'displayName' ILIKE $${i} OR p.datos->>'ciudad' ILIKE $${i}
        OR c.nombre_completo ILIKE $${i} OR EXISTS (SELECT 1 FROM verificaciones v WHERE v.cuenta_id = c.id AND v.nombre_completo ILIKE $${i}))`);
    }
    const { rows } = await pool.query(
      `SELECT c.id, c.email, c.email_verificado, c.estado AS cuenta_estado, c.creado, p.slug, p.datos, p.estado, p.verificacion, p.oculto, p.prueba,
              c.nombre_completo, (SELECT v.nombre_completo FROM verificaciones v WHERE v.cuenta_id = c.id ORDER BY v.creado DESC LIMIT 1) AS nombre_enviado,
              (SELECT count(*)::int FROM fotos f WHERE f.cuenta_id = c.id) AS n_fotos,
              (SELECT f.url_mini FROM fotos f WHERE f.cuenta_id = c.id ORDER BY f.orden, f.creado LIMIT 1) AS foto_mini
       FROM cuentas c JOIN perfiles p ON p.cuenta_id = c.id
       ${conds.length ? 'WHERE ' + conds.join(' AND ') : ''}
       ORDER BY (p.verificacion = 'pendiente') DESC, (p.estado = 'en_revision') DESC, c.creado DESC LIMIT 500`, args);
    const efect = await planes.planesEfectivos(rows.map((x) => x.id));
    res.json({
      items: rows.map((x) => ({
        cuentaId: x.id, email: x.email, sinEmail: esEmailInvalido(x.email), emailVerificado: Boolean(x.email_verificado), cuentaEstado: x.cuenta_estado,
        slug: x.slug, displayName: (x.datos && x.datos.displayName) || '', ciudad: (x.datos && x.datos.ciudad) || '',
        provincia: (x.datos && x.datos.provincia) || '', estado: x.estado, verificacion: x.verificacion, oculto: x.oculto, prueba: x.prueba,
        // Para los mensajes del admin (26/11/2026): WhatsApp y Telegram de su perfil
        whatsapp: (x.datos && x.datos.whatsapp) || null, telegram: (x.datos && x.datos.telegram) || null,
        plan: efect.get(x.id) || 'E', creado: x.creado, fotos: x.n_fotos, fotoPrincipal: x.foto_mini || null,
        // Nombre completo (interno, nunca se publica): el aprobado; si todavía no hay, el del último envío (sin verificar)
        nombreCompleto: x.nombre_completo || x.nombre_enviado || null, nombreCompletoVerificado: Boolean(x.nombre_completo),
      })),
      total: rows.length,
    });
  }));

  r.get('/acompanantes/:id', ah(async (req, res) => {
    const id = uuid(req);
    const { rows } = await pool.query(
      `SELECT c.id, c.email, c.email_verificado, c.estado AS cuenta_estado, c.creado, c.ultimo_login, c.acepto_terminos, c.mayor_edad_declarada, c.nombre_completo,
              p.slug, p.datos, p.estado, p.motivo_rechazo, p.verificacion, p.oculto, p.prueba, p.creado AS p_creado, p.actualizado, p.publicado_en, p.pausado_por, p.verificacion_limite
       FROM cuentas c JOIN perfiles p ON p.cuenta_id = c.id WHERE c.id = $1`, [id]);
    const x = rows[0];
    if (!x) throw he(404, 'Acompañante no encontrada.');
    const [fotos, verifs, hist, resumen] = await Promise.all([
      pool.query('SELECT id, orden, url, url_mini, ancho, alto, creado FROM fotos WHERE cuenta_id = $1 ORDER BY orden, creado', [id]),
      pool.query('SELECT id, estado, motivo, creado, revisado, revisado_por, selfie_ruta IS NOT NULL AS s, documento_ruta IS NOT NULL AS d, dorso_ruta IS NOT NULL AS o, formato, consentimiento_at, archivos_borrados, nombre_completo, manual FROM verificaciones WHERE cuenta_id = $1 ORDER BY creado DESC', [id]),
      pool.query('SELECT id, tipo, estado, url, url_mini, texto, segundos, error, creado, expira FROM historias WHERE cuenta_id = $1 ORDER BY creado DESC LIMIT 50', [id]),
      planes.resumenPlan(id),
    ]);
    res.json({
      cuenta: { id: x.id, email: x.email, sinEmail: esEmailInvalido(x.email), emailVerificado: x.email_verificado, estado: x.cuenta_estado, creado: x.creado, ultimoLogin: x.ultimo_login, aceptoTerminos: x.acepto_terminos, mayorEdadDeclarada: x.mayor_edad_declarada, nombreCompleto: x.nombre_completo || null },
      perfil: { slug: x.slug, datos: x.datos || {}, estado: x.estado, motivoRechazo: x.motivo_rechazo, verificacion: x.verificacion, oculto: x.oculto, prueba: x.prueba, creado: x.p_creado, actualizado: x.actualizado, publicadoEn: x.publicado_en },
      fotos: fotos.rows.map((f) => ({ id: f.id, orden: f.orden, url: f.url, urlMini: f.url_mini, ancho: f.ancho, alto: f.alto, creado: f.creado })),
      verificaciones: verifs.rows.map((v) => ({ id: v.id, estado: v.estado, motivo: v.motivo, creado: v.creado, revisado: v.revisado, revisadoPor: v.revisado_por, tieneSelfie: v.s, tieneDocumento: v.d, tieneDorso: v.o, formato: Number(v.formato) || 1, consentimiento: v.consentimiento_at, archivosBorrados: v.archivos_borrados, nombreCompleto: v.nombre_completo || null, manual: !!v.manual })),
      historias: hist.rows.map((h) => ({ id: h.id, tipo: h.tipo || 'foto', estado: h.estado || 'listo', url: h.url, urlMini: h.url_mini, texto: h.texto, segundos: h.segundos == null ? null : Number(h.segundos), error: h.error || null, creado: h.creado, expira: h.expira })),
      plan: resumen.efectivo,
      suscripciones: resumen.suscripciones,
      pedidos: resumen.pedidos,
      saldo: montoJson(await planes.creditos.saldo(id)),
      base: await planes.baseJson(id),
      pausadoPorSaldo: x.estado === 'pausado' && x.pausado_por === 'sin_saldo',
      // Publicado sin verificar: hasta cuándo tiene para mandarla; y si se pausó por no mandarla (19/11/2026)
      verificacionLimite: x.estado === 'publicado' && ['sin_enviar', 'rechazada'].includes(x.verificacion) ? x.verificacion_limite || null : null,
      pausadoPorVerificacion: x.estado === 'pausado' && x.pausado_por === 'sin_verificacion',
    });
  }));

  const enviarPrivado = async (res, ruta, nombre) => {
    const f = ruta ? await privado.abrir(ruta) : null;
    if (!f) throw he(404, 'Archivo no encontrado.');
    res.set({
      'Content-Type': f.tipo, 'Content-Length': String(f.size), 'Cache-Control': 'no-store, private',
      'Content-Disposition': `inline; filename="${nombre}"`, 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
    });
    f.stream.on('error', () => res.destroy());
    f.stream.pipe(res);
  };
  // documento = frente del documento; dorso solo existe en las de tres fotos (formato 2, desde el 17/11/2026)
  r.get('/verificaciones/:id/:archivo(selfie|documento|dorso)', ah(async (req, res) => {
    const id = uuid(req);
    const { rows } = await pool.query('SELECT selfie_ruta, documento_ruta, dorso_ruta FROM verificaciones WHERE id = $1', [id]);
    if (!rows[0]) throw he(404, 'Verificación no encontrada.');
    const ruta = { selfie: rows[0].selfie_ruta, documento: rows[0].documento_ruta, dorso: rows[0].dorso_ruta }[req.params.archivo];
    await enviarPrivado(res, ruta, req.params.archivo);
  }));

  r.post('/acompanantes/:id/verificacion', apiPost, ah(async (req, res) => {
    const id = uuid(req);
    const b = body(req);
    // 'marcar' (03/12/2026, Juan: la verificación sale del panel y la pide él por email): la marca verificada a mano, sin
    // un envío pendiente; queda un registro aprobado sin archivos (manual), con el nombre completo si lo carga.
    if (!['aprobar', 'rechazar', 'marcar'].includes(b.decision)) throw he(400, 'Decisión inválida: aprobar, rechazar o marcar.');
    const manual = b.decision === 'marcar';
    const motivo = str(b.motivo, 500);
    const nombreManual = manual ? str(b.nombreCompleto, 120) : '';
    if (b.decision === 'rechazar' && !motivo) throw he(400, 'Escribí el motivo del rechazo: se lo mandamos a la acompañante.');
    // Aviso a ella (lib/avisos-cuenta.js): si la aprobación publica el perfil (estaba en revisión), UN aviso combinado;
    // si no, "Te verificamos". La notificación se guarda en la misma transacción; el email sale después.
    const pre = b.decision !== 'rechazar' ? await prelanzamientoEn(pool) : false;
    const client = await pool.connect();
    let perfil; let verifId; let aviso;
    try {
      await client.query('BEGIN');
      let v;
      if (manual) {
        const ya = await client.query('SELECT verificacion FROM perfiles WHERE cuenta_id = $1 FOR UPDATE', [id]);
        if (!ya.rows[0]) throw he(404, 'No existe esa acompañante.');
        if (ya.rows[0].verificacion === 'verificada') throw he(409, 'Ya está verificada.');
        // Si había un envío pendiente del panel viejo, queda aprobado con esta marca
        await client.query("UPDATE verificaciones SET estado = 'aprobada', revisado = now(), revisado_por = $2 WHERE cuenta_id = $1 AND estado = 'pendiente'", [id, adminUser]);
        v = await client.query(
          `INSERT INTO verificaciones (cuenta_id, estado, manual, formato, nombre_completo, revisado, revisado_por)
           VALUES ($1, 'aprobada', true, 2, $2, now(), $3) RETURNING id, nombre_completo`, [id, nombreManual || null, adminUser]);
      } else {
        v = await client.query("SELECT id, nombre_completo FROM verificaciones WHERE cuenta_id = $1 AND estado = 'pendiente' ORDER BY creado DESC LIMIT 1 FOR UPDATE", [id]);
        if (!v.rows[0]) throw he(409, 'No hay una verificación pendiente para revisar.');
      }
      verifId = v.rows[0].id;
      const aprobar = b.decision !== 'rechazar';
      if (!manual) await client.query('UPDATE verificaciones SET estado = $2, motivo = $3, revisado = now(), revisado_por = $4 WHERE id = $1',
        [v.rows[0].id, aprobar ? 'aprobada' : 'rechazada', motivo || null, adminUser]);
      const antes = await client.query('SELECT estado FROM perfiles WHERE cuenta_id = $1 FOR UPDATE', [id]);
      // Desde el 19/11/2026 la verificación va aparte de la revisión del perfil (se puede publicar antes): rechazarla ya
      // no devuelve el perfil a borrador ni le pone motivo; aprobarla borra el plazo de 7 días.
      const p = await client.query(
        `UPDATE perfiles SET verificacion = $2, actualizado = now(),
           estado = CASE WHEN $3 AND estado = 'en_revision' THEN 'publicado' ELSE estado END,
           publicado_en = CASE WHEN $3 AND estado = 'en_revision' THEN now() ELSE publicado_en END,
           motivo_rechazo = CASE WHEN $3 THEN NULL ELSE motivo_rechazo END,
           verificacion_limite = CASE WHEN $3 THEN NULL ELSE verificacion_limite END,
           verificacion_aviso2 = CASE WHEN $3 THEN NULL ELSE verificacion_aviso2 END
         WHERE cuenta_id = $1 RETURNING slug, estado, verificacion, motivo_rechazo, publicado_en, verificacion_limite`,
        [id, aprobar ? 'verificada' : 'rechazada', aprobar]);
      perfil = p.rows[0];
      // El nombre completo aprobado queda en la cuenta (sobrevive a la purga de las imágenes) y desde ahí es fijo.
      // Las del formato anterior no traen nombre: no se toca.
      if (aprobar && v.rows[0].nombre_completo) await client.query('UPDATE cuentas SET nombre_completo = $2 WHERE id = $1', [id, v.rows[0].nombre_completo]);
      const publico = perfil && perfil.estado === 'publicado' && (antes.rows[0] || {}).estado !== 'publicado';
      // Rechazada con el perfil publicado y el plazo corriendo: el aviso dice hasta cuándo tiene para mandarla de nuevo
      const plazoVivo = perfil && perfil.estado === 'publicado' && perfil.verificacion_limite && new Date(perfil.verificacion_limite) > new Date();
      aviso = !aprobar ? AVISOS.verificacionRechazada(motivo, { plazo: plazoVivo ? fechaPlazo(perfil.verificacion_limite) : '' })
        : publico ? AVISOS.publicado({ prelanzamiento: pre, verificada: true }) : AVISOS.verificada({ estado: perfil && perfil.estado });
      if (perfil) await guardarAviso(client, id, aviso);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    invalidar();
    if (retencionVerif && !manual) await retencionVerif.comprimir(verifId);
    await av.email(id, aviso);
    res.json({ ok: true, perfil });
  }));

  r.post('/acompanantes/:id/estado', apiPost, ah(async (req, res) => {
    const id = uuid(req);
    const b = body(req);
    if (!ESTADOS_ADMIN.includes(b.estado)) throw he(400, `Estado inválido: ${ESTADOS_ADMIN.join(', ')}.`);
    const motivo = str(b.motivo, 500);
    if (['rechazado', 'suspendido'].includes(b.estado) && !motivo) throw he(400, 'Escribí el motivo: se lo mandamos a la acompañante.');
    const cur = await pool.query('SELECT estado, verificacion FROM perfiles WHERE cuenta_id = $1', [id]);
    if (!cur.rows[0]) throw he(404, 'Acompañante no encontrada.');
    // Publicar sin la identidad verificada (19/11/2026, decisión de Juan): se puede. Con DIAS_VERIFICACION > 0 tiene ese
    // plazo para mandarla (lib/plazo-verificacion.js); desde el 25/11/2026 es 0: sin plazo.
    // Publicado y rechazado avisan a ella con notificación + email (lib/avisos-cuenta.js); pausado y suspendido, solo email.
    // El estado anterior se lee con la fila bloqueada: dos clics seguidos del admin hacen un solo aviso.
    const pre = b.estado === 'publicado' ? await prelanzamientoEn(pool) : false;
    const client = await pool.connect();
    let rows; let antes; let aviso = null;
    try {
      await client.query('BEGIN');
      const a = await client.query('SELECT estado, verificacion, verificacion_limite FROM perfiles WHERE cuenta_id = $1 FOR UPDATE', [id]);
      antes = a.rows[0] && a.rows[0].estado;
      const ver = a.rows[0] && a.rows[0].verificacion;
      const limAntes = a.rows[0] && a.rows[0].verificacion_limite;
      // Plazo: solo al pasar a publicado sin estar verificada; verificada = sin plazo; los demás cambios no lo tocan
      let limite = limAntes; let nuevoPlazo = false;
      if (b.estado === 'publicado' && ver === 'verificada') limite = null;
      else if (DIAS_VERIFICACION > 0 && b.estado === 'publicado' && antes !== 'publicado' && !(limAntes && new Date(limAntes) > new Date())) {
        limite = new Date(Date.now() + DIAS_VERIFICACION * 24 * 60 * 60 * 1000); nuevoPlazo = true;
      }
      ({ rows } = await client.query(
        `UPDATE perfiles SET estado = $2, motivo_rechazo = $3, actualizado = now(),
           pausado_por = CASE WHEN $2 = 'pausado' THEN 'admin' ELSE NULL END,
           publicado_en = CASE WHEN $2 = 'publicado' THEN COALESCE(publicado_en, now()) ELSE publicado_en END,
           verificacion_limite = $4,
           verificacion_aviso2 = CASE WHEN $5 OR $4::timestamptz IS NULL THEN NULL ELSE verificacion_aviso2 END
         WHERE cuenta_id = $1 RETURNING slug, estado, verificacion, motivo_rechazo, publicado_en, verificacion_limite`,
        [id, b.estado, b.estado === 'publicado' ? null : (motivo || null), limite, nuevoPlazo]));
      // El aviso de publicado dice el plazo si todavía no la mandó (si ya la mandó, no hace falta que haga nada)
      const sinMandar = ver === 'sin_enviar' || ver === 'rechazada';
      if (antes !== b.estado && b.estado === 'publicado') aviso = AVISOS.publicado({ prelanzamiento: pre, plazo: sinMandar && limite ? fechaPlazo(limite) : '' });
      if (antes !== b.estado && b.estado === 'rechazado') aviso = AVISOS.perfilRechazado(motivo);
      if (aviso) await guardarAviso(client, id, aviso);
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    invalidar();
    const textos = {
      pausado: ['Tu perfil quedó pausado', `Hola:\n\nPausamos tu perfil: por ahora no se ve en el sitio.${motivo ? `\nMotivo: ${motivo}` : ''}\n\nSexyRose`],
      suspendido: ['Tu perfil fue suspendido', `Hola:\n\nSuspendimos tu perfil.\nMotivo: ${motivo}\n\nSi creés que es un error, respondé este email.\n\nSexyRose`],
    };
    if (aviso) await av.email(id, aviso);
    else if (antes !== b.estado && textos[b.estado]) await planes.mail(id, ...textos[b.estado]);
    res.json({ ok: true, perfil: rows[0] });
  }));

  /* Acompañante de prueba (14/12/2026, pedido de Juan): para probar todas las funciones del sitio (también una compra real de
     contenido con Mercado Pago) con una cuenta que el público no ve. Marcada, su perfil no existe para el público: no sale en
     ningún lado del sitio (inicio, planes, lugares, Cerca, Swipe, Shorts, Stars, historias, destacadas, mapa del sitio ni
     contadores) y su /perfil/<slug> responde como el de un perfil que no existe, tampoco por link directo. Solo se ve desde el
     navegador del admin con el modo prueba prendido (POST /acompanantes/:id/modo-prueba, más abajo). Sus ventas de contenido se
     guardan con la marca "prueba" (lib/contenido.js) y no suman a los totales de Ventas ni de Métricas; las que ya existen
     conservan la marca que tenían al crearse. No avisa a la acompañante. */
  r.post('/acompanantes/:id/prueba', apiPost, ah(async (req, res) => {
    const id = uuid(req);
    const b = body(req);
    if (typeof b.prueba !== 'boolean') throw he(400, 'Indicá si es de prueba (true o false).');
    const { rows } = await pool.query('UPDATE perfiles SET prueba = $2 WHERE cuenta_id = $1 RETURNING prueba', [id, b.prueba]);
    if (!rows[0]) throw he(404, 'Acompañante no encontrada.');
    invalidar();
    log('admin: acompañante de prueba', rows[0].prueba ? 'activado' : 'desactivado', 'para', id, 'por', adminUser);
    res.json({ ok: true, prueba: rows[0].prueba });
  }));

  /* Modo prueba (14/12/2026, pedido de Juan; lib/modo-prueba.js): botón "Ver el sitio en modo prueba" de la ficha de una acompañante
     de prueba. Pone en el navegador del admin la cookie firmada del modo prueba (el admin y el sitio comparten origen, así que
     la cookie llega al sitio) y devuelve la dirección del sitio para abrirlo en otra pestaña. Dura 12 horas. Solo para
     cuentas marcadas como de prueba. Es el único lugar donde se pone la cookie. */
  r.post('/acompanantes/:id/modo-prueba', apiPost, ah(async (req, res) => {
    const id = uuid(req);
    if (!modoPrueba || !modoPrueba.habilitado) throw he(503, 'El modo prueba no está disponible en este servidor.');
    const { rows } = await pool.query('SELECT prueba FROM perfiles WHERE cuenta_id = $1', [id]);
    if (!rows[0]) throw he(404, 'Acompañante no encontrada.');
    if (!rows[0].prueba) throw he(409, 'Esta acompañante no está marcada como de prueba.');
    const { vence } = modoPrueba.emitir(res);
    log('admin: modo prueba prendido por', adminUser, 'hasta', vence.toISOString());
    res.json({ ok: true, url: '/', vence });
  }));

  /* Crear acompañante de prueba (14/12/2026, pedido de Juan: "es una estupidez que tenga que registrarme, no tiene sentido,
     solo un usuario de prueba sin email ni nada"). Un clic y queda una cuenta lista para probar todo, sin registro ni email:
       - Identidad interna: email prueba-<id>@prueba.invalid (".invalid" es un dominio reservado que no existe: nunca recibe
         nada, y sendMail descarta esas direcciones, lib/mail.js) y una contraseña con formato inválido, que verifyPassword
         nunca da por buena: no hay forma de entrar por /ingresar. Se entra desde su ficha con "Entrar a su panel".
       - Nace lista: cuenta activa con el email ya confirmado, verificación de identidad aprobada (manual, sin archivos),
         perfil publicado y plan Star sin vencimiento (100 años; se inserta directo porque asignarManual limita los días,
         avisa por email y notificación, y cuenta contra el cupo Star de la provincia). Marcada "prueba": para el público no
         existe (ver /acompanantes/:id/prueba) y no ocupa un lugar Star de verdad.
       - No pasa por el registro ni por la revisión: no manda ningún email, no avisa a Telegram y no suma a los registros ni a
         los contadores del admin. Sin fotos, WhatsApp ni Telegram: el sitio la muestra igual (avatar, sin botones de contacto) y
         no se confunde con el teléfono de nadie (el asistente reconoce a las cuentas por su WhatsApp).
       - Se llama "Prueba 1", "Prueba 2"… (el que sigue). Capital Federal si está activa; si no, la primera ciudad activa. */
  const PRUEBA_NACIMIENTO = '1995-06-15';
  r.post('/acompanantes/crear-prueba', apiPost, ah(async (req, res) => {
    const cat = await cargarCatalogos(pool);
    let ciudad = null;
    for (const lugar of ['ciudad-de-buenos-aires', ...cat.ubicaciones.filter((u) => u.tipo === 'ciudad').map((u) => u.id)]) {
      if (!validarDatos({ ciudad: lugar }, {}, cat).error) { ciudad = lugar; break; }
    }
    if (!ciudad) throw he(409, 'No hay ningún lugar activo para ubicar a la acompañante de prueba: revisá Ajustes → Lugares.');
    const id = randomUUID();
    const client = await pool.connect();
    let out;
    try {
      await client.query('BEGIN');
      // De a una: el número del nombre y el slug salen de lo que ya existe
      await client.query("SELECT pg_advisory_xact_lock(hashtext('sexyrose-crear-prueba'))");
      const { rows: [{ n }] } = await client.query(
        "SELECT COALESCE(max(substring(datos->>'displayName' from '^Prueba ([0-9]{1,6})$')::int), 0) + 1 AS n FROM perfiles");
      const displayName = `Prueba ${n}`;
      const v = validarDatos({ displayName, fechaNacimiento: PRUEBA_NACIMIENTO, genero: 'mujer', tipo: 'acompanante', ciudad }, {}, cat);
      if (v.error) throw he(500, `No se pudo armar el perfil de prueba: ${v.error}`);
      let slug = `prueba-${n}`;
      for (let i = 2; (await client.query('SELECT 1 FROM perfiles WHERE slug = $1', [slug])).rowCount; i++) slug = `prueba-${n}-${i}`;
      await client.query(
        `INSERT INTO cuentas (id, email, pass_hash, email_verificado, estado, acepto_terminos, mayor_edad_declarada, guia_vista)
         VALUES ($1, $2, $3, now(), 'activa', now(), true, now())`,
        [id, `prueba-${id}@prueba.invalid`, '!' + tokenAleatorio(32)]);
      await client.query(
        `INSERT INTO perfiles (cuenta_id, slug, datos, estado, verificacion, prueba, publicado_en)
         VALUES ($1, $2, $3, 'publicado', 'verificada', true, now())`, [id, slug, v.datos]);
      await client.query(
        `INSERT INTO verificaciones (cuenta_id, estado, manual, formato, revisado, revisado_por)
         VALUES ($1, 'aprobada', true, 2, now(), $2)`, [id, adminUser]);
      await client.query(
        `INSERT INTO suscripciones (cuenta_id, plan, periodo, desde, hasta, estado, nota, origen)
         VALUES ($1, 'S', 'manual', now() - interval '1 minute', now() + interval '100 years', 'activa', $2, 'manual')`,
        [id, `Cuenta de prueba: Star sin vencimiento · asignado por ${adminUser}`]);
      await client.query('COMMIT');
      out = { cuentaId: id, slug, displayName };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    invalidar();
    log('admin: acompañante de prueba creada', id, `(${out.displayName})`, 'por', adminUser);
    res.status(201).json({ ok: true, ...out });
  }));

  /* Entrar a su panel (14/12/2026, pedido de Juan): botón de la ficha de una acompañante de prueba. Abre en el navegador del
     admin una sesión normal de acompañante (cookie sr_sesion, lib/auth.js) de esa cuenta, sin contraseña, y devuelve la
     dirección del panel para abrirlo en otra pestaña. Como el admin y el sitio comparten origen, la cookie llega al panel.
     Reemplaza cualquier sesión de acompañante que ese navegador tuviera abierta (cierra la anterior). Mismas defensas que el
     resto de las acciones del admin (usuario y contraseña del admin, JSON, cabecera del panel y mismo origen) y solo
     sirve para cuentas marcadas como de prueba: nunca abre la sesión de una acompañante real. Queda en el log. */
  r.post('/acompanantes/:id/entrar-panel', apiPost, ah(async (req, res) => {
    const id = uuid(req);
    if (!auth) throw he(503, 'No se puede entrar al panel de la cuenta de prueba en este servidor.');
    const { rows } = await pool.query('SELECT p.prueba, c.estado FROM cuentas c JOIN perfiles p ON p.cuenta_id = c.id WHERE c.id = $1', [id]);
    if (!rows[0]) throw he(404, 'Acompañante no encontrada.');
    if (!rows[0].prueba) throw he(409, 'Esta acompañante no está marcada como de prueba.');
    if (rows[0].estado === 'baja') throw he(409, 'Esta cuenta está dada de baja: no se puede entrar a su panel.');
    await auth.reemplazarSesion(req, res, id);
    await pool.query('UPDATE cuentas SET ultimo_login = now() WHERE id = $1', [id]);
    log('admin: sesión del panel abierta como cuenta de prueba', id, 'por', adminUser);
    res.json({ ok: true, url: '/panel' });
  }));

  // Borrar una historia (foto o video): fila + archivos. Sin aviso a la acompañante.
  r.delete('/acompanantes/:id/historias/:hid', apiPost, ah(async (req, res) => {
    const id = uuid(req);
    if (!UUID_RE.test(req.params.hid)) throw he(404, 'Historia no encontrada.');
    if (!historias) throw he(503, 'No disponible.');
    const h = await historias.borrar(req.params.hid, { cuentaId: id });
    if (!h) throw he(404, 'Historia no encontrada.');
    log('admin: historia borrada', req.params.hid, 'de', id, 'por', adminUser);
    res.json({ ok: true });
  }));

  // Cambiar el WhatsApp de una acompañante (26/11/2026, Juan: "una escribió mal su número y se lo voy a modificar").
  // Mismo formato que en su panel (con código de país). Vacío solo si tiene Telegram (tiene que quedar al menos uno).
  r.post('/acompanantes/:id/whatsapp', apiPost, ah(async (req, res) => {
    const id = uuid(req);
    const v = normalizarWhatsapp(body(req).whatsapp);
    if (v === null) throw he(400, 'El WhatsApp tiene que incluir el código de país, por ejemplo +54 9 11 1234 5678.');
    const { rows } = await pool.query("SELECT datos->>'whatsapp' AS wa, datos->>'telegram' AS tg FROM perfiles WHERE cuenta_id = $1", [id]);
    if (!rows[0]) throw he(404, 'Acompañante no encontrada.');
    if (!v && !rows[0].tg) throw he(400, 'Tiene que quedar con WhatsApp o Telegram: no tiene Telegram, así que el WhatsApp no puede quedar vacío.');
    await pool.query(
      v ? "UPDATE perfiles SET datos = jsonb_set(datos, '{whatsapp}', to_jsonb($2::text)), actualizado = now() WHERE cuenta_id = $1"
        : "UPDATE perfiles SET datos = datos - 'whatsapp', actualizado = now() WHERE cuenta_id = $1",
      v ? [id, v] : [id]);
    invalidar();
    log(`admin: WhatsApp de una acompañante cambiado por ${adminUser}`);
    res.json({ ok: true, whatsapp: v || null, antes: rows[0].wa || null });
  }));

  // Cambiar el email de una acompañante y mandarle la confirmación (26/11/2026, Juan: "una escribió mal su email, debo
  // poder modificarlo en el admin y enviar la confirmación a ese email"). Queda sin confirmar hasta que toque el link
  // (48 h; el link también le abre la sesión). Desde ahí entra con el email nuevo y la misma contraseña. Si es el mismo
  // email y todavía no lo confirmó, solo reenvía la confirmación.
  r.post('/acompanantes/:id/email', apiPost, ah(async (req, res) => {
    const id = uuid(req);
    const email = String(body(req).email || '').trim().toLowerCase();
    if (email.length > 254 || !EMAIL_RE.test(email)) throw he(400, 'Escribí un email válido.');
    const { rows } = await pool.query(
      "SELECT c.email, c.email_verificado, c.estado, p.datos->>'displayName' AS nombre FROM cuentas c LEFT JOIN perfiles p ON p.cuenta_id = c.id WHERE c.id = $1", [id]);
    const c = rows[0];
    if (!c || c.estado === 'baja') throw he(404, 'Acompañante no encontrada.');
    const mismo = email === c.email;
    if (mismo && c.email_verificado) throw he(409, 'Ese email ya está confirmado.');
    if (!mismo) {
      const otro = await pool.query('SELECT 1 FROM cuentas WHERE email = $1 AND id <> $2', [email, id]);
      if (otro.rows[0]) throw he(409, 'Ya hay otra cuenta con ese email.');
      try {
        await pool.query('UPDATE cuentas SET email = $2, email_verificado = NULL WHERE id = $1', [id, email]);
      } catch (e) {
        if (e.code === '23505') throw he(409, 'Ya hay otra cuenta con ese email.');
        throw e;
      }
    }
    // Link de confirmación nuevo (los anteriores dejan de servir)
    const token = tokenAleatorio(32);
    await pool.query("UPDATE tokens_email SET usado = now() WHERE cuenta_id = $1 AND tipo = 'verificar' AND usado IS NULL", [id]);
    await pool.query("INSERT INTO tokens_email (token_hash, cuenta_id, tipo, expira) VALUES ($1, $2, 'verificar', now() + interval '48 hours')", [sha256(token), id]);
    // sendMail no tira error: devuelve { ok: false } si Mailgun falla (sin clave, en pruebas, { simulado: true })
    const m = await sendMail({ to: email, ...plantillas.verificar({ nombre: c.nombre || '', url: urlSitio('/cuenta/verificar?token=' + token) }) })
      .catch(() => ({ ok: false }));
    const enviado = !(m && m.ok === false && !m.simulado);
    if (!enviado) log('admin: no se pudo mandar la confirmación del email nuevo');
    log(`admin: email de una acompañante ${mismo ? 'reenviada la confirmación' : 'cambiado'} por ${adminUser}`);
    res.json({ ok: true, email, antes: mismo ? null : c.email, enviado });
  }));

  // Mensaje del admin por email a una o varias acompañantes (26/11/2026, Juan: "comunicarle a las acompañantes que
  // carguen fotos, revisen datos, etc."; desde su ficha o con "Difusión"). Lo manda el sistema, con el diseño de los avisos
  // y un botón a su panel; las respuestas van a contacto@ (Reply-To). WhatsApp y Telegram los abre y manda Juan.
  r.post('/acompanantes/mensaje-email', apiPost, ah(async (req, res) => {
    const b = body(req);
    const texto = String(b.texto || '').replace(/\r/g, '').trim();
    if (!texto) throw he(400, 'Escribí el mensaje.');
    if (texto.length > 3000) throw he(400, 'El mensaje puede tener hasta 3000 caracteres.');
    const ids = [...new Set(Array.isArray(b.ids) ? b.ids.map(String) : [])];
    if (!ids.length) throw he(400, 'Elegí al menos una acompañante.');
    if (ids.length > 500) throw he(400, 'Como máximo 500 por envío.');
    if (!ids.every((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x))) throw he(400, 'Hay una acompañante inválida.');
    const { rows } = await pool.query(
      `SELECT c.id, c.email, p.datos->>'displayName' AS nombre FROM cuentas c LEFT JOIN perfiles p ON p.cuenta_id = c.id
        WHERE c.id = ANY($1::uuid[]) AND c.estado <> 'baja'`, [ids]);
    const parrafos = texto.split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
    let enviados = 0; const fallidos = [];
    for (const c of rows) {
      const m = emailBasico({
        titulo: `Hola${c.nombre ? ', ' + c.nombre : ''}`, parrafos, boton: { texto: 'Ir a mi panel', url: urlSitio('/panel') },
        pie: 'Te escribimos desde SexyRose. Si tenés dudas, respondé este email o escribinos a contacto@sexyrose.net.',
      });
      const r = await sendMail({ to: c.email, subject: 'Un mensaje de SexyRose', text: m.text, html: m.html }).catch(() => ({ ok: false }));
      if (r && r.ok === false && !r.simulado) fallidos.push(c.id); else enviados++;
    }
    log(`admin: mensaje por email a ${enviados} acompañante(s)${fallidos.length ? ` (${fallidos.length} no salieron)` : ''}`);
    res.json({ ok: true, enviados, fallidos, noEncontradas: ids.length - rows.length });
  }));

  r.post('/acompanantes/:id/plan', apiPost, ah(async (req, res) => {
    const id = uuid(req);
    const b = body(req);
    const s = await planes.asignarManual(id, { plan: b.plan, dias: b.dias, nota: str(b.nota, 300), por: adminUser });
    res.json({ ok: true, suscripcion: s, plan: await planes.planEfectivo(id) });
  }));

  // ---------- Pedidos y suscripciones ----------
  r.get('/pedidos', ah(async (req, res) => {
    const estado = typeof req.query.estado === 'string' ? req.query.estado : '';
    const args = []; let where = '';
    if (estado === 'abiertos') where = "WHERE pe.estado IN ('pendiente', 'informado')";
    else if (ESTADOS_PEDIDO.includes(estado)) { args.push(estado); where = 'WHERE pe.estado = $1'; }
    const { rows } = await pool.query(
      `SELECT pe.*, c.email, p.slug, p.datos->>'displayName' AS display_name, p.datos->>'provincia' AS provincia
       FROM pedidos pe JOIN cuentas c ON c.id = pe.cuenta_id LEFT JOIN perfiles p ON p.cuenta_id = pe.cuenta_id
       ${where}
       ORDER BY array_position(ARRAY['informado','pendiente'], pe.estado) NULLS LAST, pe.creado DESC LIMIT 500`, args);
    const n = await pool.query("SELECT count(*) FILTER (WHERE estado = 'pendiente')::int AS pendientes, count(*) FILTER (WHERE estado = 'informado')::int AS informados FROM pedidos");
    res.json({
      items: rows.map((x) => ({ ...pedidoJson(x), cuenta: { email: x.email, slug: x.slug, displayName: x.display_name || '', provincia: x.provincia || '' } })),
      total: rows.length, ...n.rows[0],
    });
  }));

  r.get('/pedidos/:id/comprobante', ah(async (req, res) => {
    const id = uuid(req);
    const { rows } = await pool.query('SELECT comprobante_ruta, referencia FROM pedidos WHERE id = $1', [id]);
    if (!rows[0]) throw he(404, 'Pedido no encontrado.');
    await enviarPrivado(res, rows[0].comprobante_ruta, `comprobante-${rows[0].referencia}`);
  }));

  r.post('/pedidos/:id/confirmar', apiPost, ah(async (req, res) => {
    const id = uuid(req);
    res.json({ ok: true, ...(await planes.confirmar(id, { por: adminUser })) });
  }));

  r.post('/pedidos/:id/rechazar', apiPost, ah(async (req, res) => {
    const id = uuid(req);
    res.json({ ok: true, pedido: await planes.rechazar(id, { motivo: str(body(req).motivo, 500), por: adminUser }) });
  }));

  r.get('/suscripciones', ah(async (req, res) => {
    const estado = req.query.estado === 'todas' ? null : (['activa', 'vencida', 'cancelada'].includes(req.query.estado) ? req.query.estado : 'activa');
    const { rows } = await pool.query(
      `SELECT s.*, c.email, p.slug, p.datos->>'displayName' AS display_name, p.datos->>'provincia' AS provincia
       FROM suscripciones s JOIN cuentas c ON c.id = s.cuenta_id LEFT JOIN perfiles p ON p.cuenta_id = s.cuenta_id
       ${estado ? 'WHERE s.estado = $1' : ''} ORDER BY s.hasta DESC LIMIT 500`, estado ? [estado] : []);
    const ahora = Date.now();
    res.json({ items: rows.map((x) => ({ ...suscripcionJson(x, ahora), cuenta: { email: x.email, slug: x.slug, displayName: x.display_name || '', provincia: x.provincia || '' } })), total: rows.length });
  }));

  r.post('/suscripciones/:id/cancelar', apiPost, ah(async (req, res) => {
    res.json({ ok: true, suscripcion: await planes.cancelarSuscripcion(uuid(req)) });
  }));

  // ---------- Stars ----------
  r.get('/stars', ah(async (req, res) => {
    const [prov, stars] = await Promise.all([
      pool.query("SELECT id, nombre FROM ubicaciones WHERE tipo = 'provincia' AND activa ORDER BY orden, nombre"),
      pool.query(
        `SELECT DISTINCT ON (s.cuenta_id) s.cuenta_id, max(s.hasta) OVER (PARTITION BY s.cuenta_id) AS hasta,
                p.slug, p.datos->>'displayName' AS display_name, btrim(p.datos->>'provincia') AS provincia
         FROM suscripciones s JOIN perfiles p ON p.cuenta_id = s.cuenta_id
         WHERE s.plan = 'S' AND s.estado = 'activa' AND s.desde <= now() AND s.hasta > now() AND NOT p.prueba`),
    ]);
    const mapa = new Map();
    const clave = (n) => String(n || '').trim().toLowerCase();
    // datos.provincia guarda el id de la ubicación (ej. provincia-de-cordoba): se agrupa por id y se muestra el nombre
    for (const p of prov.rows) mapa.set(clave(p.id), { provinciaId: p.id, provincia: p.nombre, stars: [] });
    const porNombre = new Map(prov.rows.map((p) => [clave(p.nombre), clave(p.id)]));
    for (const s of stars.rows) {
      const k = porNombre.get(clave(s.provincia)) || clave(s.provincia || '(sin provincia)');
      if (!mapa.has(k)) mapa.set(k, { provinciaId: s.provincia || null, provincia: s.provincia || '(sin provincia)', stars: [] });
      mapa.get(k).stars.push({ cuentaId: s.cuenta_id, slug: s.slug, displayName: s.display_name || '', hasta: s.hasta });
    }
    const provincias = [...mapa.values()].map((p) => ({ ...p, ocupadas: p.stars.length, libres: Math.max(0, CUPO_STAR - p.stars.length) }));
    res.json({ cupo: CUPO_STAR, provincias });
  }));

  // ---------- Ajustes ----------
  const leerAjustes = async () => {
    const { rows } = await pool.query('SELECT clave, valor, actualizado FROM ajustes WHERE clave = ANY($1)', [AJUSTES]);
    const m = new Map(rows.map((x) => [x.clave, x]));
    const v = (k, def) => (m.has(k) ? m.get(k).valor : def);
    const precios = mezclarPrecios(v('precios', null));
    const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
    const msj = obj(v('mensajes', {}));
    // Perfiles que se verían en el sitio (mismo criterio que routes/sitio.js), para saber cuándo apagar la home provisoria
    const { rows: [pub] } = await pool.query(
      `SELECT count(*)::int AS n FROM perfiles p JOIN cuentas c ON c.id = p.cuenta_id
        WHERE ${PERFIL_PUBLICO_SQL}`);
    return {
      precios,
      packs: await planes.creditos.packs({ precios, crudo: true }),
      destacado: mezclarDestacado(v('destacado', null)),
      contacto: { ...CONTACTO_DEFAULT, ...obj(v('contacto', {})) },
      cotizacion: normalizarCotizacion(v('cotizacion', {})),
      comision: { ...COMISION_DEFAULT, ...obj(v('comision', {})) },
      mensajes: { whatsapp: { ...MENSAJES_DEFAULT.whatsapp, ...obj(msj.whatsapp) }, admin: msj.admin || MENSAJES_DEFAULT.admin },
      portada: { titulo: '', subtitulo: '', ...(v('portada', {}) || {}) },
      promo: typeof v('promo', '') === 'string' ? v('promo', '') : (v('promo', {}).texto || ''),
      prelanzamiento: { activo: prelanzamientoActivo({ [CLAVE_PRELANZAMIENTO]: v(CLAVE_PRELANZAMIENTO, null) }), publicados: pub.n },
      actualizado: Object.fromEntries(rows.map((x) => [x.clave, x.actualizado])),
    };
  };
  r.get('/ajustes', ah(async (req, res) => res.json(await leerAjustes())));
  r.get('/ajustes/:clave', ah(async (req, res) => {
    if (!AJUSTES.includes(req.params.clave)) throw he(404, 'Ajuste desconocido.');
    const a = await leerAjustes();
    res.json({ clave: req.params.clave, valor: a[req.params.clave] });
  }));
  const validarAjuste = (clave, v) => {
    if (clave === 'precios') return validarPrecios(v);
    if (clave === 'packs') return validarPacks(v);
    if (clave === 'destacado') return validarDestacado(v);
    if (clave === 'contacto') return validarContacto(v);
    if (clave === 'cotizacion') return validarCotizacion(v);
    if (clave === 'comision') return validarComision(v);
    if (clave === 'mensajes') return validarMensajes(v);
    if (clave === CLAVE_PRELANZAMIENTO) return validarPrelanzamiento(v);
    if (clave === 'promo') {
      const max = 500;
      if (typeof v !== 'string') return { error: 'Tiene que ser texto.' };
      if (v.length > max) return { error: `Máximo ${max} caracteres.` };
      return { valor: v.replace(/\r\n?/g, '\n').trim() };
    }
    if (clave === 'portada') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: 'Formato inválido: {titulo, subtitulo}.' };
      if (typeof v.titulo !== 'string' || typeof v.subtitulo !== 'string') return { error: 'Faltan el título y el subtítulo.' };
      if (v.titulo.length > 120 || v.subtitulo.length > 300) return { error: 'El título admite 120 caracteres y el subtítulo 300.' };
      return { valor: { titulo: v.titulo.trim(), subtitulo: v.subtitulo.trim() } };
    }
    return { error: 'Ajuste desconocido.' };
  };
  r.put('/ajustes/:clave', apiPost, ah(async (req, res) => {
    const clave = req.params.clave;
    if (!AJUSTES.includes(clave)) throw he(404, 'Ajuste desconocido.');
    const b = body(req);
    if (!('valor' in b)) throw he(400, 'Falta el valor.');
    // Contacto (16/11/2026): el WhatsApp ya no se carga a mano (es el del chip del asistente). Admin → Mensajería →
    // Telegram manda solo {telegram, telegramActivo}: el número guardado antes queda igual (es el de respaldo).
    let valor = b.valor;
    if (clave === 'contacto' && valor && typeof valor === 'object' && !Array.isArray(valor) && valor.whatsapp === undefined) {
      const { rows } = await pool.query("SELECT valor FROM ajustes WHERE clave = 'contacto'");
      valor = { ...valor, whatsapp: (rows[0] && rows[0].valor && rows[0].valor.whatsapp) || '' };
    }
    const v = validarAjuste(clave, valor);
    if (v.error) throw he(400, v.error);
    await pool.query(
      'INSERT INTO ajustes (clave, valor, actualizado) VALUES ($1, $2::jsonb, now()) ON CONFLICT (clave) DO UPDATE SET valor = EXCLUDED.valor, actualizado = now()',
      [clave, JSON.stringify(v.valor)]);
    invalidar();
    res.json({ ok: true, clave, valor: (await leerAjustes())[clave] });
  }));

  // ---------- Ubicaciones, categorías, intereses ----------
  const crud = ({ tabla, campos, orden, validar, enUso, listar }) => {
    const base = '/' + tabla;
    const fila = (x) => x;
    r.get(base, ah(async (req, res) => {
      const { rows } = await pool.query(`SELECT * FROM ${tabla} ORDER BY ${orden}`);
      res.json({ items: listar ? await listar(rows) : rows.map(fila) });
    }));
    r.post(base, apiPost, ah(async (req, res) => {
      const b = body(req);
      const v = await validar(b, null);
      const id = b.id ? String(b.id) : slugify(v.nombre);
      if (!ID_RE.test(id)) throw he(400, 'El identificador solo puede tener a-z, 0-9 y guiones.');
      const cols = ['id', ...campos];
      const vals = [id, ...campos.map((c) => v[c])];
      try {
        const { rows } = await pool.query(
          `INSERT INTO ${tabla} (${cols.join(', ')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(', ')}) RETURNING *`, vals);
        invalidar();
        res.status(201).json({ ok: true, item: rows[0] });
      } catch (e) {
        if (e.code === '23505') throw he(409, `Ya existe "${id}".`);
        throw e;
      }
    }));
    r.put(base + '/:id', apiPost, ah(async (req, res) => {
      const id = req.params.id;
      const cur = await pool.query(`SELECT * FROM ${tabla} WHERE id = $1`, [id]);
      if (!cur.rows[0]) throw he(404, 'No encontrado.');
      const v = await validar({ ...cur.rows[0], ...body(req), id }, cur.rows[0]);
      const { rows } = await pool.query(
        `UPDATE ${tabla} SET ${campos.map((c, i) => `${c} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`,
        [id, ...campos.map((c) => v[c])]);
      invalidar();
      res.json({ ok: true, item: rows[0] });
    }));
    r.delete(base + '/:id', apiPost, ah(async (req, res) => {
      const id = req.params.id;
      const cur = await pool.query(`SELECT * FROM ${tabla} WHERE id = $1`, [id]);
      if (!cur.rows[0]) throw he(404, 'No encontrado.');
      const uso = await enUso(cur.rows[0]);
      if (uso) throw he(409, uso);
      await pool.query(`DELETE FROM ${tabla} WHERE id = $1`, [id]);
      invalidar();
      res.json({ ok: true });
    }));
  };

  crud({
    tabla: 'ubicaciones', campos: ['nombre', 'tipo', 'padre', 'activa', 'orden'], orden: "array_position(ARRAY['pais','provincia','zona','ciudad','barrio'], tipo), orden, nombre",
    // Cada lugar con la cantidad de perfiles que lo eligieron (provincia: todos los de la provincia)
    listar: async (rows) => {
      const { rows: n } = await pool.query(
        `SELECT 'c' AS k, datos->>'ciudad' AS id, count(*)::int AS n FROM perfiles WHERE datos->>'ciudad' IS NOT NULL GROUP BY 2
         UNION ALL SELECT 'p', datos->>'provincia', count(*)::int FROM perfiles WHERE datos->>'provincia' IS NOT NULL GROUP BY 2`);
      const de = { c: new Map(), p: new Map() };
      for (const x of n) de[x.k].set(x.id, x.n);
      return rows.map((u) => ({ ...u, perfiles: (u.tipo === 'provincia' ? de.p.get(u.id) : de.c.get(u.id)) || 0 }));
    },
    validar: async (b, cur) => {
      const nombre = str(b.nombre, 80);
      if (nombre.length < 2) throw he(400, 'Escribí el nombre (mínimo 2 letras).');
      if (!TIPOS_UBIC.includes(b.tipo)) throw he(400, `Tipo inválido: ${TIPOS_UBIC.join(', ')}.`);
      const padre = b.padre ? String(b.padre) : null;
      if (b.tipo !== 'pais' && !padre) throw he(400, 'Elegí a qué lugar pertenece (padre).');
      // Renombrar u ocultar un lugar no revisa de nuevo su padre (Zona Norte contiene ciudades desde la lista original)
      if (padre && !(cur && padre === cur.padre && b.tipo === cur.tipo)) {
        if (cur && padre === cur.id) throw he(400, 'Un lugar no puede ser su propio padre.');
        const p = await pool.query('SELECT tipo FROM ubicaciones WHERE id = $1', [padre]);
        if (!p.rows[0]) throw he(400, 'El lugar padre no existe.');
        if (TIPOS_UBIC.indexOf(p.rows[0].tipo) >= TIPOS_UBIC.indexOf(b.tipo)) throw he(400, 'El padre tiene que ser de un nivel superior.');
      }
      return { nombre, tipo: b.tipo, padre, activa: bool(b.activa, cur ? cur.activa : true), orden: ent(b.orden, cur ? cur.orden : 0) };
    },
    enUso: async (u) => {
      const h = await pool.query('SELECT count(*)::int AS n FROM ubicaciones WHERE padre = $1', [u.id]);
      if (h.rows[0].n) return `No se puede borrar: tiene ${h.rows[0].n} lugares adentro. Borralos o movelos primero (o desactivalo).`;
      const p = await pool.query(
        `SELECT count(*)::int AS n FROM perfiles WHERE lower(btrim(datos->>'provincia')) IN (lower($1), lower($2))
           OR lower(btrim(datos->>'ciudad')) IN (lower($1), lower($2)) OR lower(btrim(datos->>'zona')) IN (lower($1), lower($2))`, [u.id, u.nombre]);
      return p.rows[0].n ? `No se puede borrar: lo usan ${p.rows[0].n} perfiles. Podés desactivarlo.` : null;
    },
  });
  // Unir un lugar con otro: sus perfiles pasan al otro lugar y este queda oculto (no se borra: las importaciones de
  // Georef no lo vuelven a crear). Solo ciudades y barrios; el destino puede ser una ciudad, un barrio o Capital Federal.
  r.post('/ubicaciones/:id/unir', apiPost, ah(async (req, res) => {
    const destinoId = String(body(req).destino || '');
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      const { rows: us } = await c.query('SELECT id, nombre, tipo, padre, activa FROM ubicaciones WHERE id = ANY($1) FOR UPDATE', [[req.params.id, destinoId]]);
      const o = us.find((u) => u.id === req.params.id); const d = us.find((u) => u.id === destinoId);
      if (!o) throw he(404, 'No encontrado.');
      if (!d) throw he(400, 'Elegí con qué lugar unirlo.');
      if (o.id === d.id) throw he(400, 'Elegí otro lugar.');
      if (!['ciudad', 'barrio'].includes(o.tipo)) throw he(400, 'Solo se pueden unir ciudades o barrios.');
      if (!['ciudad', 'barrio'].includes(d.tipo) && !(d.tipo === 'provincia' && d.id === 'ciudad-de-buenos-aires')) throw he(400, 'El destino tiene que ser una ciudad o un barrio.');
      const h = await c.query('SELECT count(*)::int AS n FROM ubicaciones WHERE padre = $1', [o.id]);
      if (h.rows[0].n) throw he(409, `No se puede unir: tiene ${h.rows[0].n} lugares adentro.`);
      // Provincia y país del destino (los perfiles quedan coherentes: la ciudad siempre dentro de su provincia)
      const { rows: cadena } = await c.query(
        `WITH RECURSIVE x AS (SELECT id, tipo, padre, activa, 0 AS g FROM ubicaciones WHERE id = $1
           UNION ALL SELECT u.id, u.tipo, u.padre, u.activa, x.g + 1 FROM ubicaciones u JOIN x ON u.id = x.padre WHERE x.g < 10)
         SELECT id, tipo, activa FROM x`, [d.id]);
      if (cadena.some((u) => !u.activa)) throw he(400, 'El destino está oculto: activalo primero.');
      const prov = (cadena.find((u) => u.tipo === 'provincia') || {}).id || null;
      const pais = (cadena.find((u) => u.tipo === 'pais') || {}).id || null;
      const m = await c.query(
        `UPDATE perfiles SET datos = datos || jsonb_strip_nulls(jsonb_build_object('ciudad', $2::text, 'provincia', $3::text, 'pais', $4::text))
          WHERE datos->>'ciudad' = $1`, [o.id, d.id, prov, pais]);
      await c.query('UPDATE ubicaciones SET activa = false WHERE id = $1', [o.id]);
      await c.query('COMMIT');
      log(`admin: ubicación "${o.nombre}" (${o.id}) unida con "${d.nombre}" (${d.id}): ${m.rowCount} perfiles movidos`);
      invalidar();
      res.json({ ok: true, movidos: m.rowCount });
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { c.release(); }
  }));

  // Importación de Georef: estado (última importación y conteos) e "Importar ahora" (corre en segundo plano)
  r.get('/georef', ah(async (req, res) => {
    if (!georef) throw he(404, 'No disponible.');
    res.json(await georef.estado());
  }));
  r.post('/georef/importar', apiPost, ah(async (req, res) => {
    if (!georef) throw he(404, 'No disponible.');
    if (georef.corriendo) return res.status(202).json({ ok: true, corriendo: true });
    georef.importar({ motivo: 'admin' }).catch(() => {});
    res.status(202).json({ ok: true, corriendo: true });
  }));

  crud({
    tabla: 'categorias', campos: ['nombre', 'icono', 'orden', 'activa'], orden: 'orden, nombre',
    validar: async (b, cur) => {
      const nombre = str(b.nombre, 40);
      if (nombre.length < 2) throw he(400, 'Escribí el nombre (mínimo 2 letras).');
      const icono = str(b.icono, 30) || (cur && cur.icono) || 'sparkles';
      if (icono && !/^[a-zA-Z0-9-]+$/.test(icono)) throw he(400, 'Ícono inválido.');
      return { nombre, icono, orden: ent(b.orden, cur ? cur.orden : 0), activa: bool(b.activa, cur ? cur.activa : true) };
    },
    enUso: async (c) => {
      const p = await pool.query("SELECT count(*)::int AS n FROM perfiles WHERE jsonb_typeof(datos->'salidas') = 'array' AND datos->'salidas' ? $1", [c.id]);
      return p.rows[0].n ? `No se puede borrar: la usan ${p.rows[0].n} perfiles. Podés desactivarla.` : null;
    },
  });
  crud({
    tabla: 'intereses', campos: ['nombre', 'nombre_en', 'nombre_pt', 'orden'], orden: 'orden, nombre',
    validar: async (b, cur) => {
      const nombre = str(b.nombre, 40);
      if (nombre.length < 2) throw he(400, 'Escribí el nombre (mínimo 2 letras).');
      return { nombre, nombre_en: str(b.nombre_en, 40), nombre_pt: str(b.nombre_pt, 40), orden: ent(b.orden, cur ? cur.orden : 0) };
    },
    enUso: async (i) => {
      const p = await pool.query("SELECT count(*)::int AS n FROM perfiles WHERE jsonb_typeof(datos->'intereses') = 'array' AND datos->'intereses' ? $1", [i.id]);
      return p.rows[0].n ? `No se puede borrar: lo eligieron ${p.rows[0].n} perfiles.` : null;
    },
  });

  // Errores propios con mensaje; el resto sigue al manejador de errores del admin.
  r.use((e, req, res, next) => {
    if (e instanceof PlanError || e instanceof HttpError || e.expose) return res.status(e.status || 400).json({ error: e.message });
    next(e);
  });

  async function contadores() {
    const [a, v, p] = await Promise.all([
      // Sin las cuentas de prueba (Admin → Acompañantes → Crear acompañante de prueba): no son acompañantes de verdad
      pool.query("SELECT count(*)::int AS total, count(*) FILTER (WHERE estado = 'en_revision')::int AS en_revision, count(*) FILTER (WHERE estado = 'publicado')::int AS publicadas FROM perfiles WHERE NOT prueba"),
      pool.query("SELECT count(*)::int AS n FROM perfiles WHERE verificacion = 'pendiente' AND NOT prueba"),
      pool.query("SELECT count(*) FILTER (WHERE estado = 'pendiente')::int AS pendientes, count(*) FILTER (WHERE estado = 'informado')::int AS informados FROM pedidos"),
    ]);
    return {
      acompanantes: { total: a.rows[0].total, enRevision: a.rows[0].en_revision, publicadas: a.rows[0].publicadas },
      verificacionesPendientes: v.rows[0].n,
      pedidos: p.rows[0],
    };
  }

  return { router: r, contadores, planesNombres: PLAN_NOMBRE, planesPagos: PLANES_PAGOS };
}
