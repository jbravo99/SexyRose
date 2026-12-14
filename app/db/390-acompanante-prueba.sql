-- Acompañante de prueba (14/12/2026, pedido de Juan): una cuenta que el admin marca como "de prueba" (Admin →
-- Acompañantes → su ficha → "Acompañante de prueba") para probar todas las funciones del sitio, también una compra real
-- de contenido con Mercado Pago, sin que el público la vea y sin ensuciar los números reales.
--   - perfiles.prueba: para el público el perfil NO existe. No aparece en ningún lugar del sitio (inicio, planes, lugares,
--     Cerca, Swipe, Shorts, Stars, historias, destacadas, mapa del sitio ni contadores públicos: ver PERFIL_PUBLICO_SQL en
--     lib/perfiles.js) y su dirección /perfil/<slug> responde como la de un perfil que no existe: tampoco por link directo.
--     Solo se ve desde el navegador del admin con el "modo prueba" prendido (Admin → su ficha → "Ver el sitio en modo
--     prueba", cookie firmada de lib/modo-prueba.js). Comprar, conectar Mercado Pago y cargar packs funcionan igual que en
--     cualquier cuenta.
--   - ventas_contenido.prueba: la venta guarda si la cuenta era de prueba al crearse (lib/contenido.js, iniciarPago).
--     Así queda clasificada aunque después se saque la marca. Admin → Ventas de contenido la muestra como "Prueba" y no
--     la suma en los totales ni en Admin → Métricas.
-- Idempotente: se vuelve a aplicar en cada arranque.
ALTER TABLE perfiles ADD COLUMN IF NOT EXISTS prueba boolean NOT NULL DEFAULT false;
ALTER TABLE ventas_contenido ADD COLUMN IF NOT EXISTS prueba boolean NOT NULL DEFAULT false;
