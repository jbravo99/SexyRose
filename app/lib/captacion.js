// Captación (16/11/2026, decisión de Juan): invitar por WhatsApp a acompañantes que publican en otros sitios.
// Semiautomático: Juan importa su planilla (sexyrose-contactos.xlsx, hoja "Contactos"), el admin le arma "los N del día"
// y él toca "Abrir chat" (wa.me con el mensaje listo) y envía desde WhatsApp Web con el chip del asistente. El agente
// (lib/asistente.js) ve ese mensaje saliente, marca el contacto "enviado" SIN silenciar el bot, y si ella responde la
// atiende el asistente con el contexto de la invitación. Ver FASE1-CONTRATO.md → "Mensajería" → "Captación".
//
// Lo usan el app (routes/admin-captacion.js: importar, cola, estados) y el agente (lib/asistente.js).
// Seguridad: nombres o notas con palabras que sugieren una menor o alguien muy joven → "revisar" (nunca entra en la
// cola hasta que Juan lo revise uno por uno). Igual para números extranjeros o inválidos.
import { telefonoComparable } from './asistente-comun.js';
import { cargarNormalizadorZonas, guardarZonas } from './captacion-zonas.js';

export const ESTADOS = Object.freeze(['pendiente', 'abierto', 'enviado', 'respondio', 'se_registro', 'no_escribir', 'revisar', 'descartado', 'en_sitio', 'no_disponible']);
export const ESTADO_NOMBRE = Object.freeze({
  pendiente: 'Pendiente', abierto: 'Abierto', enviado: 'Enviado', respondio: 'Respondió', se_registro: 'Se registró',
  no_escribir: 'No escribir', revisar: 'Revisar', descartado: 'Descartado', en_sitio: 'Ya está en el sitio',
  no_disponible: 'No disponible',
});
export const POR_DIA_DEFAULT = 30;
export const POR_DIA_MAX = 200;
export const MENSAJE_MAX = 1000;
// Varias versiones del mensaje (19/11/2026, Juan: "variar el mensaje entre chats"): cada contacto recibe siempre la
// misma versión (la elige su id), así "Abrir chat" de nuevo no cambia el texto.
export const MAX_VERSIONES = 5;
// Texto aprobado por Juan (13/11/2026; sin línea de baja, decisión suya). 19/11/2026: "abrimos en diciembre" y la venta de
// contenido "próximamente" (decisión de Juan).
// 22/11/2026 (Juan: "debe ser incluso más corto"; sin link en el primer mensaje: el link lo pasa el asistente cuando
// responde).
// 23/11/2026, invitación v2 (Juan, tras analizar las respuestas: hasta 250 caracteres y "los párrafos deben estar
// separados, si no parece un único choclo de texto"): en plural como equipo, "vimos tu perfil en otro sitio", tu propio
// perfil gratis con fotos, videos e historias y más adelante vender tu contenido, abrimos en diciembre y sumándote ahora
// salís desde el primer día; pregunta corta al final; sin link; no se presenta como "página de anuncios".
// 27/11/2026 (Juan: "La página ya está visible al público"): sale "Abrimos en diciembre: sumándote ahora salís desde el
// primer día". Gancho nuevo, de los dos modelos de Juan: "Sumarse a SexyRose es fácil y gratis…" / "En SexyRose crear tu
// perfil es fácil y gratis…" + "Ya estamos online: te registrás en minutos y lo publicamos rápido. ¿Te interesa?".
// Juan: hasta 250 (recortadas sus versiones), *gratis* en negrita, y el cierre varía entre "¿Te interesa?" y "Te dejamos
// el link." (a secas, sin link: el link lo pasa el asistente cuando responde; le dio bastante resultado).
// Versiones fijas de respaldo: se usan si la IA no escribió la de ese contacto o está apagada.
export const MENSAJE_DEFAULT = 'Hola, te escribimos de SexyRose: vimos tu perfil en otro sitio.\n\n'
  + 'Sumarse es fácil y *gratis*, con fotos, videos e historias, y después podés vender tu contenido.\n\n'
  + 'Ya estamos online: te registrás en minutos y lo publicamos rápido. ¿Te interesa?';
export const MENSAJES_CORTOS = Object.freeze([
  MENSAJE_DEFAULT,
  'Hola, te escribimos de SexyRose: vimos tu perfil en otro sitio.\n\n'
    + 'Sumarse es fácil y *gratis*, con fotos, videos e historias, y después podés vender tu contenido.\n\n'
    + 'Ya estamos online: te registrás en minutos y lo publicamos rápido. Te dejamos el link.',
  'Hola, te escribimos de SexyRose: vimos tu perfil en otro sitio.\n\n'
    + 'Crear tu perfil es fácil y *gratis*, con fotos, videos e historias, y después vendés tu contenido.\n\n'
    + 'Ya estamos online: te registrás en minutos y lo publicamos rápido. ¿Te interesa?',
]);
// Invitaciones anteriores, para seguir reconociéndolas si llegan respuestas: las de diciembre (v2 del 23/11), las cortas
// del 22/11 y las de antes (con link)
export const MENSAJES_DICIEMBRE = Object.freeze([
  'Hola, ¿cómo estás? Te escribimos de SexyRose: vimos tu perfil en otro sitio.\n\n'
    + 'Tu perfil es *gratis*, con fotos, videos e historias, y después podés vender tu contenido.\n\n'
    + 'Abrimos en diciembre: sumándote ahora salís desde el primer día. ¿Te interesa?',
  '¡Hola! Somos de SexyRose, un sitio nuevo. Vimos tu perfil en otro lado.\n\n'
    + 'Tu perfil es *gratis*, con fotos, videos e historias, y después podés vender tu contenido.\n\n'
    + 'Abrimos en diciembre: sumándote ahora salís desde el primer día. ¿Te cuento?',
  'Hola, ¿qué tal? Te escribimos de SexyRose. Vimos tu perfil en otro sitio.\n\n'
    + 'Acá tenés tu perfil *gratis*, con fotos, videos e historias, y después vendés tu contenido.\n\n'
    + 'Abrimos en diciembre: si te sumás ya, salís desde el primer día. ¿Te interesa?',
]);
export const MENSAJES_ANTERIORES = Object.freeze([
  ...MENSAJES_DICIEMBRE,
  'Hola, ¿cómo estás? Vi tu aviso. Soy de SexyRose, una página nueva de anuncios: el perfil es *gratis* y abrimos en diciembre. ¿Te interesa?',
  '¡Hola! Te escribo de SexyRose, un sitio nuevo de anuncios. Vi tu aviso: publicar es *gratis* y arrancamos en diciembre. ¿Te cuento?',
  'Hola, ¿qué tal? Soy de SexyRose y vi tu aviso. Estamos lanzando una página de anuncios: el perfil es *gratis* y abrimos en diciembre. ¿Te interesa?',
  'Hola, ¿cómo estás? Te escribo de SexyRose (sexyrose.net), un sitio nuevo de anuncios. Vi tu aviso y me gustaría invitarte: crear tu perfil es *gratis* y abrimos en diciembre. ¿Te interesa?',
  '¡Hola! Soy de SexyRose (sexyrose.net), una página nueva de anuncios. Encontré tu aviso y quería invitarte a sumarte: el perfil es *gratis* y arrancamos en diciembre. ¿Te cuento más?',
  'Hola, ¿qué tal? Te contacto de SexyRose (sexyrose.net). Vimos tu anuncio y nos gustaría que estés en el sitio: publicar es *gratis* y abrimos en diciembre. ¿Te interesa?',
]);

// Sin link en el primer mensaje (22/11/2026): a las versiones fijas se les saca el link si lo tienen
export function quitarLink(t) {
  return String(t || '').replace(/\s*\((?:https?:\/\/)?(?:www\.)?sexyrose\.net\/?\)/gi, '').replace(/(?:https?:\/\/)?(?:www\.)?sexyrose\.net\/?/gi, 'SexyRose')
    .replace(/https?:\/\/\S+/gi, '').replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([,.:;?])/g, '$1').replace(/[ \t]*\n[ \t]*/g, '\n').trim();
}
// El texto de la invitación de un contacto: la que escribió la IA para él, o una versión fija (siempre la misma para
// ese contacto), sin link.
// 23/11/2026: la de la IA solo si se escribió con las reglas vigentes (o si ya se abrió el chat con ella).
export const invitacionIaVigente = (c) => Boolean(c && c.mensaje
  && (c.estado === 'abierto' || Number(c.mensaje_reglas || 1) >= REGLAS_INVITACION));
export function invitacionDe(contacto, ajustes) {
  const aj = ajustes || {};
  if (aj.ia !== false && invitacionIaVigente(contacto)) return contacto.mensaje;
  return quitarLink(mensajeParaContacto(aj.mensajes && aj.mensajes.length ? aj.mensajes : [MENSAJE_DEFAULT], contacto && contacto.id));
}

// ---------- Invitación escrita por la IA (22/11/2026; v2 el 23/11/2026) ----------
export const INVITACION_MAX = 250;
// Versión de las reglas: las invitaciones guardadas con reglas anteriores se vuelven a escribir (solo las "pendiente")
// 3 (27/11/2026): sitio abierto, "Ya estamos online" en vez de diciembre / primer día
export const REGLAS_INVITACION = 3;
// Párrafos separados por una línea en blanco (Juan: "sino parece un único choclo de texto")
function enParrafos(t) {
  return String(t || '').replace(/\r/g, '').split(/\n+/).map((p) => p.replace(/[ \t]+/g, ' ').trim()).filter(Boolean);
}
// Reglas que tiene que cumplir cada invitación generada (si no, se descarta y va la de respaldo). Devuelve
// { texto } (limpio, párrafos separados por una línea en blanco) o { motivo } (23/11/2026: para el log y para el
// reintento con la corrección).
export function revisarInvitacion(t) {
  const ps = enParrafos(String(t || '').trim().replace(/^["“'«]+|["”'»]+$/g, ''));
  const s = ps.join('\n\n');
  if (ps.length < 2 || ps.length > 3) return { motivo: `${ps.length} párrafo(s), tienen que ser 2 o 3` };
  if (s.length > INVITACION_MAX) return { motivo: `larga: ${s.length} caracteres`, largo: s.length };
  if (s.length < 120) return { motivo: `corta: ${s.length} caracteres` };
  if (!/(\?|te dejamos el link\.?)$/i.test(s)) return { motivo: 'no termina en pregunta ni en "Te dejamos el link."' };
  if (/https?:|www\.|\.(net|com|ar|org)\b|sexyrose\.[a-z]|t\.me|wa\.me|@/i.test(s)) return { motivo: 'tiene un link' };
  if (!/sexyrose/i.test(s)) return { motivo: 'no dice SexyRose' };
  if (!/gratis/i.test(s)) return { motivo: 'no dice gratis' };
  if (!/online/i.test(s)) return { motivo: 'no dice que ya estamos online' };
  if (!/contenido/i.test(s)) return { motivo: 'no dice vender su contenido' };
  if (/diciembre|primer d[ií]a|abrimos|vamos a abrir|lanzamos|estamos lanzando|pr[oó]ximamente abr/i.test(s)) return { motivo: 'habla de la apertura (ya estamos online)' };
  if (!/\b(escribimos|vimos|somos|contactamos|queremos|invitamos|nos encantar)/i.test(s)) return { motivo: 'no está en plural' };
  if (/(p[aá]gina|sitio|web) (nueva |nuevo )?de anuncios/i.test(s)) return { motivo: 'dice página de anuncios' };
  if (/\p{Extended_Pictographic}/u.test(s)) return { motivo: 'tiene emojis' };
  const p = /(sex(o|ual)|servicio|encuentro|cita|tarifa|cobr|garant|seguro que|no te (escribo|escribimos)|baja|desuscrib|whatsapp)/i.exec(s);
  if (p) return { motivo: `palabra no permitida: ${p[0]}` };
  return { texto: s };
}
export const validarInvitacion = (t) => revisarInvitacion(t).texto || null;
// Los dos modelos de Juan (27/11/2026), recortados a 250
const MODELOS = [MENSAJES_CORTOS[1], MENSAJES_CORTOS[2]];
// Estilos para pedirle a la IA que varíe (uno al azar por mensaje)
const ESTILOS = ['empezá con "Hola" y una pregunta de cortesía', 'empezá con "¡Hola!" y andá directo', 'empezá con "Buenas" o "Buen día"',
  'empezá contando que vimos su perfil en otro sitio', 'empezá presentándote como el equipo de SexyRose', 'usá un tono cálido y simple', 'usá un tono profesional y breve'];
export function pedidoInvitacion(anteriores = [], azar = Math.random) {
  const estilo = ESTILOS[Math.floor(azar() * ESTILOS.length)];
  // Juan (27/11/2026): "Te dejamos el link" a secas (sin link) en vez de "¿Te interesa?" le dio bastante resultado: se va variando
  const cierre = azar() < 0.5 ? 'con la frase "Te dejamos el link." a secas (SIN poner ningún link)' : 'con una pregunta corta ("¿Te interesa?", "¿Te cuento?")';
  return {
    system: 'Escribís la primera invitación por WhatsApp del equipo de SexyRose, un sitio de Argentina que ya está online, donde cada una tiene su '
      + 'propio perfil con fotos, videos e historias, y más adelante va a poder vender su contenido. Le escribís a alguien que publica su perfil en '
      + 'otros sitios. Español rioplatense, con "vos", hablando en plural como equipo ("te escribimos", "vimos").\n'
      + 'Formato: 2 o 3 párrafos MUY cortos, separados por una línea en blanco; en total no más de 230 caracteres.\n'
      + 'Tiene que decir: que vimos su perfil en otro sitio; que sumarse a SexyRose (o crear su perfil) es fácil y gratis (la palabra gratis '
      + 'entre asteriscos: *gratis*), con fotos, videos e historias, y que después puede vender su contenido; que ya estamos online, que se '
      + 'registra en minutos y lo publicamos rápido. No hables de la apertura (nada de "abrimos", "diciembre" ni "primer día"). '
      + `Terminá ${cierre}.\n`
      + 'PROHIBIDO: links o direcciones (ni sexyrose.net ni www), emojis, nombres de personas, presentarlo como "página de anuncios", hablar '
      + 'de servicios, encuentros, tarifas o contenido sexual, prometer ganancias, y frases para darse de baja. Respondé solo con el mensaje, '
      + 'sin comillas.\n'
      + `Ejemplos del formato y el largo (no los copies, escribí otra parecida con otras palabras):\n${MODELOS.join('\n---\n')}`,
    prompt: `Escribí una invitación nueva. Esta vez ${estilo}. Tiene que ser distinta de estas (otras palabras y otro orden):\n`
      + (anteriores.length ? anteriores.map((m) => '- ' + m.replace(/\n+/g, ' / ')).join('\n') : '- ' + MENSAJE_DEFAULT.replace(/\n+/g, ' / ')),
  };
}
// Reintento (23/11/2026): la anterior no cumplió una regla; se le dice cuál para que la corrija.
export function correccionInvitacion(anterior, r) {
  const que = r && r.largo
    ? `quedó de ${r.largo} caracteres y el máximo es ${INVITACION_MAX}: acortala a menos de 230 (frases más cortas), sin sacar nada de lo que tiene que decir`
    : `no cumple esta regla: ${(r && r.motivo) || 'formato'}. Corregila`;
  return `Esta invitación ${que}. Respondé solo con la invitación corregida, en 2 o 3 párrafos separados por una línea en blanco:\n${String(anterior || '').slice(0, 600)}`;
}

export const RESPUESTA_NO_ESCRIBIR = 'Perfecto, no te vamos a escribir más. Disculpá la molestia.';
export const RESPUESTA_ORIGEN = 'Tu número lo vimos en tu aviso publicado en otro sitio.';

const esObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
// minúsculas, sin tildes ni signos, espacios simples
export const normalizar = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9ñ]+/g, ' ').trim();

// ---------- Ajustes (ajustes.clave = 'captacion': { mensaje, porDia }) ----------
const APERTURA_VIEJA = /diciembre|primer d[ií]a/i;
export function mezclarAjustesCaptacion(v) {
  const o = esObj(v) ? v : {};
  const n = Number(o.porDia);
  // 27/11/2026 (sitio abierto): las versiones guardadas que hablan de la apertura ("diciembre", "primer día") ya no van
  const vigente = (x) => typeof x === 'string' && x.trim() && !APERTURA_VIEJA.test(x);
  const vs = Array.isArray(o.mensajes) ? o.mensajes.filter(vigente).slice(0, MAX_VERSIONES) : [];
  const mensajes = vs.length ? vs : [vigente(o.mensaje) ? o.mensaje : MENSAJE_DEFAULT];
  return {
    mensaje: mensajes[0], // la primera versión (compatibilidad)
    mensajes,
    ia: o.ia !== false, // 22/11/2026: cada invitación la escribe la IA (si está apagado, las versiones fijas)
    porDia: Number.isInteger(n) && n >= 1 && n <= POR_DIA_MAX ? n : POR_DIA_DEFAULT,
  };
}
// La versión del mensaje para un contacto (siempre la misma para el mismo contacto)
export function mensajeParaContacto(mensajes, id) {
  const lista = Array.isArray(mensajes) && mensajes.length ? mensajes : [String(mensajes || MENSAJE_DEFAULT)];
  const h = Number.parseInt(String(id || '').replace(/[^0-9a-f]/gi, '').slice(-6) || '0', 16) || 0;
  return lista[h % lista.length];
}
export function validarAjustesCaptacion(v, actual = {}) {
  if (!esObj(v)) return { error: 'Formato inválido: {mensaje, porDia}.' };
  const out = mezclarAjustesCaptacion(actual);
  if (v.mensajes !== undefined) {
    if (!Array.isArray(v.mensajes)) return { error: 'Las versiones del mensaje tienen que ser una lista.' };
    if (v.mensajes.length > MAX_VERSIONES) return { error: `Hasta ${MAX_VERSIONES} versiones del mensaje.` };
    const ts = [];
    for (const [i, m] of v.mensajes.entries()) {
      if (typeof m !== 'string') return { error: 'El mensaje tiene que ser texto.' };
      const t = m.replace(/\r\n?/g, '\n').trim();
      if (!t) continue;
      if (t.length > MENSAJE_MAX) return { error: `La versión ${i + 1} admite hasta ${MENSAJE_MAX} caracteres.` };
      if (t.length < 20) return { error: `La versión ${i + 1} es muy corta.` };
      if (APERTURA_VIEJA.test(t)) return { error: `La versión ${i + 1} habla de la apertura ("diciembre", "primer día"): el sitio ya está abierto.` };
      ts.push(t);
    }
    out.mensajes = ts.length ? ts : [MENSAJE_DEFAULT]; // ninguna = el texto aprobado
    out.mensaje = out.mensajes[0];
  } else if (v.mensaje !== undefined) {
    if (typeof v.mensaje !== 'string') return { error: 'El mensaje tiene que ser texto.' };
    const t = v.mensaje.replace(/\r\n?/g, '\n').trim();
    if (t.length > MENSAJE_MAX) return { error: `El mensaje admite hasta ${MENSAJE_MAX} caracteres.` };
    if (t && t.length < 20) return { error: 'El mensaje es muy corto.' };
    if (APERTURA_VIEJA.test(t)) return { error: 'El mensaje habla de la apertura ("diciembre", "primer día"): el sitio ya está abierto.' };
    out.mensaje = t || MENSAJE_DEFAULT; // vacío = el texto aprobado
    out.mensajes = [out.mensaje];
  }
  if (v.ia !== undefined) {
    if (typeof v.ia !== 'boolean') return { error: 'IA: true o false.' };
    out.ia = v.ia;
  }
  if (v.porDia !== undefined) {
    const n = Number(v.porDia);
    if (!Number.isInteger(n) || n < 1 || n > POR_DIA_MAX) return { error: `Por día: un número entero de 1 a ${POR_DIA_MAX}.` };
    out.porDia = n;
  }
  return { valor: out };
}
export async function leerAjustesCaptacion(db) {
  const { rows } = await db.query("SELECT valor FROM ajustes WHERE clave = 'captacion'");
  return mezclarAjustesCaptacion(rows[0] && rows[0].valor);
}

// ---------- Teléfonos (Argentina, E.164 +549…) ----------
// Devuelve { telefono: '+549XXXXXXXXXX' | '+<dígitos>' , comparable, motivo: null | 'extranjero' | 'invalido' }.
// Acepta +54 9 11 2233-4455, +54 11 2233 4455, 011 15 2233-4455, 11 2233 4455, 5491122334455, etc.
export function normalizarTelefono(raw) {
  const s = String(raw || '').trim();
  let d = s.replace(/\D/g, '');
  if (!d) return { telefono: null, comparable: '', motivo: 'invalido' };
  const conMas = /^\s*\+/.test(s) || s.startsWith('00');
  if (s.startsWith('00')) d = d.replace(/^00/, '');
  const nacional = (n) => { // 10 dígitos: característica + número, sin 0 ni 15
    if (n.length === 12) { // con el 15: 11 15 xxxx xxxx, 351 15 xxx xxxx, 2944 15 xx xxxx
      for (const k of [2, 3, 4]) if (n.slice(k, k + 2) === '15' && (k !== 2 || n.startsWith('11'))) return n.slice(0, k) + n.slice(k + 2);
      return null;
    }
    return n.length === 10 && /^[1-9]/.test(n) ? n : null;
  };
  let nac = null;
  if (d.startsWith('549')) nac = d.length === 13 ? d.slice(3) : null;
  else if (d.startsWith('54')) nac = nacional(d.slice(2));
  else if (conMas) return { telefono: '+' + d.slice(0, 15), comparable: d.slice(0, 15), motivo: d.length >= 8 && d.length <= 15 ? 'extranjero' : 'invalido' };
  else if (d.startsWith('0')) nac = nacional(d.replace(/^0+/, ''));
  else nac = nacional(d);
  if (!nac || !/^[1-9]\d{9}$/.test(nac)) return { telefono: '+' + d.slice(0, 15), comparable: telefonoComparable(d.slice(0, 15)), motivo: 'invalido' };
  const e164 = '+549' + nac;
  return { telefono: e164, comparable: telefonoComparable(e164), motivo: null };
}

// ---------- Palabras que sugieren una menor o alguien muy joven (seguridad) ----------
// Sobre el texto normalizado (sin tildes, minúsculas). "niña" se busca antes de normalizar (Nina es un nombre).
const JOVEN = [
  [/\bpendej\w*/, 'pendeja'], [/\bjovencit\w*/, 'jovencita'], [/\bnenit\w*/, 'nenita'], [/\bnenas?\b/, 'nena'],
  [/\blolit\w*/, 'lolita'], [/\bcolegial\w*/, 'colegiala'], [/\bteens?\b|\bteenager\w*/, 'teen'], [/\bmenor(es|cit\w*)?\b/, 'menor'],
  [/\badolescent\w*/, 'adolescente'], [/\brecien cumplid\w*/, 'recién cumplidos'], [/\bpibit\w*/, 'pibita'],
  [/\bchiquilin\w*/, 'chiquilina'], [/\bninit\w*/, 'niñita'], [/\bschool ?girl\w*/, 'schoolgirl'], [/\bbarely legal\b/, 'barely legal'],
  [/\bsecundari\w*/, 'secundaria'],
  [/\b(1[0-7])\s*(anos|anitos|anios)\b/, 'menos de 18 años'], [/\btengo (1[0-7])\b/, 'menos de 18 años'],
];
export function motivoJoven(texto) {
  const crudo = String(texto || '').toLowerCase();
  if (/\bniñ[ao]s?\b/u.test(crudo)) return 'niña';
  const t = normalizar(texto);
  if (!t) return null;
  for (const [re, nombre] of JOVEN) if (re.test(t)) return nombre;
  return null;
}

// ---------- Mensajes del chat ----------
// ¿El texto saliente es el mensaje de captación? (mismo texto, sin importar espacios, mayúsculas ni asteriscos)
const compacto = (s) => normalizar(String(s || '').replace(/\*/g, '')).replace(/\s+/g, ' ');
// mensaje: el texto o la lista de versiones (cualquiera cuenta)
export function esMensajeCaptacion(texto, mensaje) {
  if (Array.isArray(mensaje)) return (mensaje.length ? mensaje : [MENSAJE_DEFAULT]).some((m) => esMensajeCaptacion(texto, m));
  const a = compacto(texto); const b = compacto(mensaje || MENSAJE_DEFAULT);
  if (!a || !b) return false;
  return a === b || (b.length >= 60 && a.includes(b.slice(0, 80))) || (a.length >= 60 && b.includes(a.slice(0, 80)));
}

// Respuesta de alguien invitado que no quiere saber nada: 'rechazo', 'origen' (pregunta de dónde sacamos el número,
// que Juan también cuenta como "no escribir") o null. Solo mensajes cortos: lo largo lo resuelve la IA (herramienta
// no_contactar).
const RECHAZO = [
  /^(no+|nop+|nope|no gracias|no gracia|no, gracias|no me interesa\w*|no estoy interesad[ao]|no interesad[ao]|no quiero|paso|gracias no|no por ahora no)$/,
  /\bno me interesa\b/, /\bno estoy interesad[ao]\b/, /\bno (me|nos) (escrib|molest|contact|mand|jod|llam)\w*/, /\bdej(a|á|en|ame|enme|ate) de (escrib|molest|jod|mand)\w*/,
  /\b(dar(me)? de )?baja\b/, /\bno (vuelvan|vuelvas) a (escrib|mand)\w*/, /\bborr(a|en|ame|enme) (mi|el) (numero|contacto)\b/, /\bno molest\w*/,
  /\b(stop|unsubscribe|leave me alone|not interested|fuck off)\b/,
  /\b(hdp|hijo de puta|hija de puta|la concha|conchud\w*|pelotud\w*|boludo|boluda|forro|forra|chupala|andate a la mierda|la puta que|puto|puta madre|mierda|idiota|estupid\w*|imbecil\w*|tarad[ao]|garca|chantas?)\b/,
];
const ORIGEN = /\b(quien|quienes|de donde|como|donde) (te |les |le )?(dio|dieron|pasaron|paso|saco|sacaron|sacaste|consiguio|consiguieron|conseguiste|obtuvo|obtuvieron|tiene|tienen|tenes)\b.*\b(numero|telefono|cel|celular|contacto|whatsapp|wpp)\b|\bde donde (sacaron|sacaste|tienen|tenes) (mi|este)\b/;
export function respuestaInvitada(texto) {
  const t = normalizar(texto);
  if (!t || t.length > 160) return null;
  if (ORIGEN.test(t)) return 'origen';
  if (RECHAZO.some((re) => re.test(t))) return 'rechazo';
  return null;
}

// ---------- Planilla → contactos ----------
const CAMPOS = {
  nombres: ['nombres', 'nombre', 'name', 'nombre artistico', 'alias'],
  telefono: ['telefono', 'tel', 'celular', 'whatsapp', 'numero', 'phone', 'telefono whatsapp', 'movil'],
  categoria: ['categoria', 'categorias', 'tipo', 'rubro'],
  ciudad: ['ciudad', 'ciudades', 'localidad', 'zona', 'city'],
  sitios: ['sitios', 'sitio', 'fuente', 'fuentes', 'web'],
  avisos: ['cantidad de avisos', 'avisos', 'cant avisos', 'cantidad'],
  url: ['url', 'urls', 'link', 'links', 'enlace', 'aviso'],
  fecha: ['fecha', 'fechas', 'fecha aviso'],
  estado: ['estado'],
  nota: ['nota', 'notas', 'observaciones', 'observacion', 'comentario', 'comentarios'],
};
const ALIAS_CAMPO = new Map();
for (const [k, lista] of Object.entries(CAMPOS)) for (const a of lista) ALIAS_CAMPO.set(a, k);
// Título de columna → campo. Exacto primero; si no, el título empieza con un alias seguido de más palabras
// ("Nombre / alias", "Ciudad / zona", "Sitio(s)", "Avisos con este teléfono", "URL del aviso", "Fecha de relevamiento":
// así vienen en la planilla de captación de Juan, 13/11/2026). El alias más largo gana.
const ALIAS_ORDENADOS = [...ALIAS_CAMPO.keys()].sort((a, b) => b.length - a.length);
function campoDeTitulo(h) {
  const t = normalizar(h);
  if (!t) return null;
  if (ALIAS_CAMPO.has(t)) return ALIAS_CAMPO.get(t);
  const a = ALIAS_ORDENADOS.find((x) => t.startsWith(x + ' '));
  return a ? ALIAS_CAMPO.get(a) : null;
}
const lista = (s, sep = /\s*[,;|/]\s*/) => String(s || '').split(sep).map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean);
const unir = (a, b, max) => { const out = [...a]; const vistos = new Set(a.map((x) => x.toLowerCase())); for (const x of b) { const k = x.toLowerCase(); if (!vistos.has(k)) { vistos.add(k); out.push(x); } } return out.slice(0, max); };
// Estado escrito a mano en la planilla (solo los que evitan escribir de más; lo demás queda "pendiente")
function estadoPlanilla(s) {
  const t = normalizar(s);
  if (!t) return null;
  if (/no escribir|no contactar|baja|no molestar/.test(t)) return 'no_escribir';
  if (/descart/.test(t)) return 'descartado';
  if (/revisar/.test(t)) return 'revisar';
  if (/enviad|contactad|escrit/.test(t)) return 'enviado';
  return null;
}

// filas (string[][]) → { contactos, filasLeidas, sinTelefono, repetidosEnArchivo, columnas } o { error }
export function contactosDeFilas(filas) {
  let cab = -1; let mapa = null;
  for (let i = 0; i < Math.min(15, filas.length); i++) {
    const m = {};
    (filas[i] || []).forEach((h, j) => { const k = campoDeTitulo(h); if (k && m[k] === undefined) m[k] = j; });
    if (m.telefono !== undefined) { cab = i; mapa = m; break; }
  }
  if (cab < 0) return { error: 'No encontré la columna del teléfono. La primera fila tiene que tener los títulos (Nombres, Teléfono, Ciudad…).' };
  const porTel = new Map();
  let leidas = 0; let sinTel = 0; let repetidos = 0;
  for (let i = cab + 1; i < filas.length; i++) {
    const f = filas[i] || [];
    const v = (k) => (mapa[k] !== undefined ? String(f[mapa[k]] || '').trim() : '');
    if (!f.some((x) => String(x || '').trim())) continue;
    leidas++;
    const tel = normalizarTelefono(v('telefono'));
    if (!tel.telefono) { sinTel++; continue; }
    const avisos = Math.max(1, Math.min(10000, parseInt(v('avisos').replace(/\D/g, ''), 10) || 1));
    const nuevo = {
      telefono: tel.telefono, comparable: tel.comparable, motivoTel: tel.motivo,
      nombres: lista(v('nombres')).map((x) => x.slice(0, 80)).slice(0, 20),
      ciudades: lista(v('ciudad')).map((x) => x.slice(0, 80)).slice(0, 10),
      categorias: lista(v('categoria')).map((x) => x.slice(0, 40)).slice(0, 5),
      sitios: lista(v('sitios')).map((x) => x.slice(0, 60)).slice(0, 10),
      urls: lista(v('url'), /\s*[\s,;|]\s*/).filter((u) => /^https?:\/\/\S+$/i.test(u)).map((x) => x.slice(0, 300)).slice(0, 10),
      avisos, fecha: v('fecha').slice(0, 40), nota: v('nota').slice(0, 500), estadoPlanilla: estadoPlanilla(v('estado')),
    };
    const ya = porTel.get(tel.telefono);
    if (ya) {
      repetidos++;
      ya.nombres = unir(ya.nombres, nuevo.nombres, 20); ya.ciudades = unir(ya.ciudades, nuevo.ciudades, 10);
      ya.categorias = unir(ya.categorias, nuevo.categorias, 5); ya.sitios = unir(ya.sitios, nuevo.sitios, 10); ya.urls = unir(ya.urls, nuevo.urls, 10);
      ya.avisos = Math.min(10000, ya.avisos + nuevo.avisos);
      ya.nota = [ya.nota, nuevo.nota].filter(Boolean).join(' · ').slice(0, 500);
      ya.estadoPlanilla = ya.estadoPlanilla || nuevo.estadoPlanilla;
      if (!ya.fecha) ya.fecha = nuevo.fecha;
    } else porTel.set(tel.telefono, nuevo);
  }
  const contactos = [...porTel.values()].map((c) => {
    // Seguridad primero: palabras de alguien muy joven en los nombres o la nota; después, el número
    const joven = motivoJoven([...c.nombres, c.nota].join(' · '));
    let estado = 'pendiente'; let motivo = null; let tipoMotivo = null;
    if (joven) { estado = 'revisar'; tipoMotivo = 'joven'; motivo = `El nombre o la nota dice "${joven}": confirmá que es mayor de edad antes de escribirle.`; }
    else if (c.motivoTel === 'extranjero') { estado = 'revisar'; tipoMotivo = 'telefono'; motivo = 'Número extranjero (no es de Argentina).'; }
    else if (c.motivoTel === 'invalido') { estado = 'revisar'; tipoMotivo = 'telefono'; motivo = 'Número inválido o incompleto.'; }
    else if (c.estadoPlanilla === 'revisar') { estado = 'revisar'; tipoMotivo = 'planilla'; motivo = `La planilla lo marca para revisar${c.nota ? `: ${c.nota.slice(0, 160)}` : '.'}`; }
    else if (c.estadoPlanilla) estado = c.estadoPlanilla;
    return { ...c, estado, motivo, tipoMotivo };
  });
  return { contactos, filasLeidas: leidas, sinTelefono: sinTel, repetidosEnArchivo: repetidos, columnas: Object.keys(mapa) };
}

// ---------- Base ----------
// Importa (o vuelve a importar) sin duplicar: une nombres, ciudades, sitios y enlaces; avisos = el mayor; el estado
// guardado se respeta, salvo que un contacto pendiente sin revisar traiga ahora palabras de alguien muy joven (pasa a
// "revisar"). Los teléfonos que ya son de un perfil del sitio quedan "ya está en el sitio". La zona (provincia y
// localidad) se vuelve a calcular con las ciudades ya unidas.
export async function importarContactos(pool, contactos) {
  const lote = contactos.map((c) => ({
    telefono: c.telefono, comparable: c.comparable, nombres: c.nombres, ciudades: c.ciudades, categorias: c.categorias, sitios: c.sitios,
    urls: c.urls, avisos: c.avisos, fecha_aviso: c.fecha || null, nota: c.nota || null, estado: c.estado, motivo: c.motivo, tipo_motivo: c.tipoMotivo,
  }));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query(
      `INSERT INTO captacion_contactos AS c (telefono, comparable, nombres, ciudades, categorias, sitios, urls, avisos, fecha_aviso, nota, estado, motivo, tipo_motivo)
       SELECT x.telefono, x.comparable, x.nombres, x.ciudades, x.categorias, x.sitios, x.urls, x.avisos, x.fecha_aviso, x.nota, x.estado, x.motivo, x.tipo_motivo
         FROM jsonb_to_recordset($1::jsonb) AS x(telefono text, comparable text, nombres text[], ciudades text[], categorias text[], sitios text[], urls text[],
              avisos int, fecha_aviso text, nota text, estado text, motivo text, tipo_motivo text)
       ON CONFLICT (telefono) DO UPDATE SET
         nombres = (SELECT COALESCE(array_agg(v ORDER BY o), '{}') FROM (SELECT DISTINCT ON (lower(v)) v, o FROM unnest(c.nombres || EXCLUDED.nombres) WITH ORDINALITY AS u(v, o) ORDER BY lower(v), o) z)[1:20],
         ciudades = (SELECT COALESCE(array_agg(v ORDER BY o), '{}') FROM (SELECT DISTINCT ON (lower(v)) v, o FROM unnest(c.ciudades || EXCLUDED.ciudades) WITH ORDINALITY AS u(v, o) ORDER BY lower(v), o) z)[1:10],
         categorias = (SELECT COALESCE(array_agg(v ORDER BY o), '{}') FROM (SELECT DISTINCT ON (lower(v)) v, o FROM unnest(c.categorias || EXCLUDED.categorias) WITH ORDINALITY AS u(v, o) ORDER BY lower(v), o) z)[1:5],
         sitios = (SELECT COALESCE(array_agg(v ORDER BY o), '{}') FROM (SELECT DISTINCT ON (lower(v)) v, o FROM unnest(c.sitios || EXCLUDED.sitios) WITH ORDINALITY AS u(v, o) ORDER BY lower(v), o) z)[1:10],
         urls = (SELECT COALESCE(array_agg(v ORDER BY o), '{}') FROM (SELECT DISTINCT ON (v) v, o FROM unnest(c.urls || EXCLUDED.urls) WITH ORDINALITY AS u(v, o) ORDER BY v, o) z)[1:10],
         avisos = GREATEST(c.avisos, EXCLUDED.avisos),
         fecha_aviso = COALESCE(EXCLUDED.fecha_aviso, c.fecha_aviso),
         nota = COALESCE(EXCLUDED.nota, c.nota),
         estado = CASE WHEN c.estado IN ('pendiente', 'abierto') AND c.revisado IS NULL AND EXCLUDED.estado = 'revisar' AND EXCLUDED.tipo_motivo = 'joven' THEN 'revisar' ELSE c.estado END,
         motivo = CASE WHEN c.estado IN ('pendiente', 'abierto') AND c.revisado IS NULL AND EXCLUDED.estado = 'revisar' AND EXCLUDED.tipo_motivo = 'joven' THEN EXCLUDED.motivo ELSE c.motivo END,
         tipo_motivo = CASE WHEN c.estado IN ('pendiente', 'abierto') AND c.revisado IS NULL AND EXCLUDED.estado = 'revisar' AND EXCLUDED.tipo_motivo = 'joven' THEN 'joven' ELSE c.tipo_motivo END,
         actualizado = now()
       RETURNING c.id, c.ciudades, (xmax = 0) AS nuevo`, [JSON.stringify(lote)]);
    const nuevos = r.rows.filter((x) => x.nuevo).length;
    await guardarZonas(client, r.rows, await cargarNormalizadorZonas(client));
    // Ya están en el sitio (WhatsApp de un perfil): se excluyen de la cola
    const enSitio = await client.query(
      `UPDATE captacion_contactos cc SET estado = 'en_sitio', cuenta_id = p.cuenta_id, actualizado = now()
         FROM perfiles p
        WHERE cc.estado IN ('pendiente', 'abierto') AND COALESCE(p.datos->>'whatsapp', '') <> ''
          AND cc.comparable = captacion_comparable(p.datos->>'whatsapp')
          AND cc.comparable = ANY($1::text[])
       RETURNING cc.id`, [lote.map((x) => x.comparable)]);
    await client.query('COMMIT');
    return { nuevos, actualizados: r.rows.length - nuevos, enSitio: enSitio.rowCount };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// Contacto de captación de un teléfono (dígitos de WhatsApp) o null
export async function contactoPorTelefono(db, telefono) {
  const comp = telefonoComparable(telefono);
  if (comp.length < 8) return null;
  const { rows } = await db.query('SELECT * FROM captacion_contactos WHERE comparable = $1 ORDER BY creado LIMIT 1', [comp]);
  return rows[0] || null;
}
