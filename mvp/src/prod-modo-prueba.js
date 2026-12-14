/* ============================================================
   SexyRose — prod-modo-prueba.js (solo sitio real; la demo no lo lleva: ver mvp/build.py)
   Modo prueba (14/12/2026, pedido de Juan): las cuentas marcadas "de prueba" no existen para el público. Para probar todas
   las funciones del sitio con ellas, el admin prende el modo prueba en SU navegador desde Admin → Acompañantes → la ficha de
   una cuenta de prueba → "Ver el sitio en modo prueba". El servidor le pone una cookie firmada (app/lib/modo-prueba.js) y,
   mientras la tenga, sirve el sitio con las cuentas de prueba como si fueran públicas (también con la home provisoria),
   marca <html data-modo-prueba> y da los datos en /api/sitio/estado-prueba (la dirección la elige loadEstado, prod-sitio.js).
   Este módulo agrega solo lo del navegador:
   - una barra discreta arriba de todo, "Modo prueba", con el botón "Salir" (borra la cookie y vuelve al inicio);
   - que el <head> siga noindex,nofollow, sin canonical ni hreflang, aunque se navegue por dentro del sitio.
   Sin <html data-modo-prueba> (cualquier visitante) no hace nada. Lo que se haga en este modo no suma a los contadores del
   servidor: los descarta cuando llegan con la cookie.
   ============================================================ */
(function () {
  'use strict';
  if (window.HH_PROD !== 'sitio' || !window.HH || window.HH_DEMO) return;
  if (!document.documentElement.hasAttribute('data-modo-prueba')) return;

  // Siempre noindex,nofollow: el servidor ya lo manda en la cáscara (etiqueta y X-Robots-Tag); esto cubre el cambio de página
  // sin recargar, que reescribe el <head> con las reglas del sitio público
  const aplicar = HH.applySeoHead;
  if (typeof aplicar === 'function') {
    HH.applySeoHead = function (m) { return aplicar.call(this, Object.assign({}, m, { robots: 'noindex,nofollow', canonical: null, alternates: null, ld: [] })); };
  }

  const bar = document.createElement('div');
  bar.className = 'sr-mp';
  bar.setAttribute('role', 'status');
  bar.setAttribute('data-noi18n', '');
  bar.innerHTML = '<strong>Modo prueba</strong><span class="sr-mp-txt">solo en este navegador · no suma a las métricas</span><button type="button" class="sr-mp-out">Salir</button>';
  const header = document.getElementById('appHeader');
  document.body.insertBefore(bar, header || document.body.firstChild);

  const out = bar.querySelector('.sr-mp-out');
  out.addEventListener('click', () => {
    out.disabled = true;
    fetch('/api/sitio/modo-prueba/salir', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'X-SR': '1' }, body: '{}' })
      .then((r) => { if (!r.ok) throw new Error('salir'); location.assign('/'); })
      .catch(() => { out.disabled = false; if (HH.toast) HH.toast('No pude salir del modo prueba. Probá de nuevo.', { type: 'danger' }); });
  });
})();
