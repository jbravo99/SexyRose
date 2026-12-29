-- Captación por zona (29/12/2026, pedido de Juan): provincia y localidad o barrio que salen de las ciudades de cada
-- contacto, para ver la cola del día y la lista de una sola zona. Las calcula lib/captacion-zonas.js al importar y al
-- arrancar; zona_version dice con qué versión de las reglas (NULL = falta calcular). provincia NULL = "Sin zona".
-- Idempotente: se vuelve a aplicar en cada arranque.
ALTER TABLE captacion_contactos ADD COLUMN IF NOT EXISTS provincia text;
ALTER TABLE captacion_contactos ADD COLUMN IF NOT EXISTS localidad text;
ALTER TABLE captacion_contactos ADD COLUMN IF NOT EXISTS zona_version int;
CREATE INDEX IF NOT EXISTS captacion_zona_idx ON captacion_contactos (provincia, localidad);
