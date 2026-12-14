// Datos del perfil: validación de lo que edita la acompañante, slug, completitud y la forma pública.
// Lo usan routes/cuenta.js, routes/sitio.js y el admin.

const BIDI_AND_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F​-‏‪-‮⁦-⁩﻿]/g;
const len = (s) => [...s].length;
export const linea = (v) => (typeof v === 'string' ? v.normalize('NFC').replace(BIDI_AND_CONTROL, '').replace(/\s+/g, ' ').trim() : '');
export const texto = (v) => (typeof v === 'string'
  ? v.normalize('NFC').replace(/\r\n?/g, '\n').replace(BIDI_AND_CONTROL, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  : '');

export const GENEROS = ['mujer', 'trans', 'hombre'];
// Tipo de perfil (decisión de Juan, 13/11/2026): lo elige la acompañante. 'ambas' cuenta como acompañante y como virtual.
export const TIPOS = ['acompanante', 'virtual', 'ambas'];
export const TIPO_DEFAULT = 'acompanante';
export const CONTEXTURAS = ['delgada', 'atletica', 'mediana', 'robusta'];
// Idiomas que se eligen en el panel (mismo orden y nombres que IDIOMAS en mvp/src/prod-sitio.js) más uno "Otro" escrito a mano
export const IDIOMAS = ['Español', 'Inglés', 'Portugués'];
export const IDIOMA_OTRO_MAX = 20;
export const SLUGS_RESERVADOS = new Set(['admin', 'api', 'media', 'demo', 'cuenta', 'panel', 'perfil', 'profile', 'hombres', 'men', 'homens',
  'en', 'pt', 'es', 'terminos', 'privacidad', 'contenido', 'trata', 'denunciar', 'buscar', 'swipe', 'cerca', 'shorts', 'stars', 'sitemap',
  'robots', 'inicio', 'login', 'registro', 'sexyrose', 'soporte', 'ayuda', 'contacto']);

export function slugify(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
}

export function edadDe(fecha, hoy = new Date()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fecha || ''));
  if (!m) return null;
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  let edad = hoy.getUTCFullYear() - y;
  if (hoy.getUTCMonth() + 1 < mo || (hoy.getUTCMonth() + 1 === mo && hoy.getUTCDate() < d)) edad--;
  return edad;
}

export function normalizarWhatsapp(v) {
  const s = String(v || '').trim();
  if (!s) return '';
  if (!s.startsWith('+')) return null;
  const digits = s.replace(/[\s().-]/g, '').slice(1);
  if (!/^\d{8,15}$/.test(digits)) return null;
  return '+' + digits;
}

export function normalizarTelegram(v) {
  const s = String(v || '').trim().replace(/^https?:\/\/t\.me\//i, '').replace(/^@/, '');
  if (!s) return '';
  return /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(s) ? s : null;
}

function urlHttps(v) {
  const s = String(v || '').trim();
  if (!s || s.length > 300) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || !u.hostname.includes('.') || u.username || u.password) return null;
    return u.href;
  } catch { return null; }
}

// catalogos: { ubic: Map(id → {id, nombre, tipo, padre, activa}), intereses: Set(ids), categorias: Set(ids activas) }
// actual: datos actuales (para merge). bloqueos: { fechaNacimiento: bool } (no se puede cambiar después de verificada).
// Devuelve { datos } (merge completo, solo campos conocidos) o { error }.
export function validarDatos(body, actual, catalogos, bloqueos = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Formato de datos inválido.' };
  const d = { ...(actual || {}) };
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  const vacio = (v) => v === null || v === undefined || v === '';

  if (has('displayName')) {
    const v = linea(body.displayName);
    if (len(v) < 2 || len(v) > 30) return { error: 'El nombre artístico tiene que tener entre 2 y 30 caracteres.' };
    d.displayName = v;
  }
  if (has('genero')) {
    if (!GENEROS.includes(body.genero)) return { error: 'Elegí un género válido.' };
    d.genero = body.genero;
  }
  if (has('tipo')) {
    if (!TIPOS.includes(body.tipo)) return { error: 'Elegí si sos acompañante, virtual o ambas.' };
    d.tipo = body.tipo;
  }
  if (has('fechaNacimiento')) {
    const v = String(body.fechaNacimiento || '');
    if (bloqueos.fechaNacimiento && v !== d.fechaNacimiento) return { error: 'Tu fecha de nacimiento ya fue verificada con tu documento y no se puede cambiar. Escribinos si hay un error.' };
    const edad = edadDe(v);
    if (edad === null) return { error: 'La fecha de nacimiento no es válida (formato AAAA-MM-DD).' };
    if (edad < 18) return { error: 'Tenés que ser mayor de 18 años para publicar en SexyRose.' };
    if (edad > 99) return { error: 'La fecha de nacimiento no es válida.' };
    d.fechaNacimiento = v;
  }
  if (has('nacionalidad')) {
    const v = linea(body.nacionalidad);
    if (len(v) > 40) return { error: 'La nacionalidad es demasiado larga.' };
    d.nacionalidad = v || undefined;
  }
  // Ubicación: ids del catálogo. pais → provincia → (zona) → ciudad. La ciudad tiene que estar dentro de la provincia.
  const ubic = catalogos.ubic;
  const enCadena = (id, ancestroId) => { let cur = ubic.get(id); let g = 0; while (cur && g++ < 8) { if (cur.id === ancestroId) return true; cur = cur.padre ? ubic.get(cur.padre) : null; } return false; };
  for (const [k, tipos] of [['pais', ['pais']], ['provincia', ['provincia']], ['ciudad', ['ciudad', 'barrio', 'provincia']]]) {
    if (!has(k)) continue;
    if (vacio(body[k])) { d[k] = undefined; continue; }
    const u = ubic.get(String(body[k]));
    // Activo él y los lugares que lo contienen (un lugar oculto o unido con otro desde el admin ya no se puede elegir)
    let act = !!u; for (let cur = u, g = 0; act && cur && g < 10; g++, cur = cur.padre ? ubic.get(cur.padre) : null) act = cur.activa !== false;
    if (!u || !act || !tipos.includes(u.tipo)) return { error: `Elegí ${k === 'pais' ? 'un país' : k === 'provincia' ? 'una provincia' : 'tu localidad'} de la lista.` };
    d[k] = u.id;
  }
  if (has('ciudadSugerida')) {
    const v = linea(body.ciudadSugerida);
    if (len(v) > 60) return { error: 'El nombre de la ciudad es demasiado largo.' };
    d.ciudadSugerida = v || undefined;
  }
  if (d.ciudad) {
    const c = ubic.get(d.ciudad);
    // Capital Federal (CABA): es provincia y ciudad a la vez.
    if (c && c.tipo === 'provincia') d.provincia = c.id;
    if (d.provincia && !enCadena(d.ciudad, d.provincia)) return { error: 'La ciudad no pertenece a la provincia elegida.' };
    if (!d.provincia) { let cur = c; while (cur && cur.tipo !== 'provincia') cur = cur.padre ? ubic.get(cur.padre) : null; if (cur) d.provincia = cur.id; }
  }
  if (d.provincia && !d.pais) { let cur = ubic.get(d.provincia); while (cur && cur.tipo !== 'pais') cur = cur.padre ? ubic.get(cur.padre) : null; if (cur) d.pais = cur.id; }
  if (has('zona')) {
    const v = linea(body.zona);
    if (len(v) > 40) return { error: 'El barrio o zona es demasiado largo (máximo 40 caracteres).' };
    d.zona = v || undefined;
  }
  for (const [k, max, nombre] of [['titular', 80, 'El titular'], ['titularEn', 80, 'El titular en inglés']]) {
    if (!has(k)) continue;
    const v = linea(body[k]);
    if (len(v) > max) return { error: `${nombre} puede tener hasta ${max} caracteres.` };
    d[k] = v || undefined;
  }
  for (const [k, max, nombre] of [['bio', 1500, 'La presentación'], ['bioEn', 1500, 'La presentación en inglés']]) {
    if (!has(k)) continue;
    const v = texto(body[k]);
    if (len(v) > max) return { error: `${nombre} puede tener hasta ${max} caracteres.` };
    d[k] = v || undefined;
  }
  if (has('idiomas')) {
    if (!Array.isArray(body.idiomas) || body.idiomas.length > 6) return { error: 'Podés indicar hasta 6 idiomas.' };
    // Los de la lista y, como mucho, uno más escrito a mano (17/11/2026)
    const v = [...new Set(body.idiomas.map(linea).filter(Boolean))];
    const otros = v.filter((x) => !IDIOMAS.includes(x));
    if (otros.length > 1) return { error: 'Podés escribir un solo idioma en "Otro".' };
    if (otros.some((x) => len(x) > IDIOMA_OTRO_MAX)) return { error: `El idioma de "Otro" puede tener hasta ${IDIOMA_OTRO_MAX} caracteres.` };
    d.idiomas = IDIOMAS.filter((x) => v.includes(x)).concat(otros);
  }
  if (has('alturaCm')) {
    if (vacio(body.alturaCm)) d.alturaCm = undefined;
    else {
      const n = Number(body.alturaCm);
      if (!Number.isInteger(n) || n < 120 || n > 220) return { error: 'La altura tiene que estar entre 120 y 220 cm.' };
      d.alturaCm = n;
    }
  }
  if (has('contextura')) {
    if (vacio(body.contextura)) d.contextura = undefined;
    else if (!CONTEXTURAS.includes(body.contextura)) return { error: 'Elegí una contextura de la lista.' };
    else d.contextura = body.contextura;
  }
  if (has('intereses')) {
    if (!Array.isArray(body.intereses)) return { error: 'Formato de servicios inválido.' };
    const v = [...new Set(body.intereses.map(String))];
    if (v.length > 6) return { error: 'Podés elegir hasta 6 servicios.' };
    if (v.some((x) => !catalogos.intereses.has(x))) return { error: 'Hay un servicio que no está en la lista.' };
    d.intereses = v;
  }
  if (has('salidas')) {
    if (!Array.isArray(body.salidas)) return { error: 'Formato de opciones inválido.' };
    const v = [...new Set(body.salidas.map(String))];
    if (v.length > 20 || v.some((x) => !catalogos.categorias.has(x))) return { error: 'Hay una opción que no está en la lista.' };
    d.salidas = v;
  }
  if (has('tarifaDesde')) {
    if (vacio(body.tarifaDesde)) d.tarifaDesde = undefined;
    else {
      const n = Number(body.tarifaDesde);
      if (!Number.isInteger(n) || n < 0 || n > 100000) return { error: 'La tarifa tiene que ser un número entero de dólares.' };
      d.tarifaDesde = n;
    }
  }
  if (has('whatsapp')) {
    const v = normalizarWhatsapp(body.whatsapp);
    if (v === null) return { error: 'El WhatsApp tiene que incluir el código de país, por ejemplo +54 9 11 1234 5678.' };
    d.whatsapp = v || undefined;
  }
  if (has('telegram')) {
    const v = normalizarTelegram(body.telegram);
    if (v === null) return { error: 'El usuario de Telegram no es válido (5 a 32 letras, números o _).' };
    d.telegram = v || undefined;
  }
  if (has('links')) {
    if (!Array.isArray(body.links) || body.links.length > 4) return { error: 'Podés agregar hasta 4 links.' };
    const out = [];
    for (const l of body.links) {
      if (!l || typeof l !== 'object') return { error: 'Formato de links inválido.' };
      const url = urlHttps(l.url);
      if (!url) return { error: 'Cada link tiene que empezar con https:// y ser una dirección válida.' };
      const label = linea(l.label);
      if (len(label) > 30) return { error: 'El nombre de cada link puede tener hasta 30 caracteres.' };
      out.push({ label, url });
    }
    d.links = out;
  }
  for (const k of Object.keys(d)) if (d[k] === undefined) delete d[k];
  return { datos: d };
}

export const MIN_FOTOS = 3;

// Nombre completo (legal) de la verificación de identidad (17/11/2026): como figura en su documento. Nunca se publica.
// Espacios normalizados; 3 a 80 caracteres; letras (con tildes y diéresis), espacios, apóstrofos, guiones y puntos,
// con al menos dos letras. → { valor } o { error } (textos para la acompañante).
export const NOMBRE_COMPLETO_MIN = 3;
export const NOMBRE_COMPLETO_MAX = 80;
export function validarNombreCompleto(v) {
  const s = linea(typeof v === 'string' ? v : '');
  if (!s) return { error: 'Escribí tu nombre completo, como figura en tu documento.' };
  if (len(s) < NOMBRE_COMPLETO_MIN || len(s) > NOMBRE_COMPLETO_MAX) return { error: 'Tu nombre completo tiene que tener entre 3 y 80 caracteres.' };
  if (!/^[\p{L}\p{M} .'’-]+$/u.test(s) || (s.match(/\p{L}/gu) || []).length < 2) {
    return { error: 'Tu nombre completo solo puede tener letras, espacios, apóstrofos, guiones y puntos.' };
  }
  return { valor: s };
}

// Lo que falta para poder enviar el perfil a revisión: [{ clave, texto }] (textos para la acompañante). La clave le dice al
// panel adónde llevarla con el botón "Completar" (17/11/2026).
export function faltantesItems({ datos = {}, fotosN = 0, emailVerificado = false, verificacion = 'sin_enviar' }) {
  const f = [];
  const add = (clave, texto) => f.push({ clave, texto });
  if (!emailVerificado) add('email', 'Confirmá tu email (te mandamos un link).');
  if (!datos.displayName) add('nombre', 'Completá tu nombre artístico.');
  if (!datos.genero) add('genero', 'Elegí tu género.');
  if (!datos.fechaNacimiento) add('nacimiento', 'Cargá tu fecha de nacimiento.');
  if (!datos.provincia || !datos.ciudad) add('ubicacion', 'Elegí tu provincia y tu ciudad.');
  if (!datos.whatsapp && !datos.telegram) add('contacto', 'Agregá tu WhatsApp o tu usuario de Telegram.');
  if (fotosN < MIN_FOTOS) add('fotos', `Subí al menos ${MIN_FOTOS} fotos (tenés ${fotosN}).`);
  // 25/11/2026 (Juan): la verificación de identidad ya no figura en lo que falta (no hace falta para publicar ni tiene
  // plazo; se carga cuando quiera desde Panel → Verificación). El parámetro verificacion queda por compatibilidad.
  void verificacion;
  return f;
}
export const faltantesDe = (x) => faltantesItems(x).map((i) => i.texto);

// Condición SQL de los perfiles que se ven en el sitio (listados, buscadores, mapa del sitio y contadores públicos):
// publicado, sin ocultar por ella, con la cuenta activa y que no sea una cuenta de prueba (Admin → ficha → "Acompañante
// de prueba": para el público no existe, ni listada ni por link directo). p = perfiles, c = cuentas. Un solo lugar: todo
// lo que cuenta o lista perfiles para el público (routes/sitio.js, lib/planes.js, lib/metricas.js, Admin → Ajustes) usa
// esta condición.
export const PERFIL_PUBLICO_SQL = "p.estado = 'publicado' AND NOT p.oculto AND NOT p.prueba AND c.estado = 'activa'";
// Lo mismo para un navegador con el modo prueba prendido (lib/modo-prueba.js): las cuentas de prueba cuentan como públicas.
export const PERFIL_VISIBLE_PRUEBA_SQL = "p.estado = 'publicado' AND NOT p.oculto AND c.estado = 'activa'";
// Condición que corresponde a quien pide: con o sin modo prueba
export const perfilVisibleSql = (modoPrueba) => (modoPrueba ? PERFIL_VISIBLE_PRUEBA_SQL : PERFIL_PUBLICO_SQL);

// Forma pública (lo que ve cualquiera en el sitio). ubic: Map(id → {nombre}).
export function perfilPublico({ cuentaId, slug, datos = {}, fotos = [], videos = [], preview = null, plan = 'E', destacado = false, actualizado, publicadoEn }, ubic) {
  const nombre = (id) => (id && ubic.get(id) ? ubic.get(id).nombre : '');
  return {
    cuentaId,
    slug,
    displayName: datos.displayName || '',
    edad: edadDe(datos.fechaNacimiento),
    genero: datos.genero || 'mujer',
    tipo: TIPOS.includes(datos.tipo) ? datos.tipo : TIPO_DEFAULT,
    nacionalidad: datos.nacionalidad || '',
    pais: nombre(datos.pais),
    provincia: nombre(datos.provincia),
    ciudad: nombre(datos.ciudad),
    zona: datos.zona || '',
    ubicacionIds: { pais: datos.pais || null, provincia: datos.provincia || null, ciudad: datos.ciudad || null },
    titular: datos.titular || '',
    bio: datos.bio || '',
    titularEn: datos.titularEn || '',
    bioEn: datos.bioEn || '',
    idiomas: datos.idiomas || [],
    alturaCm: datos.alturaCm || null,
    contextura: datos.contextura || null,
    intereses: datos.intereses || [],
    tarifaDesde: datos.tarifaDesde ?? null,
    fotos: fotos.map((x) => ({ url: x.url, urlMini: x.url_mini || x.url, ancho: x.ancho, alto: x.alto })),
    videos: videos.map((v) => ({ id: v.id, url: v.url, poster: v.url_poster || null, segundos: v.segundos == null ? null : Number(v.segundos), ancho: v.ancho, alto: v.alto, ...(v.creado ? { creado: v.creado } : {}) })),
    preview: preview && preview.url ? { url: preview.url } : null,
    plan,
    star: plan === 'S',
    // Planes v2: primeras dentro de su plan en su provincia (el orden lo arma el front: Star, destacadas rotando, resto).
    destacado: plan !== 'S' && Boolean(destacado),
    verificada: true,
    actualizado,
    publicadoEn,
    contacto: { whatsapp: datos.whatsapp || '', telegram: datos.telegram || '' },
    links: datos.links || [],
  };
}
