// Captación por zona (29/12/2026, pedido de Juan: separar la lista por ubicación para trabajar una zona entera).
// El texto libre de "ciudades" de la planilla ("Palermo Soho Capital Federal", "Moron Buenos Aires", "Centro Mar del
// Plata Buenos Aires") pasa a dos niveles: provincia ("CABA", "Buenos Aires", "Córdoba"…) y localidad o barrio
// ("Palermo", "Morón", "Mar del Plata"). Se reusan los lugares del sitio (tabla ubicaciones: Georef más los cargados a
// mano) y los barrios y partidos de lib/georef.js; las tablas de alias cubren los huecos (Microcentro, "Centro X",
// sub-barrios, avenidas o lugares que no son localidades). Sin nada reconocible: provincia NULL ("Sin zona").
// Si cambian estas reglas o los alias, subir ZONAS_VERSION: los contactos se vuelven a calcular al arrancar.
import { indiceUbicaciones } from './catalogos.js';
import { BARRIOS_CABA, CABA_ID, GBA, norm, sinPrefijo, slugify } from './georef.js';

export const ZONAS_VERSION = 1;
export const SIN_ZONA = 'sin-zona'; // valor del filtro para los que quedaron sin provincia

const CABA = 'CABA';
const PBA = 'Buenos Aires';
export const PROVINCIAS_ZONA = Object.freeze([
  CABA, PBA, 'Catamarca', 'Chaco', 'Chubut', 'Córdoba', 'Corrientes', 'Entre Ríos', 'Formosa', 'Jujuy', 'La Pampa', 'La Rioja',
  'Mendoza', 'Misiones', 'Neuquén', 'Río Negro', 'Salta', 'San Juan', 'San Luis', 'Santa Cruz', 'Santa Fe',
  'Santiago del Estero', 'Tierra del Fuego', 'Tucumán',
]);
// id de la provincia en la tabla ubicaciones → nombre corto
const PROVINCIA_DE_ID = new Map(PROVINCIAS_ZONA.map((p) => [p === CABA ? CABA_ID : slugify('Provincia de ' + p), p]));
const PROVINCIA_POR_NOMBRE = new Map(PROVINCIAS_ZONA.map((p) => [norm(p), p]));
const CAPITAL = {
  Catamarca: 'San Fernando del Valle de Catamarca', Chaco: 'Resistencia', Chubut: 'Rawson', 'Córdoba': 'Córdoba',
  Corrientes: 'Corrientes', 'Entre Ríos': 'Paraná', Formosa: 'Formosa', Jujuy: 'San Salvador de Jujuy', 'La Pampa': 'Santa Rosa',
  'La Rioja': 'La Rioja', Mendoza: 'Mendoza', Misiones: 'Posadas', 'Neuquén': 'Neuquén', 'Río Negro': 'Viedma', Salta: 'Salta',
  'San Juan': 'San Juan', 'San Luis': 'San Luis', 'Santa Cruz': 'Río Gallegos', 'Santa Fe': 'Santa Fe',
  'Santiago del Estero': 'Santiago del Estero', 'Tierra del Fuego': 'Ushuaia', 'Tucumán': 'San Miguel de Tucumán',
};

// Terminaciones que dicen la provincia ("… Capital Federal", "… Buenos Aires"), las más largas primero
const TERMINACIONES = [
  ...PROVINCIAS_ZONA.map((p) => [norm(p), p]),
  ['capital federal', CABA], ['ciudad autonoma de buenos aires', CABA], ['ciudad de buenos aires', CABA], ['c a b a', CABA],
  ['provincia de buenos aires', PBA], ['gran buenos aires', PBA], ['bs as', PBA], ['bsas', PBA], ['gba', PBA],
].sort((a, b) => b[0].length - a[0].length);

const ABREVIATURAS = { gral: 'general', cnel: 'coronel', gdor: 'gobernador', pte: 'presidente', ing: 'ingeniero', sta: 'santa', pcia: 'provincia' };

// Alias dentro de una provincia: texto (sin la provincia) → localidad o barrio; un par [provincia, localidad] si la
// planilla la pone en otra ("Cipolletti Neuquen" es de Río Negro).
const ALIAS = {
  [CABA]: {
    // El centro de la Ciudad es el barrio de San Nicolás
    microcentro: 'San Nicolás', centro: 'San Nicolás', obelisco: 'San Nicolás', tribunales: 'San Nicolás',
    once: 'Balvanera', abasto: 'Balvanera', congreso: 'Balvanera',
    'palermo soho': 'Palermo', 'palermo hollywood': 'Palermo', 'alto palermo': 'Palermo', 'las canitas': 'Palermo', canitas: 'Palermo', 'plaza italia': 'Palermo',
    'barrio norte': 'Recoleta', 'facultad de medicina': 'Recoleta', 'belgrano r': 'Belgrano', 'parque centenario': 'Caballito',
    pompeya: 'Nueva Pompeya', paternal: 'La Paternal', boca: 'La Boca', montserrat: 'Monserrat', 'villa gral mitre': 'Villa General Mitre',
  },
  [PBA]: {
    mdp: 'Mar del Plata', 'la perla': 'Mar del Plata', 'punta mogotes': 'Mar del Plata', 'playa grande': 'Mar del Plata', guemes: 'Mar del Plata',
    torreon: 'Mar del Plata', 'paseo aldrey': 'Mar del Plata', alderey: 'Mar del Plata', 'plaza colon': 'Mar del Plata',
    'belen de escobar': 'Escobar', 'san martin': 'San Martín', 'general san martin': 'San Martín', '3 de febrero': 'Tres de Febrero',
    padua: 'San Antonio de Padua', laferrere: 'Gregorio de Laferrere', '197 y panamericana': 'General Pacheco', 'talar de pacheco': 'El Talar',
    polvorines: 'Los Polvorines', maschwitz: 'Ingeniero Maschwitz', 'pablo nogues': 'Ingeniero Pablo Nogués', guillon: 'Luis Guillón',
    lavallol: 'Llavallol', 'cruce varela': 'Florencio Varela', boulogne: 'Boulogne', 'jose leon suarez': 'José León Suárez',
    'don torcuato': 'Don Torcuato', 'villa madero': 'Villa Madero', 'villa celina': 'Villa Celina', 'manuel alberti': 'Manuel Alberti',
    carupa: 'Tigre', 'las toninas': 'Las Toninas', 'costa del este': 'Costa del Este',
  },
  'Santa Fe': {
    // Barrios y lugares de Rosario que la planilla nombra sin la ciudad
    pichincha: 'Rosario', 'barrio pichincha': 'Rosario', echesortu: 'Rosario', fisherton: 'Rosario', 'barrio abasto': 'Rosario',
    'barrio martin': 'Rosario', 'republica de la sexta': 'Rosario', monumento: 'Rosario', 'av pellegrini': 'Rosario', 'zona facultad medicina': 'Rosario',
  },
  'Córdoba': {
    'nueva cordoba': 'Córdoba', 'alta cordoba': 'Córdoba', 'general paz': 'Córdoba', alberdi: 'Córdoba', 'alto alberdi': 'Córdoba',
    cofico: 'Córdoba', guemes: 'Córdoba', 'patio olmos': 'Córdoba', 'barrio villa cabrera': 'Córdoba', 'barrio maipu': 'Córdoba',
    'cordoba tribunales': 'Córdoba', 'carlos paz': 'Villa Carlos Paz',
  },
  Mendoza: { 'parque central': 'Mendoza', lujan: 'Luján de Cuyo' },
  'Neuquén': { 'alto neuquen': 'Neuquén', cipolletti: ['Río Negro', 'Cipolletti'] },
  'Río Negro': { bariloche: 'San Carlos de Bariloche' },
  'Santa Cruz': { calafate: 'El Calafate' },
  Catamarca: { 's f del valle': CAPITAL.Catamarca },
  'Tucumán': { 's miguel': CAPITAL['Tucumán'], 'san miguel': CAPITAL['Tucumán'] },
  'Tierra del Fuego': { ushuahia: 'Ushuaia' },
};

// Sin provincia: los nombres repetidos en varias provincias, por el uso de la planilla (la mayoría son del GBA), y los
// apodos. [provincia, localidad | null]
const SUELTOS = {
  'san miguel': [PBA, 'San Miguel'], merlo: [PBA, 'Merlo'], moreno: [PBA, 'Moreno'], 'san justo': [PBA, 'San Justo'],
  'san martin': [PBA, 'San Martín'], pilar: [PBA, 'Pilar'], 'san fernando': [PBA, 'San Fernando'], 'santa rosa': ['La Pampa', 'Santa Rosa'],
  'san bernardo': [PBA, 'San Bernardo'],
  bariloche: ['Río Negro', 'San Carlos de Bariloche'], calafate: ['Santa Cruz', 'El Calafate'], 'carlos paz': ['Córdoba', 'Villa Carlos Paz'],
  'nueva cordoba': ['Córdoba', 'Córdoba'], ushuahia: ['Tierra del Fuego', 'Ushuaia'], 's f del valle': ['Catamarca', CAPITAL.Catamarca],
  'zona norte': [PBA, null], 'zona sur': [PBA, null], 'zona oeste': [PBA, null],
};

const tabla = (o, f) => new Map(Object.entries(o).map(([k, v]) => [norm(k), f(v)]));
const ALIAS_PROV = new Map(Object.entries(ALIAS).map(([prov, o]) => [prov, tabla(o, (v) => (Array.isArray(v) ? { provincia: v[0], localidad: v[1] } : { provincia: prov, localidad: v }))]));
const ALIAS_SUELTO = tabla(SUELTOS, ([provincia, localidad]) => ({ provincia, localidad, generica: !localidad }));

// Prefijos y sufijos que no cambian el lugar: "Centro X", "X Centro", "Barrio X", "X Capital", "Departamento X"
const sinGenericos = (t) => t.replace(/^(?:(?:centro|microcentro|barrio|barrrio|departamento|depto) )+/, '').replace(/(?: (?:centro|capital))+$/, '');

// ubicaciones: filas de la tabla (id, nombre, tipo, padre, fuente, activa). Sin filas igual reconoce provincias, barrios
// de la Ciudad, partidos del GBA y los alias. → zonaDe(ciudades) = { provincia, localidad }
export function crearNormalizadorZonas(ubicaciones = []) {
  const lugares = new Map(PROVINCIAS_ZONA.map((p) => [p, new Map()])); // provincia → nombre normalizado → nombre
  const agregar = (prov, nombre) => { const m = lugares.get(prov); const k = norm(nombre); if (!m.has(k)) m.set(k, String(nombre).trim()); return m.get(k); };
  for (const [nombre] of BARRIOS_CABA) agregar(CABA, nombre);
  const gba = new Map(); // nombre normalizado → nombre (partidos del GBA y sus localidades)
  for (const p of Object.values(GBA).flat()) gba.set(norm(p), agregar(PBA, p));
  const manuales = new Map(); // las cargadas a mano: las ciudades principales

  // Los lugares del sitio (aunque estén ocultos: acá solo ubican). Primero los cargados a mano: su nombre gana sobre Georef
  const porId = new Map(ubicaciones.map((r) => [r.id, r]));
  const indice = indiceUbicaciones(ubicaciones.map((r) => ({ ...r, activa: true })))
    .sort((a, b) => (porId.get(a.id).fuente === 'georef') - (porId.get(b.id).fuente === 'georef'));
  for (const l of indice) {
    const prov = PROVINCIA_DE_ID.get(l.provincia) || PROVINCIA_POR_NOMBRE.get(norm(sinPrefijo(porId.get(l.provincia).nombre)));
    if (!prov) continue;
    const nombre = agregar(prov, l.nombre);
    const fila = porId.get(l.id);
    const padre = fila.padre ? porId.get(fila.padre) : null;
    if (padre && padre.tipo === 'zona') gba.set(l.n, nombre);
    if (fila.fuente !== 'georef' && !manuales.has(l.n)) manuales.set(l.n, { provincia: prov, localidad: nombre });
  }
  const provinciasDe = new Map(); // nombre normalizado → provincias donde existe
  for (const [prov, m] of lugares) for (const k of m.keys()) provinciasDe.set(k, [...(provinciasDe.get(k) || []), prov]);

  // Texto que venía con la provincia al final
  function enProvincia(prov, resto, deBarrio = false) {
    if (!resto) return { provincia: prov, localidad: null };
    const alias = ALIAS_PROV.get(prov)?.get(resto);
    if (alias) return alias;
    const propia = prov !== CABA && prov !== PBA; // provincias cuya capital es la ciudad que se sobreentiende
    if (propia && (resto === norm(prov) || resto === `${norm(prov)} capital` || resto === 'capital')) return { provincia: prov, localidad: CAPITAL[prov] };
    // "Barrio X" es un barrio de la ciudad principal, no un pueblo que se llame X
    const hay = (!deBarrio || prov === CABA) && lugares.get(prov).get(resto);
    if (hay) return { provincia: prov, localidad: hay };
    const limpio = sinGenericos(resto);
    if (limpio && limpio !== resto) return enProvincia(prov, limpio, deBarrio || /^barr+io /.test(resto));
    if (propia && (resto === 'centro' || resto === 'microcentro')) return { provincia: prov, localidad: CAPITAL[prov] };
    // Un barrio de la Ciudad puesto como "Buenos Aires"
    if (prov === PBA && resto !== 'centro') {
      const b = lugares.get(CABA).get(resto);
      if (b) return { provincia: CABA, localidad: b };
      const a = ALIAS_PROV.get(CABA).get(resto);
      if (a) return a;
    }
    return { provincia: prov, localidad: null };
  }

  // Texto sin provincia
  function suelto(t, deBarrio = false) {
    const alias = ALIAS_SUELTO.get(t);
    if (alias) return alias;
    const barrio = lugares.get(CABA).get(t);
    if (barrio) return { provincia: CABA, localidad: barrio };
    const deCaba = t !== 'centro' && ALIAS_PROV.get(CABA).get(t);
    if (deCaba) return deCaba;
    if (!deBarrio) {
      if (gba.has(t)) return { provincia: PBA, localidad: gba.get(t) };
      if (manuales.has(t)) return manuales.get(t);
      const dePba = ALIAS_PROV.get(PBA).get(t);
      if (dePba) return dePba;
      const prov = t.endsWith(' capital') && PROVINCIA_POR_NOMBRE.get(t.slice(0, -' capital'.length));
      if (prov && CAPITAL[prov]) return { provincia: prov, localidad: CAPITAL[prov] };
      const donde = provinciasDe.get(t); // de otro modo, solo si el nombre existe en una sola provincia
      if (donde && donde.length === 1) return { provincia: donde[0], localidad: lugares.get(donde[0]).get(t) };
    }
    const limpio = sinGenericos(t);
    return limpio && limpio !== t ? suelto(limpio, deBarrio || /^barr+io /.test(t)) : null;
  }

  // Una entrada de "ciudades" → { provincia, localidad, generica? } o null si no se reconoce
  function entrada(texto) {
    const t = norm(texto).split(' ').map((w) => ABREVIATURAS[w] || w).join(' ').replace(/ argentina$/, '');
    if (!t) return null;
    // El nombre de una provincia solo: la provincia, sin adivinar la ciudad ("Buenos Aires" puede ser cualquiera de las dos)
    const sola = PROVINCIA_POR_NOMBRE.get(t);
    if (sola) return { provincia: sola, localidad: null, generica: sola === PBA };
    // Nombres completos que terminan como una provincia ("San Miguel de Tucumán", "San Salvador de Jujuy")
    const entero = ALIAS_SUELTO.get(t) || manuales.get(t);
    if (entero) return entero;
    for (const [fin, prov] of TERMINACIONES) {
      if (t === fin) return { provincia: prov, localidad: null };
      if (t.endsWith(' ' + fin)) return enProvincia(prov, t.slice(0, -fin.length - 1));
    }
    return suelto(t);
  }

  // Varias ciudades en el mismo contacto: manda la primera reconocida (un "Buenos Aires" suelto solo si no hay otra);
  // la localidad, la primera que haya de esa provincia ("Capital Federal / Caballito" → CABA, Caballito).
  return function zonaDe(ciudades) {
    const es = (Array.isArray(ciudades) ? ciudades : []).map(entrada).filter(Boolean);
    const principal = es.find((e) => !e.generica) || es[0];
    if (!principal) return { provincia: null, localidad: null };
    const con = es.find((e) => e.provincia === principal.provincia && e.localidad);
    return { provincia: principal.provincia, localidad: con ? con.localidad : null };
  };
}

// ---------- Base ----------
// El normalizador con los lugares de la base. La versión cambia con las reglas y cuando aparecen los lugares de Georef.
export async function cargarNormalizadorZonas(db) {
  const { rows } = await db.query('SELECT id, nombre, tipo, padre, fuente FROM ubicaciones');
  return { zonaDe: crearNormalizadorZonas(rows), version: ZONAS_VERSION * 10 + (rows.some((r) => r.fuente === 'georef') ? 1 : 0) };
}

// Guarda la zona de estas filas ({ id, ciudades }). No toca "actualizado": no es un cambio del contacto.
export async function guardarZonas(db, filas, { zonaDe, version }) {
  if (!filas.length) return;
  await db.query(
    `UPDATE captacion_contactos c SET provincia = x.provincia, localidad = x.localidad, zona_version = $2
       FROM jsonb_to_recordset($1::jsonb) AS x(id uuid, provincia text, localidad text) WHERE c.id = x.id`,
    [JSON.stringify(filas.map((f) => ({ id: f.id, ...zonaDe(f.ciudades) }))), version]);
}

// Al arrancar: los contactos sin zona calculada o calculada con otra versión
export async function completarZonas(db, { lote = 2000 } = {}) {
  const n = await cargarNormalizadorZonas(db);
  let total = 0;
  for (;;) {
    const { rows } = await db.query('SELECT id, ciudades FROM captacion_contactos WHERE zona_version IS DISTINCT FROM $1 LIMIT $2', [n.version, lote]);
    if (!rows.length) return total;
    await guardarZonas(db, rows, n);
    total += rows.length;
  }
}
