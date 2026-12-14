// Modo prueba (14/12/2026, pedido de Juan): las cuentas marcadas como "de prueba" (Admin → Acompañantes → su ficha) no
// existen para el público: ni listadas ni por link directo. Para probar todas las funciones de la web con ellas, el admin
// prende el "modo prueba" en SU navegador desde Admin (botón "Ver el sitio en modo prueba" de la ficha): el servidor le
// pone una cookie firmada y, con ella, ese navegador ve el sitio con las cuentas de prueba como si fueran públicas
// (routes/sitio.js, routes/spa-sitio.js, routes/contenido.js, routes/cliente.js). Sin la cookie no hay forma de verlas.
//
// - La cookie solo la pone el admin: POST /acompanantes/:id/modo-prueba (routes/admin-fase1.js), con su sesión, mismo
//   origen y X-SR-Admin: 1. El admin vive en ADMIN_PATH, en el mismo origen que el sitio: la cookie queda en el sitio.
// - sr_modo_prueba = 1.<vence en segundos Unix>.<HMAC-SHA256 base64url>. HttpOnly, SameSite=Lax (llega al volver de
//   Mercado Pago, que es una navegación), Secure en https, vale 12 horas. No hay nada que adivinar ni guardar en la base:
//   sin la clave del servidor no se puede fabricar una, y una vencida no sirve.
// - La clave sale de ADMIN_PASSWORD (y SECRETS_KEY si está): la misma contraseña que da acceso al admin. Si cambia, las
//   cookies que quedaban dejan de valer. Sin admin habilitado (sin ADMIN_USER/ADMIN_PASSWORD) no hay modo prueba.
// - Las notificaciones de Mercado Pago (POST /api/mp/webhook) no pasan por acá: son de servidor a servidor.
import crypto from 'node:crypto';
import { parseCookies } from './auth.js';

export const COOKIE_MODO_PRUEBA = 'sr_modo_prueba';
export const MODO_PRUEBA_HORAS = 12;
const VERSION = '1';
const FORMATO = /^1\.(\d{1,12})\.([A-Za-z0-9_-]{43})$/;
const MARGEN_MS = 60 * 1000; // tolerancia de reloj al controlar que no venza más allá de lo que se emite

export function createModoPrueba({ secreto = '', secure = false, horas = MODO_PRUEBA_HORAS, ahora = () => Date.now() } = {}) {
  const habilitado = typeof secreto === 'string' && secreto !== '';
  // Clave propia de esta cookie, derivada del secreto del servidor (así el mismo secreto no firma nada más)
  const clave = habilitado ? crypto.createHmac('sha256', secreto).update('sr:modo-prueba:v1').digest() : null;
  const firmar = (txt) => crypto.createHmac('sha256', clave).update(txt).digest('base64url');
  const duracionMs = horas * 3600 * 1000;

  // Valor de la cookie, que vence `horas` después de desdeMs
  function token(desdeMs = ahora()) {
    if (!habilitado) throw new Error('modo prueba deshabilitado');
    const cuerpo = `${VERSION}.${Math.floor((desdeMs + duracionMs) / 1000)}`;
    return `${cuerpo}.${firmar(cuerpo)}`;
  }

  // ¿Es un valor firmado por este servidor y todavía no vencido? Nunca vale por más de `horas` desde ahora.
  function valido(valor) {
    if (!habilitado || typeof valor !== 'string' || valor.length > 80) return false;
    const m = FORMATO.exec(valor);
    if (!m) return false;
    const esperado = Buffer.from(firmar(`${VERSION}.${m[1]}`));
    const recibido = Buffer.from(m[2]);
    if (recibido.length !== esperado.length || !crypto.timingSafeEqual(recibido, esperado)) return false;
    const venceMs = Number(m[1]) * 1000;
    const t = ahora();
    return venceMs > t && venceMs <= t + duracionMs + MARGEN_MS;
  }

  const cookie = (valor, maxAgeSeg) => [
    `${COOKIE_MODO_PRUEBA}=${valor}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeg}`, ...(secure ? ['Secure'] : []),
  ].join('; ');

  return {
    habilitado,
    // Pone la cookie en la respuesta (la llama el admin). → { vence: Date }
    emitir(res) {
      const t = ahora();
      res.append('Set-Cookie', cookie(token(t), horas * 3600));
      return { vence: new Date(t + duracionMs) };
    },
    // Borra la cookie (botón "Salir" del sitio)
    salir(res) { res.append('Set-Cookie', cookie('', 0)); },
    // ¿Este pedido trae una cookie de modo prueba válida? (se calcula una vez por pedido)
    activo(req) {
      if (!habilitado || !req) return false;
      if (req.srModoPrueba === undefined) req.srModoPrueba = valido(parseCookies(req.headers && req.headers.cookie)[COOKIE_MODO_PRUEBA]);
      return req.srModoPrueba;
    },
    token, valido,
  };
}
