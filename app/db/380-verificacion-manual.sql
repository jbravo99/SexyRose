-- Verificación a mano (03/12/2026, Juan: "eliminemos la verificación; a toda persona que se registre le solicitaré por
-- email que verifique su perfil"): el panel ya no tiene la sección Verificación. El admin la marca verificada desde la
-- ficha (POST /admin/acompanantes/:id/verificacion {decision: 'marcar'}); queda un registro aprobado sin archivos.
ALTER TABLE verificaciones ADD COLUMN IF NOT EXISTS manual boolean NOT NULL DEFAULT false;
